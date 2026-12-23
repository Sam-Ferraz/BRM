import { BiRepository, BiPeriodParams } from '../repositories/bi-repository.js'
import { ManagedUserRepository } from '../repositories/managed-user-repository.js'
import type {
  BiAgendaKind,
  BiFirstContact,
  BiFirstContactRow,
  BiJourneyResponse,
  BiOverview,
} from '../types/index.js'

const AGENDA_DAYS = 7

// ---------------------------------------------------------------------------
// Datas ISO (YYYY-MM-DD) — tudo em UTC puro pra não escorregar de dia
// ---------------------------------------------------------------------------

function parseIso(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d))
}

function toIso(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function addDays(iso: string, days: number): string {
  const d = parseIso(iso)
  d.setUTCDate(d.getUTCDate() + days)
  return toIso(d)
}

export function daysBetweenInclusive(from: string, to: string): number {
  return Math.round((parseIso(to).getTime() - parseIso(from).getTime()) / 86_400_000) + 1
}

function isWeekend(date: Date): boolean {
  const dow = date.getUTCDay()
  return dow === 0 || dow === 6
}

function businessDaysInMonth(date: Date): number {
  const year = date.getUTCFullYear()
  const month = date.getUTCMonth()
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  let count = 0
  for (let day = 1; day <= last; day++) {
    if (!isWeekend(new Date(Date.UTC(year, month, day)))) count++
  }
  return count
}

/**
 * Meta do período a partir da meta MENSAL — mesma regra do gráfico de
 * atendimentos: divide pelos dias úteis do mês de cada dia e fim de semana
 * não tem meta. 0/null = sem meta cadastrada (não vira barra nem %).
 */
export function periodGoal(monthly: number | null | undefined, from: string, to: string): number | null {
  if (!monthly) return null
  let total = 0
  const end = parseIso(to).getTime()
  for (let d = parseIso(from); d.getTime() <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    if (isWeekend(d)) continue
    const uteis = businessDaysInMonth(d)
    if (uteis > 0) total += monthly / uteis
  }
  return Math.round(total)
}

/** "Hoje" no fuso pedido, em ISO. */
export function todayIn(timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

function normalize(text: string | null | undefined): string {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

/** Classifica eventos do calendário pelo título (não há categoria gravada). */
export function classifyAgendaEvent(title: string | null | undefined): BiAgendaKind {
  const t = normalize(title)
  if (t.includes('anivers')) return 'birthday'
  if (t.includes('premia') || t.includes('premio')) return 'award'
  if (t.includes('conven')) return 'convention'
  return 'event'
}

/**
 * Resumo do SLA de primeiro atendimento.
 *
 * Time: minimo e maximo sao os usuarios com a menor e a maior MEDIA (um unico
 * atendimento demorado nao define ninguem); o medio soma todos os atendimentos
 * e divide pela quantidade. Filtrado num usuario: o mais rapido, a media e o
 * mais demorado dele.
 */
export function summarizeFirstContact(rows: BiFirstContactRow[], singleUser: boolean): BiFirstContact {
  const scope = singleUser ? 'user' : 'team'
  const attended = rows.reduce((sum, r) => sum + r.attended, 0)
  if (attended === 0) return { attended: 0, scope, min: null, avg_seconds: null, max: null }

  const avg_seconds = rows.reduce((sum, r) => sum + r.total_seconds, 0) / attended
  if (singleUser) {
    const [row] = rows
    return {
      attended,
      scope,
      min: { seconds: row.min_seconds, user_name: row.user_name },
      avg_seconds,
      max: { seconds: row.max_seconds, user_name: row.user_name },
    }
  }
  const ranking = rows
    .map((r) => ({ seconds: r.total_seconds / r.attended, user_name: r.user_name }))
    .sort((a, b) => a.seconds - b.seconds || a.user_name.localeCompare(b.user_name))
  return { attended, scope, min: ranking[0], avg_seconds, max: ranking[ranking.length - 1] }
}

export class BiService {
  constructor(
    private biRepository: BiRepository,
    private managedUserRepository: ManagedUserRepository
  ) {}

  async getOverview(accountId: number, period: BiPeriodParams): Promise<BiOverview> {
    const days = daysBetweenInclusive(period.from, period.to)
    const previous: BiPeriodParams = {
      ...period,
      from: addDays(period.from, -days),
      to: addDays(period.from, -1),
    }
    const agendaStart = todayIn(period.timezone)
    const agendaEnd = addDays(agendaStart, AGENDA_DAYS - 1)

    const [
      funnel,
      done,
      monthlyGoals,
      origins,
      previousTotal,
      calls,
      firstContactRows,
      secretary,
      agendaRows,
      proposals,
      visits,
    ] = await Promise.all([
      this.biRepository.getFunnel(accountId, period),
      this.biRepository.getWorkTotals(accountId, period),
      this.managedUserRepository.sumMonthlyGoal(accountId, period.userId),
      this.biRepository.getOrigins(accountId, period),
      this.biRepository.countNewDeals(accountId, previous),
      this.biRepository.getCalls(accountId, period),
      this.biRepository.getFirstContact(accountId, period),
      // Secretaria (IA + SDR) é sempre a visão da conta: é o setor, não o corretor.
      this.biRepository.getSecretary(accountId, period),
      this.biRepository.getAgenda(accountId, {
        start: agendaStart,
        end: agendaEnd,
        timezone: period.timezone,
        userId: period.userId,
        origin: period.origin,
      }),
      this.biRepository.getRecentProposals(accountId, period),
      this.biRepository.getRecentVisits(accountId, period),
    ])

    const counts: Record<BiAgendaKind, number> = {
      arrival: 0,
      birthday: 0,
      award: 0,
      convention: 0,
      event: 0,
    }
    const items = agendaRows.map((row) => {
      const type: BiAgendaKind = row.kind === 'schedule' ? 'arrival' : classifyAgendaEvent(row.title)
      counts[type]++
      return { ...row, type }
    })

    return {
      period: {
        from: period.from,
        to: period.to,
        timezone: period.timezone,
        userId: period.userId ?? null,
        days,
      },
      funnel,
      work: {
        done,
        goals: {
          appointments: periodGoal(monthlyGoals.appointments, period.from, period.to),
          schedules: periodGoal(monthlyGoals.schedules, period.from, period.to),
          visits: periodGoal(monthlyGoals.visits, period.from, period.to),
        },
      },
      origins: {
        total: origins.reduce((sum, row) => sum + row.leads, 0),
        previousTotal,
        rows: origins,
      },
      calls,
      firstContact: summarizeFirstContact(firstContactRows, period.userId !== undefined),
      secretary,
      agenda: { start: agendaStart, end: agendaEnd, counts, items },
      proposals,
      visits,
    }
  }

  async getJourney(
    accountId: number,
    params: BiPeriodParams & {
      onlyWithoutAction: boolean
      search?: string
      limit: number
      offset: number
    }
  ): Promise<BiJourneyResponse> {
    const result = await this.biRepository.getJourney(accountId, params)
    return {
      total: result.total,
      withoutAction: result.without_action,
      limit: params.limit,
      offset: params.offset,
      rows: result.rows,
    }
  }
}
