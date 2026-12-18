import { Link } from "react-router-dom"
import { Cake, CalendarCheck, CalendarDays, Mic, Trophy, type LucideIcon } from "lucide-react"
import type { BiAgendaKind, BiOverview } from "@/lib/api-client"
import { cn } from "@/lib/utils"
import { Hint } from "./bi-ui"
import { SCHEDULE_ACTION_LABELS, addDaysIso, fmtDayMonth, fmtInt, fmtTime, weekdayLabel } from "./bi-format"

const KIND: Record<BiAgendaKind, { icon: LucideIcon; tint: string; label: string; singular: string; plural: string }> = {
  arrival: { icon: CalendarCheck, tint: "bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300", label: "Chegada de cliente", singular: "chegada", plural: "chegadas" },
  birthday: { icon: Cake, tint: "bg-orange-50 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300", label: "Aniversário", singular: "aniversário", plural: "aniversários" },
  award: { icon: Trophy, tint: "bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300", label: "Premiação", singular: "premiação", plural: "premiações" },
  convention: { icon: Mic, tint: "bg-teal-50 text-teal-700 dark:bg-teal-500/15 dark:text-teal-300", label: "Convenção", singular: "convenção", plural: "convenções" },
  event: { icon: CalendarDays, tint: "bg-slate-100 text-slate-600 dark:bg-slate-500/15 dark:text-slate-300", label: "Evento", singular: "outro evento", plural: "outros eventos" },
}

const COUNTER_ORDER: BiAgendaKind[] = ["arrival", "birthday", "award", "convention"]
const MAX_PER_DAY = 3

type Item = BiOverview["agenda"]["items"][number]

function subtitleOf(item: Item): string {
  const time = item.all_day ? "dia todo" : fmtTime(item.local_at)
  if (item.type === "arrival") {
    const action = item.detail ? SCHEDULE_ACTION_LABELS[item.detail] ?? "Agendamento" : "Agendamento"
    return `${time} · ${action.toLowerCase()}`
  }
  return item.place ? `${time} · ${item.place}` : time
}

function tooltipOf(item: Item): string {
  const kind = KIND[item.type].label
  const parts = [`${kind}: ${item.title}`]
  if (item.type === "arrival" && item.detail) parts.push(SCHEDULE_ACTION_LABELS[item.detail] ?? "")
  if (item.place) parts.push(item.place)
  if (item.user_name) parts.push(`com ${item.user_name}`)
  return parts.filter(Boolean).join(" · ")
}

export function AgendaStrip({ agenda }: { agenda: BiOverview["agenda"] }) {
  const days = Array.from({ length: 7 }, (_, i) => addDaysIso(agenda.start, i))
  const byDay = new Map<string, Item[]>()
  for (const item of agenda.items) {
    const day = item.local_at.slice(0, 10)
    byDay.set(day, [...(byDay.get(day) ?? []), item])
  }
  const others = agenda.counts.event

  return (
    <section aria-labelledby="bi-agenda-title" className="flex flex-wrap gap-x-5 gap-y-3.5 rounded-2xl border bg-card px-5 py-3.5 text-card-foreground">
      <div className="flex w-[240px] max-w-full shrink-0 flex-col gap-2.5">
        <div>
          <h2 id="bi-agenda-title" className="text-[15px] font-semibold leading-snug">Agenda da semana</h2>
          <p className="mt-0.5 text-[12.5px] text-muted-foreground">
            {fmtDayMonth(agenda.start)} a {fmtDayMonth(agenda.end)} ·{" "}
            <Link to="/agenda" className="text-blue-700 hover:underline dark:text-blue-400">abrir agenda</Link>
          </p>
        </div>
        <div className="grid grid-cols-2 gap-x-2.5 gap-y-1.5">
          {COUNTER_ORDER.map((kind) => {
            const Icon = KIND[kind].icon
            return (
              <div key={kind} className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                <span className={cn("flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md", KIND[kind].tint)}>
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
                <span><strong className="text-sm font-semibold text-foreground">{fmtInt(agenda.counts[kind])}</strong> {agenda.counts[kind] === 1 ? KIND[kind].singular : KIND[kind].plural}</span>
              </div>
            )
          })}
        </div>
        {others > 0 && <p className="text-xs text-muted-foreground">+ {fmtInt(others)} {others === 1 ? "outro evento" : "outros eventos"}</p>}
      </div>

      <div className="grid min-w-0 flex-[999_1_600px]" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(128px, 100%), 1fr))" }}>
        {days.map((day, index) => {
          const items = byDay.get(day) ?? []
          const isToday = index === 0
          return (
            <div
              key={day}
              className={cn(
                "flex min-w-0 flex-col gap-2 px-2",
                isToday ? "-my-2 rounded-xl bg-blue-50/70 py-2 dark:bg-blue-500/10" : "border-l"
              )}
            >
              <div className={cn("text-[11px] font-semibold tracking-wider", isToday ? "text-blue-700 dark:text-blue-300" : "text-muted-foreground")}>
                {isToday ? `HOJE · ${weekdayLabel(day)} ${Number(day.slice(8, 10))}` : `${weekdayLabel(day)} ${Number(day.slice(8, 10))}`}
              </div>
              {items.length === 0 && <span className="text-xs text-muted-foreground/70">—</span>}
              {items.slice(0, MAX_PER_DAY).map((item) => {
                const Icon = KIND[item.type].icon
                return (
                  <Hint key={`${item.kind}-${item.id}`} content={tooltipOf(item)}>
                    <div className="flex min-w-0 items-start gap-1.5">
                      <span className={cn("mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-md", KIND[item.type].tint)}>
                        <Icon className="h-3 w-3" aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-medium leading-tight">{item.title}</div>
                        <div className="truncate text-xs leading-tight text-muted-foreground">{subtitleOf(item)}</div>
                      </div>
                    </div>
                  </Hint>
                )
              })}
              {items.length > MAX_PER_DAY && (
                <Link to="/agenda" className="text-xs font-medium text-blue-700 hover:underline dark:text-blue-400">
                  + {items.length - MAX_PER_DAY} {items.length - MAX_PER_DAY === 1 ? "compromisso" : "compromissos"}
                </Link>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
