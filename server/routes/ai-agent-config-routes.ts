import { Router, Response } from 'express'
import { AiAgentConfigService } from '../services/ai-agent-config-service.js'
import { authenticateToken, requireAccount, AuthenticatedRequest } from '../middleware/auth.js'

/**
 * Rotas de configuracao do agente IA de pre-atendimento.
 *
 * Tenant-safe: todo endpoint le/escreve na config da accountId do token.
 * So admin da conta pode editar — broker/sdr/administrative so leem.
 */
export function createAiAgentConfigRoutes(service: AiAgentConfigService): Router {
  const router = Router()

  function requireAccountAdmin(req: AuthenticatedRequest, res: Response, next: () => void): void {
    if (req.user?.role !== 'admin') {
      res.status(403).json({ error: 'Admin da conta necessario' })
      return
    }
    next()
  }

  // GET /api/ai-agent-config — retorna a config da conta (ou null se ainda
  // nao bootstrapada). Qualquer user autenticado le pra que o chat/sidebar
  // mostre o status da IA.
  router.get('/', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const accountId = req.user!.accountId
      const config = await service.findByAccount(accountId)
      res.json({ data: config })
    } catch (err) {
      console.error('Error loading ai-agent config:', err)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  // POST /api/ai-agent-config/bootstrap — forca o bootstrap manualmente.
  // Normalmente roda automatico quando o modulo e ativado, mas se der erro
  // o admin pode re-rodar daqui.
  router.post('/bootstrap', authenticateToken, requireAccount, (req: AuthenticatedRequest, res: Response) => requireAccountAdmin(req, res, async () => {
    try {
      const accountId = req.user!.accountId
      const config = await service.bootstrapForAccount(accountId)
      res.status(201).json({ data: config })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao fazer bootstrap do agente'
      res.status(400).json({ error: msg })
    }
  }))

  // PATCH /api/ai-agent-config — atualiza prompt, horario, regras, modelo.
  router.patch('/', authenticateToken, requireAccount, (req: AuthenticatedRequest, res: Response) => requireAccountAdmin(req, res, async () => {
    try {
      const accountId = req.user!.accountId
      const updated = await service.update(accountId, req.body)
      if (!updated) {
        res.status(404).json({ error: 'Config nao encontrada. Rode bootstrap primeiro.' })
        return
      }
      res.json({ data: updated })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao atualizar config'
      res.status(400).json({ error: msg })
    }
  }))

  // POST /api/ai-agent-config/toggle — liga/desliga a IA sem tocar na config.
  // Usado pelo botao de "pausa" rapido na sidebar do chat.
  router.post('/toggle', authenticateToken, requireAccount, (req: AuthenticatedRequest, res: Response) => requireAccountAdmin(req, res, async () => {
    try {
      const accountId = req.user!.accountId
      const enabled = Boolean(req.body?.enabled)
      const ok = await service.setEnabled(accountId, enabled)
      if (!ok) {
        res.status(404).json({ error: 'Config nao encontrada' })
        return
      }
      res.json({ data: { enabled } })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao alterar estado'
      res.status(400).json({ error: msg })
    }
  }))

  return router
}
