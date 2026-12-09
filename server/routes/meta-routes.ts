import { Request, Response, Router } from 'express'
import crypto from 'crypto'
import { MetaOAuthService } from '../services/meta-oauth-service.js'
import { LeadService } from '../services/lead-service.js'
import { LeadSourceRepository } from '../repositories/index.js'
import { authenticateToken, requireAccount, AuthenticatedRequest } from '../middleware/auth.js'

/**
 * /api/meta — integração Facebook/Instagram Lead Ads com o App BRM central.
 *
 * Rotas autenticadas (só admin da conta):
 *   GET    /status      → estado da conexão da conta
 *   GET    /auth-url    → URL do diálogo de autorização do Facebook
 *   GET    /pages       → Páginas disponíveis quando há mais de uma
 *   POST   /connect     → finaliza escolhendo a Página
 *   POST   /toggle      → pausa/reativa
 *   DELETE /disconnect  → remove a conexão
 *
 * Rotas PÚBLICAS (o Facebook chama direto, sem JWT):
 *   GET  /callback  → redirect do OAuth; tenancy vem do `state` assinado
 *   GET  /webhook   → handshake (hub.challenge)
 *   POST /webhook   → eventos de lead; assinatura HMAC + page_id definem o tenant
 *
 * O webhook é de URL FIXA porque um App do Facebook aceita só uma Callback
 * URL por objeto. Você cadastra ela uma vez no painel do App BRM e todos os
 * clientes passam por ela — o page_id do payload diz de quem é cada lead.
 */
/** Marca um POST que já é um reenvio, pra QA e Prod não ficarem se devolvendo o mesmo lead. */
const RELAY_HEADER = 'x-brm-relayed'

/**
 * Encaminha o webhook pro outro ambiente (QA ↔ Prod).
 *
 * Por que isso existe: um App do Facebook aceita UMA Callback URL por objeto.
 * Com um app só — e portanto um App Review só — apenas um ambiente pode ser
 * cadastrado no painel. Então o ambiente cadastrado recebe tudo, ingere o que
 * é dele (page_id conectado na sua base) e reenvia o resto pro outro.
 *
 * Detalhes que importam:
 *   • Reenvia o rawBody BYTE A BYTE com o X-Hub-Signature-256 original. A
 *     assinatura é um HMAC do corpo cru; remontar o JSON a invalidaria. O
 *     outro ambiente valida normalmente, com o mesmo META_APP_SECRET.
 *   • Fire-and-forget com timeout de 5s: a resposta pro Facebook não espera.
 *     Demora aqui viraria retry lá, e o lead do cliente de produção não pode
 *     ficar atrás de um ambiente de teste.
 *   • Não reenvia um POST que já chegou reenviado (RELAY_HEADER), senão os
 *     dois ambientes entrariam em loop.
 */
function relayToOtherEnvironments(
  req: Request,
  rawBody: string,
  signature: string,
  unmatchedPages: string[]
): void {
  if (req.headers[RELAY_HEADER]) {
    console.warn(
      `[Meta] Lead de page_id=${unmatchedPages.join(',')} não pertence a este ambiente e já veio reenviado — descartado`
    )
    return
  }

  const targets = (process.env.META_WEBHOOK_RELAY_URL ?? '')
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean)

  if (targets.length === 0) {
    console.warn(
      `[Meta] Lead recebido de page_id=${unmatchedPages.join(',')} sem conta conectada (e sem META_WEBHOOK_RELAY_URL configurado)`
    )
    return
  }

  for (const target of targets) {
    fetch(target, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Signature-256': signature,
        [RELAY_HEADER]: '1',
      },
      body: rawBody,
      signal: AbortSignal.timeout(5000),
    })
      .then(async (r) => {
        const text = await r.text().catch(() => '')
        console.log(`[Meta] Reenviado pra ${target} → HTTP ${r.status} ${text.slice(0, 120)}`)
      })
      .catch((err) => {
        console.error(`[Meta] Falha ao reenviar pra ${target}:`, err)
      })
  }
}

