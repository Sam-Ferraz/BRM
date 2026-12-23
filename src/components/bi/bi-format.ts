/**
 * Formatação e rótulos do Painel de Gestão (BI).
 * Tudo em PT-BR — números com separador brasileiro, datas curtas (dd/MM).
 */

const intFmt = new Intl.NumberFormat("pt-BR")
const decFmt = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 })
const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"]
const WEEKDAYS = ["DOM", "SEG", "TER", "QUA", "QUI", "SEX", "SÁB"]

export const fmtInt = (n: number | null | undefined) => intFmt.format(n ?? 0)
export const fmtDec = (n: number | null | undefined) => decFmt.format(n ?? 0)

/** Percentual inteiro ("34%"). null quando não há base. */
export function pct(part: number, whole: number): number | null {
  if (!whole) return null
  return Math.round((part / whole) * 100)
}

export const fmtPct = (n: number | null) => (n === null ? "—" : `${n}%`)

/** "R$ 640 mil", "R$ 1,2 mi" */
export function fmtMoneyShort(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—"
  if (value >= 1_000_000) return `R$ ${decFmt.format(value / 1_000_000)} mi`
  if (value >= 1_000) return `R$ ${intFmt.format(Math.round(value / 1_000))} mil`
  return `R$ ${intFmt.format(value)}`
}

/** Tempo de resposta legível: "4 s", "6 min", "1 h 20 min". */
export function fmtDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "—"
  if (seconds < 60) return `${Math.round(seconds)} s`
  const min = Math.round(seconds / 60)
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  const rest = min % 60
  return rest ? `${h} h ${rest} min` : `${h} h`
}

/** Versão curta para número grande: "40 s", "18 min", "1h11", "2 d 3 h". */
export function fmtShortDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "—"
  if (seconds < 60) return `${Math.floor(seconds)} s`
  const min = Math.round(seconds / 60)
  if (min < 60) return `${min} min`
  if (min < 24 * 60) return `${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}`
  const hours = Math.round(min / 60)
  const rest = hours % 24
  return rest ? `${Math.floor(hours / 24)} d ${rest} h` : `${Math.floor(hours / 24)} d`
}

function parts(iso: string) {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number)
  return { y, m, d }
}

/** "16/12" */
export function fmtDayMonth(iso: string): string {
  const { m, d } = parts(iso)
  return `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}`
}

/** "15:00" a partir de "YYYY-MM-DDTHH:MM" */
export const fmtTime = (localAt: string) => localAt.slice(11, 16)

/** "19 nov – 18 dez 2026" */
export function fmtRange(from: string, to: string): string {
  const a = parts(from)
  const b = parts(to)
  const left = a.y === b.y ? `${a.d} ${MONTHS[a.m - 1]}` : `${a.d} ${MONTHS[a.m - 1]} ${a.y}`
  return `${left} – ${b.d} ${MONTHS[b.m - 1]} ${b.y}`
}

export function weekdayLabel(iso: string): string {
  const { y, m, d } = parts(iso)
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]
}

export function daysBetween(fromIso: string, toIso: string): number {
  const a = parts(fromIso)
  const b = parts(toIso)
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86_400_000)
}

/** "hoje", "há 1 dia", "há 12 dias" */
export function fmtAgo(iso: string, todayIso: string): string {
  const n = daysBetween(iso, todayIso)
  if (n <= 0) return "hoje"
  return n === 1 ? "há 1 dia" : `há ${n} dias`
}

/** "hoje, 15:00" · "amanhã, 19/12" · "ter 22, 16:00" */
export function fmtWhen(localAt: string, todayIso: string, allDay: boolean): string {
  const day = localAt.slice(0, 10)
  const n = daysBetween(todayIso, day)
  const time = allDay ? "" : `, ${fmtTime(localAt)}`
  if (n === 0) return `hoje${time}`
  if (n === 1) return `amanhã${time}`
  if (n > 1 && n < 7) return `${weekdayLabel(day).toLowerCase()} ${parts(day).d}${time}`
  return `${fmtDayMonth(day)}${time}`
}

