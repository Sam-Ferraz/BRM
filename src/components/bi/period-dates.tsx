import { useEffect, useState } from "react"
import { cn } from "@/lib/utils"
import { daysBetween } from "./bi-format"

/** Mesmo limite do backend (bi-routes.ts). */
const MAX_RANGE_DAYS = 800

interface Props {
  from: string
  to: string
  /** Hoje no fuso do usuario: o periodo nao passa daqui. */
  today: string
  onChange: (range: { from: string; to: string }) => void
  className?: string
}

/**
 * Datas do periodo do BI, editaveis. So aplica quando as duas datas formam um
 * periodo valido: ao digitar, o navegador emite anos incompletos (0002, 0020)
 * que nao podem virar consulta. Saindo do campo com valor invalido, volta.
 */
export function PeriodDates({ from, to, today, onChange, className }: Props) {
  const [draft, setDraft] = useState({ from, to })
  useEffect(() => setDraft({ from, to }), [from, to])

  const isValid = (r: { from: string; to: string }) =>
    r.from >= "2000-01-01" && r.from <= r.to && r.to <= today && daysBetween(r.from, r.to) < MAX_RANGE_DAYS

  const change = (next: { from: string; to: string }) => {
    setDraft(next)
    if (isValid(next)) onChange(next)
  }
  const invalid = !isValid(draft)

  return (
    <div
      role="group"
      aria-label="Datas do período"
      title={invalid ? "Escolha uma data inicial antes da final, até hoje" : undefined}
      onBlur={(e) => {
        if (invalid && !e.currentTarget.contains(e.relatedTarget)) setDraft({ from, to })
      }}
      className={cn(
        "flex h-9 items-center gap-2 rounded-md border bg-card px-3 text-sm focus-within:ring-2 focus-within:ring-ring",
        invalid && "border-red-500",
        className
      )}
    >
      <input
        type="date"
        aria-label="Data inicial"
        value={draft.from}
        max={draft.to || today}
        onChange={(e) => change({ ...draft, from: e.target.value })}
        className="bi-date bi-date-plain h-8 min-w-0 flex-1 bg-transparent outline-none sm:w-[124px] sm:flex-none"
      />
      <span className="text-muted-foreground">até</span>
      <input
        type="date"
        aria-label="Data final"
        value={draft.to}
        min={draft.from}
        max={today}
        onChange={(e) => change({ ...draft, to: e.target.value })}
        className="bi-date h-8 min-w-0 flex-1 bg-transparent outline-none sm:w-[124px] sm:flex-none"
      />
    </div>
  )
}
