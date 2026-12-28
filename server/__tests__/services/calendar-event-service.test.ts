import { describe, it, expect, jest } from '@jest/globals'
import { CalendarEventService } from '../../services/calendar-event-service.js'

const base = { id: 7, account_id: 1, user_id: 1, title: 'Consulta', location: 'Clinica', all_day: false, status: 'scheduled' }
const owner = { userId: 1, role: 'broker' }
const colleague = { userId: 2, role: 'broker' }
const admin = { userId: 9, role: 'admin' }

function build(hide_title: boolean | null) {
  const event = { ...base, hide_title }
  const repo = {
    findById: jest.fn(async (..._a: any[]) => event),
    getAgenda: jest.fn(async (..._a: any[]) => [{ ...event, kind: 'event' }]),
    update: jest.fn(async (..._a: any[]) => event),
    delete: jest.fn(async (..._a: any[]) => true),
    create: jest.fn(async (_acc: any, input: any) => input),
    findDayByColleague: jest.fn(async (..._a: any[]) => [
      { user_id: 1, user_name: 'Carla', title: 'Consulta', hide_title, source: 'event', start_min: 540, end_min: 600 },
      { user_id: 1, user_name: 'Carla', title: null, hide_title: true, source: 'schedule', start_min: 900, end_min: 960 },
      { user_id: 3, user_name: 'Diego', title: null, hide_title: null, source: null, start_min: null, end_min: null },
    ]),
  }
  return { repo, service: new CalendarEventService(repo as any) }
}

describe('privacidade do compromisso', () => {
  it('nome oculto: colega e admin recebem so "Ocupado"; o dono ve tudo', async () => {
    const { service } = build(true)
    for (const viewer of [colleague, admin]) {
      const { data } = await service.getAgenda(1, {}, viewer)
      expect(data![0]).toMatchObject({ title: 'Ocupado', location: null, masked: true })
      expect(JSON.stringify(data)).not.toContain('Consulta')
    }
    expect((await service.getAgenda(1, {}, owner)).data![0].title).toBe('Consulta')
  })

  it('colega nunca abre, altera nem apaga; admin so se o nome esta a vista', async () => {
    for (const hide of [true, false, null]) {
      const { service, repo } = build(hide)
      await expect(service.getById(1, 7, colleague)).rejects.toThrow('not found')
      await expect(service.update(1, 7, { title: 'x' }, colleague)).rejects.toThrow('not found')
      await expect(service.delete(1, 7, colleague)).rejects.toThrow('not found')
      expect(repo.update).not.toHaveBeenCalled()
      expect(repo.delete).not.toHaveBeenCalled()
      if (hide) await expect(service.getById(1, 7, admin)).rejects.toThrow('not found')
      else await expect(service.getById(1, 7, admin)).resolves.toBeTruthy()
    }
  })

  it('admin nao muda a escolha de privacidade do dono', async () => {
    const { service, repo } = build(false)
    await service.update(1, 7, { title: 'x', hide_title: true }, admin)
    expect((repo.update.mock.calls[0] as any)[2].hide_title).toBeUndefined()
  })

  it('disponibilidade: nome so quando a vista; agendamento com cliente nunca tem nome', async () => {
    const visible = await build(false).service.getAvailability(1, '2026-12-28', 'America/Sao_Paulo', colleague)
    expect(visible.map((p) => [p.user_name, p.events.map((e) => e.title)])).toEqual([
      ['Carla', ['Consulta', null]],
      ['Diego', []],
    ])
    const hidden = await build(true).service.getAvailability(1, '2026-12-28', 'America/Sao_Paulo', admin)
    expect(hidden[0].events[0].title).toBeNull()
    const legacy = await build(null).service.getAvailability(1, '2026-12-28', 'America/Sao_Paulo', colleague)
    expect(legacy[0].events[0].title).toBeNull()
  })
})