export function todayIsoIn(timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date())
}

export function addDaysIso(iso: string, days: number): string {
  const { y, m, d } = parts(iso)
  const date = new Date(Date.UTC(y, m - 1, d + days))
  return date.toISOString().slice(0, 10)
}

export type BiPeriodKey = "7d" | "30d" | "90d" | "year"

export const PERIOD_OPTIONS: { key: BiPeriodKey; label: string }[] = [
  { key: "7d", label: "7 dias" },
  { key: "30d", label: "30 dias" },
  { key: "90d", label: "90 dias" },
  { key: "year", label: "Ano" },
]

/** Período do filtro em datas ISO, sempre terminando hoje (no fuso do usuário). */
export function periodRange(key: BiPeriodKey, timezone: string): { from: string; to: string } {
  const to = todayIsoIn(timezone)
  switch (key) {
    case "7d":
      return { from: addDaysIso(to, -6), to }
    case "90d":
      return { from: addDaysIso(to, -89), to }
    case "year":
      return { from: `${to.slice(0, 4)}-01-01`, to }
    case "30d":
    default:
      return { from: addDaysIso(to, -29), to }
  }
}

// ---------------------------------------------------------------------------
// Rótulos
// ---------------------------------------------------------------------------

/** Mesmos rótulos do formulário de negócio (chaves de i18n existentes). */
export const ORIGIN_I18N_KEYS: Record<string, string> = {
  online_lead: "onlineLead",
  own_portfolio: "ownPortfolio",
  duty_shift: "dutyShift",
  referral: "referral",
  street_client: "streetClient",
}

export const STAGES = ["Atendimento", "Agendamento", "Visita", "Proposta", "Venda"] as const

export const SCHEDULE_ACTION_LABELS: Record<string, string> = {
  visit: "Visita",
  meeting: "Reunião",
  remote_presentation: "Apresentação remota",
  schedule: "Agendamento",
}

export const APPOINTMENT_TYPE_LABELS: Record<string, string> = {
  chat: "Mensagem",
  call: "Ligação",
  in_person: "Presencial",
  visit: "Visita",
  schedule: "Agendamento",
}

export type Tone = "green" | "amber" | "red" | "blue" | "gray"

export const TONE_CLASSES: Record<Tone, string> = {
  green: "bg-emerald-50 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300",
  amber: "bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300",
  red: "bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-300",
  blue: "bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300",
  gray: "bg-slate-100 text-slate-600 dark:bg-slate-500/15 dark:text-slate-300",
}

export const PROPOSAL_STATUS: Record<string, { label: string; tone: Tone }> = {
  pending: { label: "Em análise", tone: "amber" },
  counter_proposal: { label: "Contraproposta", tone: "blue" },
  accepted: { label: "Aceita", tone: "green" },
  rejected: { label: "Recusada", tone: "red" },
  expired: { label: "Expirada", tone: "gray" },
}

/** Situação do negócio depois da visita, pelo status atual. */
export function visitOutcome(status: string | null): { label: string; tone: Tone } {
  if (!status) return { label: "Sem negócio", tone: "gray" }
  if (status === "sold") return { label: "Comprou", tone: "green" }
  if (status === "proposal" || status === "contract") return { label: "Fez proposta", tone: "green" }
  if (status.startsWith("discarded")) return { label: "Descartado", tone: "red" }
  return { label: "Aguardando retorno", tone: "amber" }
}

export type GoalStatus = "good" | "warning" | "critical"

export function goalStatus(percent: number): GoalStatus {
  if (percent >= 100) return "good"
  if (percent >= 80) return "warning"
  return "critical"
}

/** Cores de status (bom / atenção / crítico) — sempre acompanhadas de ícone e texto. */
export const GOAL_FILL: Record<GoalStatus, string> = {
  good: "#0aac23",
  warning: "#fbb315",
  critical: "#dc3c3d",
}
