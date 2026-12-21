import { Response, Router } from 'express'
import { BiService } from '../services/index.js'
import { authenticateToken, requireAccount, AuthenticatedRequest } from '../middleware/auth.js'
import { resolveUserScope } from '../utils/user-scope.js'
import { daysBetweenInclusive } from '../services/bi-service.js'

const DEFAULT_TIMEZONE = 'America/Sao_Paulo'
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
/** Um pouco mais de dois anos — o filtro "Ano" pede 365 dias. */
const MAX_RANGE_DAYS = 800

function isValidTimezone(value: unknown): value is string {
  if (typeof value !== 'string' || !value) return false
  try {
    Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

type Period = { from: string; to: string; timezone: string; userId?: number; origin?: string }

/**
 * Origens aceitas no filtro. Lista fechada de propósito: a origem vira
 * cláusula SQL, e aceitar texto livre do cliente nesse lugar é abrir porta
 * que não precisa existir. 'unknown' cobre quem foi cadastrado sem origem.
 */
const ORIGENS_VALIDAS = new Set([
  'online_lead',
  'own_portfolio',
  'duty_shift',
  'referral',
  'street_client',
  'unknown',
])

/** Lê e valida o período comum às rotas do BI. Responde 400 e devolve null se inválido. */
function readPeriod(req: AuthenticatedRequest, res: Response): Period | null {
  const from = typeof req.query.from === 'string' && ISO_DATE.test(req.query.from) ? req.query.from : undefined
  const to = typeof req.query.to === 'string' && ISO_DATE.test(req.query.to) ? req.query.to : undefined
  if (!from || !to) {
    res.status(400).json({ error: '"from" and "to" are required (YYYY-MM-DD)' })
    return null
  }
  const days = daysBetweenInclusive(from, to)
  if (!Number.isFinite(days) || days < 1 || days > MAX_RANGE_DAYS) {
    res.status(400).json({ error: `Invalid range: "from" must be before "to" and span at most ${MAX_RANGE_DAYS} days` })
    return null
  }
  const timezone = isValidTimezone(req.query.timezone) ? req.query.timezone : DEFAULT_TIMEZONE
  const userId = resolveUserScope(req.query.userId, req.user!)
  const origin =
    typeof req.query.origin === 'string' && ORIGENS_VALIDAS.has(req.query.origin)
      ? req.query.origin
      : undefined
  return { from, to, timezone, userId, origin }
}

export function createBiRoutes(biService: BiService): Router {
  const router = Router()

  // Todos os blocos do Painel de Gestão numa chamada só.
  router.get('/overview', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const period = readPeriod(req, res)
      if (!period) return
      const result = await biService.getOverview(req.user!.accountId, period)
      res.json(result)
    } catch (error) {
      console.error('Error in BI overview route:', error)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  // Jornada dos clientes que chegaram no período (janela flutuante do BI).
  router.get('/journey', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const period = readPeriod(req, res)
      if (!period) return
      const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 80) : ''
      const limitRaw = Number(req.query.limit)
      const offsetRaw = Number(req.query.offset)
      const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 200) : 50
      const offset = Number.isInteger(offsetRaw) && offsetRaw > 0 ? offsetRaw : 0
      const result = await biService.getJourney(req.user!.accountId, {
        ...period,
        onlyWithoutAction: req.query.filter === 'no_action',
        search: search || undefined,
        limit,
        offset,
      })
      res.json(result)
    } catch (error) {
      console.error('Error in BI journey route:', error)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  return router
}
