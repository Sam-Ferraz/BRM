import { useEffect, useState } from "react"
import { api, type UserAvailability } from "@/lib/api-client"
import { getUserTimezone } from "@/lib/datetime"

/** Faixa mostrada na barra, em minutos: 08h às 18h. */
const DAY_START = 8 * 60
const DAY_END = 18 * 60
const HOURS = ["08h", "10h", "12h", "14h", "16h"]

const toPercent = (min: number) =>
  Math.min(100, Math.max(0, ((min - DAY_START) / (DAY_END - DAY_START)) * 100))
const toHour = (min: number) =>
  `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`

interface Props {
  /** yyyy-MM-dd */
  date: string
  /** Horário escolhido, em minutos do dia; null = horário inválido. */
  selection: { start: number; end: number } | null
}

/** Quem está livre ou ocupado no horário do compromisso que está sendo criado. */
export function ColleagueAvailability({ date, selection }: Props) {
  // Guarda a data junto: resposta de outro dia não pode aparecer como a deste
  const [result, setResult] = useState<{ date: string; people: UserAvailability[] | null } | null>(null)

  useEffect(() => {
    if (!/^[2-9]\d{3}-\d{2}-\d{2}$/.test(date)) return
    let active = true
    api.calendar
      .getAvailability(date, getUserTimezone())
      .then((res) => active && setResult({ date, people: res.data }))
      .catch(() => active && setResult({ date, people: null }))
    return () => {
      active = false
    }
  }, [date])

  const loaded = result?.date === date ? result : null
  if (loaded?.people?.length === 0) return null // conta de um usuário só

  return (
    <div className="space-y-2">
      <h3 className="text-sm font-medium">Disponibilidade dos demais usuários</h3>
      {!loaded ? (
        <p className="text-sm text-muted-foreground">Carregando…</p>
      ) : !loaded.people ? (
        <p role="alert" className="text-sm text-amber-700">Não foi possível carregar a disponibilidade.</p>
      ) : (
        <>
          <div className="max-h-[230px] space-y-3 overflow-y-auto pr-1">
            <div aria-hidden="true" className="sticky top-0 z-10 grid grid-cols-5 bg-background text-xs text-muted-foreground">
              {HOURS.map((h) => <span key={h}>{h}</span>)}
            </div>
            {loaded.people.map((person) => {
              const busy =
                selection !== null &&
                person.events.some((e) => e.start_min < selection.end && e.end_min > selection.start)
              const label = selection === null ? "Confira o horário" : busy ? "Ocupado" : "Livre"
              const color = selection === null ? "#52747a" : busy ? "#b45309" : "#047857"
              return (
                <div key={person.user_id} className="space-y-1">
                  <div className="flex items-center justify-between gap-3 text-sm">
                    <span className="truncate">{person.user_name}</span>
                    <span className="shrink-0 font-semibold" style={{ color }}>{label}</span>
                  </div>
                  <div className="relative h-[26px] overflow-hidden rounded-md bg-muted/60">
                    {person.events
                      .filter((e) => e.end_min > DAY_START && e.start_min < DAY_END)
                      .map((e, i) => {
                        const text = e.title ?? "Ocupado"
                        const left = toPercent(e.start_min)
                        return (
                          <div
                            key={i}
                            title={`${text}, ${toHour(e.start_min)} às ${toHour(e.end_min)}`}
                            className="absolute bottom-0.5 top-0.5 truncate rounded bg-border px-1.5 text-xs leading-[22px]"
                            style={{ left: `${left}%`, width: `${toPercent(e.end_min) - left}%` }}
                          >
                            {text}
                          </div>
                        )
                      })}
                    {selection && toPercent(selection.end) > toPercent(selection.start) && (
                      <div
                        aria-hidden="true"
                        className="absolute inset-y-0 rounded-md border-2"
                        style={{
                          borderColor: color,
                          left: `${toPercent(selection.start)}%`,
                          width: `${toPercent(selection.end) - toPercent(selection.start)}%`,
                        }}
                      />
                    )}
                  </div>
                </div>
              )
            })}
          </div>
          <p className="text-xs text-muted-foreground">Não inclui eventos do Google Agenda dos colegas.</p>
        </>
      )}
    </div>
  )
}
