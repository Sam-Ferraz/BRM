import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { AlertTriangle, CalendarClock, Loader2, Search, X } from "lucide-react"
import { api, BiJourneyRow, BiPeriodQuery } from "@/lib/api-client"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import {
  APPOINTMENT_TYPE_LABELS,
  ORIGIN_I18N_KEYS,
  SCHEDULE_ACTION_LABELS,
  STAGES,
  daysBetween,
  fmtAgo,
  fmtDayMonth,
  fmtInt,
  fmtRange,
  fmtWhen,
} from "./bi-format"

const PAGE_SIZE = 50

type Filter = "all" | "no_action"

interface JourneyPanelProps {
  open: boolean
  onClose: () => void
  query: BiPeriodQuery
  todayIso: string
}

function StageBar({ row }: { row: BiJourneyRow }) {
  const discarded = (row.status ?? "").startsWith("discarded")
  const color = row.status === "sold" ? "#0aac23" : discarded ? "#9aa1ab" : "#257de0"
  const stageName = row.reached > 0 ? STAGES[row.reached - 1] : "Lead"
  return (
    <div className="mt-1 flex items-center gap-2">
      <div role="img" aria-label={`Etapa ${row.reached} de 5: ${stageName}${discarded ? " (descartado)" : ""}`} className="flex gap-0.5">
        {STAGES.map((stage, i) => (
          <span key={stage} className="h-[5px] w-4 rounded-full" style={{ background: i < row.reached ? color : "#e6e9ee" }} />
        ))}
      </div>
      <span className="text-xs text-muted-foreground">
        {stageName}
        {discarded ? " · descartado" : ""}
      </span>
    </div>
  )
}

function lastActivityText(row: BiJourneyRow, todayIso: string): string {
  const a = row.last_activity
  if (!a) return "Nenhum contato registrado"
  const type = APPOINTMENT_TYPE_LABELS[a.type] ?? "Atendimento"
  const ago = fmtAgo(a.at, todayIso)
  if (a.type === "visit" && a.answered) return `Visitou ${row.property_name ? `o ${row.property_name}` : "o imóvel"} ${ago}`
  if (!a.answered && a.type !== "schedule") return `${type} sem resposta, ${ago}`
  return `${type} ${ago}`
}

function NextActionCell({ row, todayIso }: { row: BiJourneyRow; todayIso: string }) {
  const next = row.next_action
  if (next) {
    const label =
      next.kind === "schedule" ? SCHEDULE_ACTION_LABELS[next.label ?? "schedule"] ?? "Agendamento" : next.label || "Compromisso"
    const late = daysBetween(next.at.slice(0, 10), todayIso) > 0
    return (
      <div className="flex items-start gap-2">
        <CalendarClock className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", late ? "text-red-600" : "text-blue-700 dark:text-blue-400")} aria-hidden="true" />
        <div className="min-w-0">
          <div className="truncate">{label}</div>
          <div className={cn("text-xs", late ? "font-medium text-red-600 dark:text-red-400" : "text-muted-foreground")}>
            {late ? `atrasada desde ${fmtDayMonth(next.at)}` : fmtWhen(next.at, todayIso, next.all_day)}
          </div>
        </div>
      </div>
    )
  }
  if (row.status === "sold") return <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">Venda concluída</span>
  if (!row.is_open) return <span className="text-xs text-muted-foreground">Encerrado</span>
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
      <AlertTriangle className="h-3 w-3" aria-hidden="true" />
      Sem ação prevista
    </span>
  )
}

/**
 * Janela flutuante com a jornada dos clientes que chegaram no período do filtro:
 * quando chegou, quem atende, o que já foi feito e a próxima ação marcada.
 */
