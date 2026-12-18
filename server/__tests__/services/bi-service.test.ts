import { describe, it, expect, jest } from '@jest/globals'
import {
  BiService,
  CADENCE_SLA_DAYS,
  classifyAgendaEvent,
  daysBetweenInclusive,
  periodGoal,
} from '../../services/bi-service.js'

describe('BiService helpers', () => {
  it('conta os dias do período incluindo as pontas', () => {
    expect(daysBetweenInclusive('2026-11-19', '2026-12-18')).toBe(30)
    expect(daysBetweenInclusive('2026-12-18', '2026-12-18')).toBe(1)
  })

  it('rateia a meta mensal pelos dias úteis (mês inteiro = meta cheia)', () => {
    // Dezembro/2026 tem 23 dias úteis: o mês inteiro devolve a meta mensal.
    expect(periodGoal(210, '2026-12-01', '2026-12-31')).toBe(210)
    // Fim de semana não tem meta.
    expect(periodGoal(210, '2026-12-19', '2026-12-20')).toBe(0)
    // Um dia útil = meta / dias úteis do mês daquele dia.
    expect(periodGoal(230, '2026-12-18', '2026-12-18')).toBe(10)
  })

  it('sem meta cadastrada devolve null (não vira 0%)', () => {
    expect(periodGoal(null, '2026-12-01', '2026-12-31')).toBeNull()
    expect(periodGoal(0, '2026-12-01', '2026-12-31')).toBeNull()
  })

  it('classifica eventos da agenda pelo título, sem depender de acento ou caixa', () => {
    expect(classifyAgendaEvent('Aniversário da Juliana')).toBe('birthday')
    expect(classifyAgendaEvent('PREMIACAO dos destaques')).toBe('award')
    expect(classifyAgendaEvent('Entrega do prêmio')).toBe('award')
    expect(classifyAgendaEvent('Convenção de vendas 2027')).toBe('convention')
    expect(classifyAgendaEvent('Treinamento de captação')).toBe('event')
    expect(classifyAgendaEvent(null)).toBe('event')
  })
})

describe('BiService.getOverview', () => {
  const funnel = { leads: 10, attended: 8, scheduled: 5, visited: 3, proposals: 2, sold: 1 }
  const work = { appointments: 40, schedules: 12, visits: 6, proposals: 2, sales: 1 }
  const cadence = {
    total: 4, answered: 3, in_cadence: 1, no_return: 0, d0_2: 2, d3_5: 1, d6_sla: 0,
    dsla_14: 0, d15_plus: 0, avg_days: 1.7, overdue_now: 1,
  }

  function build() {
    const repo = {
      getFunnel: jest.fn(async (..._args: any[]) => funnel),
      getWorkTotals: jest.fn(async (..._args: any[]) => work),
      getOrigins: jest.fn(async (..._args: any[]) => [
        { origin: 'online_lead', leads: 7, sold: 0 },
        { origin: 'referral', leads: 3, sold: 1 },
      ]),
      countNewDeals: jest.fn(async (..._args: any[]) => 8),
      getCadence: jest.fn(async (..._args: any[]) => cadence),
      getSecretary: jest.fn(async (..._args: any[]) => ({ ai_enabled: false })),
      getAgenda: jest.fn(async (..._args: any[]) => [
        { kind: 'schedule', id: 1, title: 'Casal Andrade', detail: 'visit', place: null, user_name: 'Fernanda', local_at: '2026-12-18T15:00', all_day: false },
        { kind: 'event', id: 2, title: 'Aniversário Juliana', detail: null, place: null, user_name: null, local_at: '2026-12-18T00:00', all_day: true },
        { kind: 'event', id: 3, title: 'Convenção', detail: null, place: null, user_name: null, local_at: '2026-12-22T09:00', all_day: false },
      ]),
      getRecentProposals: jest.fn(async (..._args: any[]) => []),
      getRecentVisits: jest.fn(async (..._args: any[]) => []),
    }
    const users = {
      sumMonthlyGoal: jest.fn(async (..._args: any[]) => ({ appointments: 230, schedules: 0, visits: 46 })),
    }
    return { repo, users, service: new BiService(repo as any, users as any) }
  }

  it('monta todos os blocos com o mesmo período e corretor', async () => {
    const { repo, users, service } = build()
    const period = { from: '2026-12-14', to: '2026-12-18', timezone: 'America/Sao_Paulo', userId: 4 }
    const result = await service.getOverview(1, period)

    expect(repo.getFunnel).toHaveBeenCalledWith(1, period)
    expect(users.sumMonthlyGoal).toHaveBeenCalledWith(1, 4)
    // Período anterior do mesmo tamanho, colado antes do atual.
    expect(repo.countNewDeals).toHaveBeenCalledWith(1, { ...period, from: '2026-12-09', to: '2026-12-13' })
    expect(repo.getCadence).toHaveBeenCalledWith(1, period, CADENCE_SLA_DAYS)

    expect(result.period.days).toBe(5)
    expect(result.funnel).toEqual(funnel)
    expect(result.work.done).toEqual(work)
    // 5 dias úteis de dezembro (23 no mês): 230/23*5 = 50 e 46/23*5 = 10. Meta 0 = sem meta.
    expect(result.work.goals).toEqual({ appointments: 50, schedules: null, visits: 10 })
    expect(result.origins).toEqual({
      total: 10,
      previousTotal: 8,
      rows: [
        { origin: 'online_lead', leads: 7, sold: 0 },
        { origin: 'referral', leads: 3, sold: 1 },
      ],
    })
    expect(result.cadence.slaDays).toBe(CADENCE_SLA_DAYS)
    expect(result.agenda.counts).toEqual({ arrival: 1, birthday: 1, award: 0, convention: 1, event: 0 })
    expect(result.agenda.items.map((i) => i.type)).toEqual(['arrival', 'birthday', 'convention'])
  })
})
