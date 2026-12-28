/**
 * Quem ve o NOME (e os detalhes) de um compromisso da agenda:
 *  - o dono: sempre;
 *  - os demais, gestor inclusive: so se o dono deixou o nome a vista;
 *  - compromisso anterior a essa escolha (hide_title nulo): so o admin, que ja
 *    via o nome na agenda do time.
 * Quem nao ve enxerga apenas "Ocupado" no horario.
 */
export const BUSY_LABEL = 'Ocupado'

export interface CalendarViewer {
  userId: number
  role: string
}

export function canSeeEventDetails(
  event: { user_id: number; hide_title?: boolean | null },
  viewer: CalendarViewer,
): boolean {
  if (event.user_id === viewer.userId) return true
  if (event.hide_title === true) return false
  if (event.hide_title === false) return true
  return viewer.role === 'admin'
}

/** Abrir, alterar ou apagar: o dono; ou o admin, se enxerga o compromisso. */
export function canManageEvent(
  event: { user_id: number; hide_title?: boolean | null },
  viewer: CalendarViewer,
): boolean {
  if (event.user_id === viewer.userId) return true
  return viewer.role === 'admin' && canSeeEventDetails(event, viewer)
}