export function JourneyPanel({ open, onClose, query, todayIso }: JourneyPanelProps) {
  const { t } = useTranslation()
  const panelRef = useRef<HTMLDivElement>(null)
  const [filter, setFilter] = useState<Filter>("all")
  const [searchInput, setSearchInput] = useState("")
  const [search, setSearch] = useState("")
  const [rows, setRows] = useState<BiJourneyRow[]>([])
  const [total, setTotal] = useState(0)
  const [withoutAction, setWithoutAction] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)

  // Busca só depois de uma pausa na digitação.
  useEffect(() => {
    const id = window.setTimeout(() => setSearch(searchInput.trim()), 300)
    return () => window.clearTimeout(id)
  }, [searchInput])

  const load = async (offset: number) => {
    setLoading(true)
    setError(false)
    try {
      const res = await api.bi.getJourney({ ...query, filter, search: search || undefined, limit: PAGE_SIZE, offset })
      setRows((prev) => (offset === 0 ? res.rows : [...prev, ...res.rows]))
      setTotal(res.total)
      setWithoutAction(res.withoutAction)
    } catch (err) {
      console.error("Erro ao carregar a jornada de clientes:", err)
      setError(true)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!open) return
    load(0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, query.from, query.to, query.timezone, query.userId, filter, search])

  // Foco na janela ao abrir e Esc para fechar.
  useEffect(() => {
    if (!open) return
    panelRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose()
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [open, onClose])

  if (!open) return null

  const shownTotal = filter === "no_action" ? withoutAction : total
  const chip = (active: boolean) =>
    cn(
      "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium transition-colors",
      active ? "border-foreground bg-foreground text-background" : "bg-card text-slate-700 hover:bg-muted dark:text-slate-200"
    )

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="false"
      aria-labelledby="bi-journey-title"
      tabIndex={-1}
      className="fixed right-3 top-[68px] z-50 flex max-h-[calc(100vh-84px)] w-[min(1040px,calc(100vw-24px))] flex-col overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-[0_24px_60px_-12px_rgba(16,24,40,0.30),0_4px_12px_rgba(16,24,40,0.08)] outline-none sm:right-6"
    >
      <div className="flex flex-col gap-3 border-b px-5 pb-3.5 pt-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="bi-journey-title" className="text-base font-semibold leading-snug">Jornada de clientes</h2>
            <p className="mt-0.5 text-[12.5px] text-muted-foreground">
              Clientes que chegaram no período · {fmtRange(query.from, query.to)}
            </p>
          </div>
          <Button variant="outline" size="icon" className="h-9 w-9 shrink-0" onClick={onClose} aria-label="Fechar jornada de clientes">
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <label className="flex h-9 min-w-[220px] max-w-[340px] flex-1 items-center gap-2 rounded-lg border px-3 text-muted-foreground focus-within:ring-2 focus-within:ring-ring">
            <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Buscar cliente ou corretor"
              aria-label="Buscar cliente ou corretor"
              className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
            />
          </label>
          <div role="group" aria-label="Filtrar lista" className="flex flex-wrap gap-1.5">
            <button type="button" aria-pressed={filter === "all"} onClick={() => setFilter("all")} className={chip(filter === "all")}>
              Todos <span className="font-semibold tabular-nums">{fmtInt(total)}</span>
            </button>
            <button type="button" aria-pressed={filter === "no_action"} onClick={() => setFilter("no_action")} className={chip(filter === "no_action")}>
              Sem ação prevista <span className="font-semibold tabular-nums">{fmtInt(withoutAction)}</span>
            </button>
          </div>
        </div>
      </div>

      <div className={cn("min-h-0 flex-1 overflow-auto px-5", loading && rows.length > 0 && "opacity-60 transition-opacity")}>
        <table className="w-full min-w-[820px] table-fixed border-separate border-spacing-0 text-[13px]">
          <thead>
            <tr>
              {[
                ["Cliente", "w-[20%]"],
                ["Chegou em", "w-[11%]"],
                ["Atendido por", "w-[17%]"],
                ["O que foi feito", "w-[28%]"],
                ["Próxima ação", "w-[24%]"],
              ].map(([label, width]) => (
                <th key={label} scope="col" className={cn(width, "sticky top-0 z-10 border-b bg-card pb-2 pt-3 text-left text-xs font-medium text-muted-foreground")}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <th scope="row" className="border-b py-2.5 pr-2 text-left align-top font-normal">
                  <div className="truncate font-medium">{row.client}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {row.client_origin && ORIGIN_I18N_KEYS[row.client_origin] ? t(ORIGIN_I18N_KEYS[row.client_origin]) : "Sem origem"}
                  </div>
                </th>
                <td className="border-b px-2 py-2.5 align-top">
                  <div className="tabular-nums">{fmtDayMonth(row.arrived_on)}</div>
                  <div className="text-xs text-muted-foreground">{fmtAgo(row.arrived_on, todayIso)}</div>
                </td>
                <td className="border-b px-2 py-2.5 align-top">
                  <div className="truncate">{row.owner_name ?? "—"}</div>
                  {row.first_transfer?.name && (
                    <div className="truncate text-xs text-muted-foreground">
                      {row.first_transfer.role === "sdr" ? "via SDR" : "repassado por"} {row.first_transfer.name.split(" ")[0]}
                    </div>
                  )}
                </td>
                <td className="border-b px-2 py-2.5 align-top">
                  <div className="truncate">{lastActivityText(row, todayIso)}</div>
                  <StageBar row={row} />
                </td>
                <td className="border-b py-2.5 pl-2 align-top">
                  <NextActionCell row={row} todayIso={todayIso} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {!loading && !error && rows.length === 0 && (
          <p className="py-10 text-center text-sm text-muted-foreground">
            {search ? "Nenhum cliente encontrado." : filter === "no_action" ? "Todo cliente em aberto tem uma ação prevista." : "Nenhum cliente chegou no período."}
          </p>
        )}
        {error && (
          <div className="flex flex-col items-center gap-2 py-10 text-sm text-muted-foreground">
            Não foi possível carregar a jornada.
            <Button variant="outline" size="sm" onClick={() => load(0)}>Tentar de novo</Button>
          </div>
        )}
        {loading && rows.length === 0 && (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Carregando…
          </div>
        )}
        {rows.length > 0 && rows.length < shownTotal && (
          <div className="flex justify-center py-3">
            <Button variant="outline" size="sm" disabled={loading} onClick={() => load(rows.length)}>
              {loading ? "Carregando…" : "Carregar mais"}
            </Button>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t px-5 py-3 text-xs text-muted-foreground">
        <span>
          Mostrando {fmtInt(rows.length)} de {fmtInt(shownTotal)} {shownTotal === 1 ? "cliente" : "clientes"}
        </span>
        <div className="flex flex-wrap gap-x-3.5 gap-y-1">
          <span className="inline-flex items-center gap-1.5"><span className="h-[5px] w-3.5 rounded-full bg-[#257de0]" />Em andamento</span>
          <span className="inline-flex items-center gap-1.5"><span className="h-[5px] w-3.5 rounded-full bg-[#0aac23]" />Venda</span>
          <span className="inline-flex items-center gap-1.5"><span className="h-[5px] w-3.5 rounded-full bg-[#9aa1ab]" />Descartado</span>
        </div>
      </div>
    </div>
  )
}
