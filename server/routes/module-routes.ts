import { Router, Request, Response } from 'express'
import { ModuleService } from '../services/module-service.js'
import { authenticateToken, requireAccount, AuthenticatedRequest } from '../middleware/auth.js'

/**
 * Rotas do catalogo de modulos.
 *   - Publico (sem auth): GET /public/modules  (consumido pela LP)
 *   - Super-admin (account #1, role admin): CRUD completo
 *
 * O endpoint publico e exposto separadamente em createPublicModuleRoutes
 * pra ser montado em /api/public/modules sem o middleware de auth global.
 */
export function createModuleRoutes(service: ModuleService): Router {
  const router = Router()

  function requireSuperAdmin(req: AuthenticatedRequest, res: Response, next: () => void): void {
    if (req.user?.accountId !== 1 || req.user?.role !== 'admin') {
      res.status(403).json({ error: 'Super-admin required' })
      return
    }
    next()
  }

  router.get('/', authenticateToken, requireAccount, (req: AuthenticatedRequest, res: Response) => requireSuperAdmin(req, res, async () => {
    try {
      const data = await service.listAll()
      res.json({ data })
    } catch (err) {
      console.error('Error listing modules:', err)
      res.status(500).json({ error: 'Internal server error' })
    }
  }))

  router.post('/', authenticateToken, requireAccount, (req: AuthenticatedRequest, res: Response) => requireSuperAdmin(req, res, async () => {
    try {
      const created = await service.create(req.body)
      res.status(201).json({ data: created })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao criar modulo'
      res.status(400).json({ error: msg })
    }
  }))

  router.patch('/:id', authenticateToken, requireAccount, (req: AuthenticatedRequest, res: Response) => requireSuperAdmin(req, res, async () => {
    try {
      const id = parseInt(req.params.id, 10)
      const updated = await service.update(id, req.body)
      if (!updated) {
        res.status(404).json({ error: 'Modulo nao encontrado' })
        return
      }
      res.json({ data: updated })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao atualizar modulo'
      res.status(400).json({ error: msg })
    }
  }))

  router.delete('/:id', authenticateToken, requireAccount, (req: AuthenticatedRequest, res: Response) => requireSuperAdmin(req, res, async () => {
    try {
      const id = parseInt(req.params.id, 10)
      const ok = await service.delete(id)
      if (!ok) {
        res.status(404).json({ error: 'Modulo nao encontrado' })
        return
      }
      res.json({ data: { success: true } })
    } catch (err) {
      console.error('Error deleting module:', err)
      res.status(500).json({ error: 'Internal server error' })
    }
  }))

  return router
}

/**
 * Rotas publicas (sem auth). Expostas em /api/public/modules pra LP
 * ler o catalogo e montar o "monte seu plano".
 */
export function createPublicModuleRoutes(service: ModuleService): Router {
  const router = Router()

  router.get('/', async (_req: Request, res: Response) => {
    try {
      const data = await service.listPublic()
      res.json({ data })
    } catch (err) {
      console.error('Error listing public modules:', err)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  return router
}