export function createMetaRoutes(
  metaOAuthService: MetaOAuthService,
  leadService: LeadService,
  leadSourceRepository: LeadSourceRepository
): Router {
  const router = Router()

  // ===========================================================================
  // PÚBLICO — webhook central
  // ===========================================================================

  /**
   * Handshake. O Facebook manda GET uma vez, quando você salva a Callback URL
   * no painel do app, e espera o hub.challenge de volta em texto puro.
   *
   * O verify_token aqui é DO BRM (META_WEBHOOK_VERIFY_TOKEN), não do cliente:
   * com app central a verificação acontece uma única vez, por você.
   */
  router.get('/webhook', (req: Request, res: Response): void => {
    const expected = process.env.META_WEBHOOK_VERIFY_TOKEN
    if (!expected) {
      console.error('[Meta] META_WEBHOOK_VERIFY_TOKEN não configurado no .env')
      res.status(500).type('text/plain').send('verify token not configured')
      return
    }
    const mode = req.query['hub.mode']
    const verifyToken = req.query['hub.verify_token']
    const challenge = req.query['hub.challenge']

    if (mode !== 'subscribe' || verifyToken !== expected) {
      console.warn('[Meta] Handshake recusado (verify_token não bate)')
      res.status(403).type('text/plain').send('Forbidden')
      return
    }
    res.status(200).type('text/plain').send(typeof challenge === 'string' ? challenge : 'ok')
  })

  /**
   * Eventos de lead.
   *
   * Segurança: assinatura HMAC SHA-256 com o App Secret do BRM. Diferente do
   * webhook por-cliente, aqui a assinatura é OBRIGATÓRIA — a URL é pública e
   * conhecida, então sem checar assinatura qualquer um poderia injetar leads
   * falsos em qualquer conta.
   *
   * Responde 200 mesmo quando o processamento falha, pra não entrar na fila de
   * retry do Facebook; o erro fica no log.
   */
  router.post('/webhook', async (req: Request, res: Response): Promise<void> => {
    const appSecret = process.env.META_APP_SECRET
    if (!appSecret) {
      console.error('[Meta] META_APP_SECRET não configurado — webhook rejeitado')
      res.status(500).json({ error: 'not configured' })
      return
    }

    const signature = req.headers['x-hub-signature-256'] as string | undefined
    const rawBody = (req as any).rawBody as string | undefined
    if (!signature || !rawBody) {
      console.warn('[Meta] Webhook sem assinatura — rejeitado')
      res.status(403).json({ error: 'missing signature' })
      return
    }
    const expected =
      'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex')
    // timingSafeEqual exige buffers do mesmo tamanho
    const sigBuf = Buffer.from(signature)
    const expBuf = Buffer.from(expected)
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      console.warn('[Meta] Assinatura inválida no webhook — rejeitado')
      res.status(403).json({ error: 'invalid signature' })
      return
    }

    try {
      const payload = req.body
      if (payload?.object !== 'page' || !Array.isArray(payload.entry)) {
        res.json({ received: 0 })
        return
      }

      // Um POST pode trazer entries de Páginas diferentes (contas diferentes).
      // Agrupa por page_id pra ingerir no tenant certo de cada uma.
      const byPage = new Map<string, any[]>()
      for (const entry of payload.entry) {
        const pageId = String(entry?.id ?? '')
        if (!pageId) continue
        const list = byPage.get(pageId) ?? []
        list.push(entry)
        byPage.set(pageId, list)
      }

      let total = 0
      const unmatched: string[] = []
      for (const [pageId, entries] of byPage) {
        const source = await leadSourceRepository.findByPageId(pageId)
        if (!source) {
          unmatched.push(pageId)
          continue
        }
        const created = await leadService.ingestPayload(source, {
          object: 'page',
          entry: entries,
        })
        total += created.length
      }

      // Páginas que não existem NESTE ambiente podem estar conectadas no outro
      // (QA ↔ Prod). Encaminha pra lá. Ver relayToOtherEnvironments.
      if (unmatched.length > 0) {
        relayToOtherEnvironments(req, rawBody, signature, unmatched)
      }

      res.json({ received: total })
    } catch (error) {
      console.error('[Meta] Erro processando webhook:', error)
      res.status(200).json({ received: 0, error: 'processed with errors' })
    }
  })

  /**
   * Redirect do OAuth. Chega sem JWT (o Facebook redireciona o navegador),
   * então o tenant vem do `state` assinado com JWT_SECRET.
   *
   * Sempre termina em redirect pra UI, com o resultado na query string —
   * o card em /settings/integrations lê e mostra a mensagem.
   */
  router.get('/callback', async (req: Request, res: Response): Promise<void> => {
    const code = req.query.code as string | undefined
    const state = req.query.state as string | undefined
    const target = '/settings/integrations'

    // Cliente clicou "Cancelar" no diálogo do Facebook
    if (req.query.error) {
      res.redirect(`${target}?metaConnect=denied`)
      return
    }
    if (!code || !state) {
      res.redirect(`${target}?metaConnect=error&msg=${encodeURIComponent('Resposta incompleta do Facebook')}`)
      return
    }

    const parsed = metaOAuthService.parseState(state)
    if (!parsed) {
      res.redirect(`${target}?metaConnect=error&msg=${encodeURIComponent('Autorização expirada. Tente de novo.')}`)
      return
    }

    try {
      const result = await metaOAuthService.handleCallback(code, parsed.accountId)
      if (result.connected) {
        res.redirect(`${target}?metaConnect=success&page=${encodeURIComponent(result.page_name ?? '')}`)
      } else {
        // Mais de uma Página — a UI abre o seletor
        res.redirect(`${target}?metaConnect=choose`)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Erro inesperado'
      console.error('[Meta] Erro no callback OAuth:', error)
      res.redirect(`${target}?metaConnect=error&msg=${encodeURIComponent(message)}`)
    }
  })

  // ===========================================================================
  // AUTENTICADO — só admin
  // ===========================================================================

  const requireAdmin = (req: AuthenticatedRequest, res: Response): boolean => {
    if (req.user!.role !== 'admin') {
      res.status(403).json({ error: 'forbidden' })
      return false
    }
    return true
  }

  router.get('/status', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      if (!requireAdmin(req, res)) return
      const status = await metaOAuthService.getStatus(req.user!.accountId)
      res.json({ data: status })
    } catch (error) {
      console.error('[Meta] Erro no status:', error)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  router.get('/auth-url', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      if (!requireAdmin(req, res)) return
      const url = metaOAuthService.buildAuthUrl(req.user!.accountId, req.user!.userId)
      res.json({ data: { url } })
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Internal server error'
      console.error('[Meta] Erro montando auth-url:', error)
      res.status(400).json({ error: msg })
    }
  })

  router.get('/pages', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      if (!requireAdmin(req, res)) return
      const pages = await metaOAuthService.listPendingPages(req.user!.accountId)
      res.json({ data: pages })
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Internal server error'
      res.status(400).json({ error: msg })
    }
  })

  router.post('/connect', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      if (!requireAdmin(req, res)) return
      const pageId = req.body?.page_id
      if (!pageId || typeof pageId !== 'string') {
        res.status(400).json({ error: 'page_id é obrigatório' })
        return
      }
      const result = await metaOAuthService.connectPage(req.user!.accountId, pageId)
      res.json({ data: result })
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Internal server error'
      console.error('[Meta] Erro conectando página:', error)
      res.status(400).json({ error: msg })
    }
  })

  router.post('/cancel-choice', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      if (!requireAdmin(req, res)) return
      await metaOAuthService.cancelPageChoice(req.user!.accountId)
      res.json({ data: { success: true } })
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Internal server error'
      res.status(400).json({ error: msg })
    }
  })

  router.post('/toggle', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      if (!requireAdmin(req, res)) return
      const status = req.body?.status === 'paused' ? 'paused' : 'active'
      await metaOAuthService.setStatus(req.user!.accountId, status)
      res.json({ data: { status } })
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Internal server error'
      res.status(400).json({ error: msg })
    }
  })

  router.delete('/disconnect', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      if (!requireAdmin(req, res)) return
      await metaOAuthService.disconnect(req.user!.accountId)
      res.json({ data: { success: true } })
    } catch (error) {
      console.error('[Meta] Erro desconectando:', error)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  return router
}
