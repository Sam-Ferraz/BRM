import { Response, Router } from 'express'
import { CalendarEventService } from '../services/calendar-event-service.js'
import { authenticateToken, requireAccount, AuthenticatedRequest } from '../middleware/auth.js'

/**
 * /api/calendar/* — CRUD de compromissos manuais + endpoint agregado da agenda.
 *
 * Endpoints (todos exigem accountId no token):
 *   GET    /events                → lista eventos manuais do usuário
 *   POST   /events                → cria evento
 *   GET    /events/:id            → detalhe
 *   PUT    /events/:id            → atualiza
 *   DELETE /events/:id            → remove
 *
 *   GET    /agenda                → agenda unificada (events + follow-ups em aberto)
 *                                    query: from=YYYY-MM-DD&to=YYYY-MM-DD&viewAll=1
 *                                    viewAll=1 só funciona pra role=admin
 *
 *   GET    /availability          → horarios ocupados dos colegas num dia
 *                                    query: date=YYYY-MM-DD&timezone=America/Sao_Paulo
 *
 * O nome de compromisso alheio so sai daqui se o dono deixou a vista.
 */
const viewerOf = (req: AuthenticatedRequest) => ({ userId: req.user!.userId, role: req.user!.role })

function validTimezone(value: unknown): string {
  try {
    if (typeof value === 'string' && value) {
      Intl.DateTimeFormat('en-US', { timeZone: value })
      return value
    }
  } catch {
    // fuso desconhecido: cai no padrao
  }
  return 'America/Sao_Paulo'
}

/** YYYY-MM-DD que existe no calendario (2026-02-31 nao passa). */
function isRealDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value)
}

export function createCalendarRoutes(service: CalendarEventService): Router {
  const router = Router()

  // ------------- Agenda unificada (o principal) -------------
  router.get('/agenda', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const accountId = req.user!.accountId
      const userId = req.user!.userId
      const role = req.user!.role
      const from = req.query.from as string | undefined
      const to = req.query.to as string | undefined
      const viewAll = req.query.viewAll === '1'

      // Regra de acesso: só admin pode viewAll (dentro da própria account)
      const filters = {
        userId: role === 'admin' && viewAll ? undefined : userId,
        from,
        to,
      }
      const result = await service.getAgenda(accountId, filters, viewerOf(req))
      res.json(result)
    } catch (error) {
      console.error('Error in get agenda:', error)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  router.get('/availability', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      if (!isRealDate(req.query.date)) {
        res.status(400).json({ error: '"date" is required (YYYY-MM-DD)' })
        return
      }
      const data = await service.getAvailability(
        req.user!.accountId, req.query.date, validTimezone(req.query.timezone), viewerOf(req)
      )
      res.json({ data })
    } catch (error) {
      console.error('Error in calendar availability:', error)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  // ------------- CRUD de calendar_events -------------
  router.get('/events', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const accountId = req.user!.accountId
      const userId = req.user!.userId
      const role = req.user!.role
      const from = req.query.from as string | undefined
      const to = req.query.to as string | undefined
      const status = req.query.status as any

      const filters = {
        userId: role === 'admin' && req.query.viewAll === '1' ? undefined : userId,
        from,
        to,
        status,
      }
      const result = await service.list(accountId, filters, viewerOf(req))
      res.json(result)
    } catch (error) {
      console.error('Error listing calendar events:', error)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  router.get('/events/:id', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const accountId = req.user!.accountId
      const event = await service.getById(accountId, parseInt(req.params.id), viewerOf(req))
      res.json({ data: event })
    } catch (error) {
      if (error instanceof Error && error.message === 'CalendarEvent not found') {
        res.status(404).json({ error: error.message })
        return
      }
      console.error('Error getting calendar event:', error)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  router.post('/events', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const accountId = req.user!.accountId
      const userId = req.user!.userId
      const event = await service.create(accountId, { ...req.body, user_id: userId })
      res.json({ data: event })
    } catch (error) {
      if (error instanceof Error && (error.message === 'title is required' || error.message === 'start_at is required')) {
        res.status(400).json({ error: error.message })
        return
      }
      console.error('Error creating calendar event:', error)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  router.put('/events/:id', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const accountId = req.user!.accountId
      const event = await service.update(accountId, parseInt(req.params.id), req.body, viewerOf(req))
      res.json({ data: event })
    } catch (error) {
      if (error instanceof Error && error.message === 'CalendarEvent not found') {
        res.status(404).json({ error: error.message })
        return
      }
      console.error('Error updating calendar event:', error)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  router.delete('/events/:id', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const accountId = req.user!.accountId
      const result = await service.delete(accountId, parseInt(req.params.id), viewerOf(req))
      res.json(result)
    } catch (error) {
      if (error instanceof Error && error.message === 'CalendarEvent not found') {
        res.status(404).json({ error: error.message })
        return
      }
      console.error('Error deleting calendar event:', error)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  return router
}
