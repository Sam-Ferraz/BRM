import { useCallback, useEffect, useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { ArrowLeft, Route as RouteIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { TooltipProvider } from "@/components/ui/tooltip"
import { UserFilter, UserFilterValue } from "@/components/analytics/user-filter"
import { OriginFilter, OriginFilterValue } from "@/components/analytics/origin-filter"
import { useTimezone } from "@/hooks/use-timezone"
import { api, BiOverview, BiPeriodQuery } from "@/lib/api-client"
import { cn } from "@/lib/utils"
import { BiPeriodKey, PERIOD_OPTIONS, fmtInt, fmtRange, periodRange } from "@/components/bi/bi-format"
import { FunnelCard } from "@/components/bi/funnel-card"
import { WorkCard } from "@/components/bi/work-card"
import { OriginsCard } from "@/components/bi/origins-card"
import { CadenceCard } from "@/components/bi/cadence-card"
import { CallsCard } from "@/components/bi/calls-card"
import { SecretaryCard } from "@/components/bi/secretary-card"
import { ProposalsCard, VisitsCard } from "@/components/bi/recent-tables"
import { AgendaStrip } from "@/components/bi/agenda-strip"
import { JourneyPanel } from "@/components/bi/journey-panel"

/**
 * Painel de Gestão (BI) — uma página só, para o gestor acompanhar o comercial:
 * funil, trabalhos × meta, origem dos novos clientes, SLA de cadência,
 * secretaria (IA + SDR), propostas, visitas, agenda da semana e a jornada dos
 * clientes numa janela flutuante. Todos os blocos seguem o mesmo filtro de
 * período e corretor (o backend aplica resolveUserScope).
 *
 * O BI antigo continua em /analytics-legacy.
 */
export default function AnalyticsPage() {
  const timezone = useTimezone()
  const [periodKey, setPeriodKey] = useState<BiPeriodKey>("30d")
  const [selectedUser, setSelectedUser] = useState<UserFilterValue>("all")
  const [selectedOrigin, setSelectedOrigin] = useState<OriginFilterValue>("all")
  const [data, setData] = useState<BiOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [journeyOpen, setJourneyOpen] = useState(false)

  const range = useMemo(() => periodRange(periodKey, timezone), [periodKey, timezone])
  const query = useMemo<BiPeriodQuery>(
    () => ({
      ...range,
      timezone,
      userId: selectedUser === "all" ? undefined : selectedUser,
      origin: selectedOrigin === "all" ? undefined : selectedOrigin,
    }),
    [range, timezone, selectedUser, selectedOrigin]
  )

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(false)
    api.bi
      .getOverview(query)
      .then((res) => {
        if (!active) return
        setData(res)
        setUpdatedAt(new Date())
      })
      .catch((err) => {
        console.error("Erro ao carregar o painel de gestão:", err)
        if (active) setError(true)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [query, reloadKey])

  const closeJourney = useCallback(() => setJourneyOpen(false), [])
  const updatedLabel = updatedAt
    ? `Atualizado às ${updatedAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`
    : "Carregando…"

  return (
    <TooltipProvider delayDuration={150}>
      <div className="min-h-screen bg-slate-50 dark:bg-background">
        <div className="mx-auto flex max-w-[1800px] flex-col gap-3.5 px-3 py-4 sm:px-6">
          <header className="flex flex-wrap items-center gap-x-4 gap-y-3">
            <div className="mr-2 flex items-center gap-2.5">
              <Button asChild variant="ghost" size="icon" className="h-9 w-9 shrink-0">
                <Link to="/dashboard" aria-label="Voltar para o início">
                  <ArrowLeft className="h-4 w-4" />
                </Link>
              </Button>
              <div>
                <h1 className="text-lg font-semibold leading-tight tracking-tight">Painel de gestão</h1>
                <p className="text-xs text-muted-foreground">{updatedLabel}</p>
              </div>
            </div>

            <div role="group" aria-label="Período" className="flex gap-0.5 rounded-lg bg-slate-200/70 p-[3px] dark:bg-muted">
              {PERIOD_OPTIONS.map((option) => {
                const active = option.key === periodKey
                return (
                  <button
                    key={option.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setPeriodKey(option.key)}
                    className={cn(
                      "h-8 rounded-md px-3 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      active ? "bg-card font-semibold text-foreground shadow-sm" : "text-slate-600 hover:text-foreground dark:text-slate-300"
                    )}
                  >
                    {option.label}
                  </button>
                )
              })}
            </div>
            <span className="text-[13px] text-muted-foreground">{fmtRange(range.from, range.to)}</span>
            <UserFilter value={selectedUser} onChange={setSelectedUser} className="h-9 w-[210px]" />
            <OriginFilter value={selectedOrigin} onChange={setSelectedOrigin} className="h-9 w-[190px]" />

            <Button
              className="ml-auto h-9 gap-2"
              onClick={() => setJourneyOpen((open) => !open)}
              aria-expanded={journeyOpen}
              aria-haspopup="dialog"
            >
              <RouteIcon className="h-4 w-4" aria-hidden="true" />
              Jornada de clientes
              {data && (
                <span className="rounded-full bg-white/15 px-1.5 text-xs font-semibold tabular-nums">{fmtInt(data.origins.total)}</span>
              )}
            </Button>
          </header>

          {!data && loading && <PageSkeleton />}

          {!data && !loading && error && (
            <div className="flex flex-col items-center gap-3 rounded-2xl border bg-card px-6 py-16 text-center">
              <p className="text-sm text-muted-foreground">Não foi possível carregar o painel.</p>
              <Button variant="outline" size="sm" onClick={() => setReloadKey((k) => k + 1)}>Tentar de novo</Button>
            </div>
          )}

          {data && (
            <main className={cn("flex flex-col gap-3.5 transition-opacity", loading && "opacity-60")} aria-busy={loading}>
              {error && (
                <p className="text-xs text-red-600">Não foi possível atualizar agora; mostrando os últimos números carregados.</p>
              )}
              <div className="flex flex-wrap items-stretch gap-3.5">
                <div className="grid min-w-0 flex-[999_1_640px] gap-3.5" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(360px, 100%), 1fr))" }}>
                  <FunnelCard funnel={data.funnel} />
                  <WorkCard work={data.work} />
                </div>
                <div className="flex min-w-0 flex-[1_1_360px] [&>section]:flex-1">
                  <ProposalsCard proposals={data.proposals} />
                </div>
              </div>

              <div className="flex flex-wrap items-stretch gap-3.5">
                <div className="grid min-w-0 flex-[999_1_640px] gap-3.5" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(250px, 100%), 1fr))" }}>
                  <OriginsCard origins={data.origins} />
                  <CadenceCard cadence={data.cadence} />
                  <CallsCard calls={data.calls} />
                  <SecretaryCard secretary={data.secretary} filteredByUser={query.userId !== undefined} />
                </div>
                <div className="flex min-w-0 flex-[1_1_360px] [&>section]:flex-1">
                  <VisitsCard visits={data.visits} todayIso={range.to} />
                </div>
              </div>

              <AgendaStrip agenda={data.agenda} />
            </main>
          )}
        </div>

        <JourneyPanel open={journeyOpen} onClose={closeJourney} query={query} todayIso={range.to} />
      </div>
    </TooltipProvider>
  )
}

function PageSkeleton() {
  return (
    <div className="flex flex-col gap-3.5" aria-label="Carregando o painel">
      <div className="flex flex-wrap gap-3.5">
        <div className="grid min-w-0 flex-[999_1_640px] gap-3.5" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(360px, 100%), 1fr))" }}>
          <Skeleton className="h-[330px] rounded-2xl" />
          <Skeleton className="h-[330px] rounded-2xl" />
        </div>
        <Skeleton className="h-[330px] min-w-0 flex-[1_1_360px] rounded-2xl" />
      </div>
      <div className="flex flex-wrap gap-3.5">
        <div className="grid min-w-0 flex-[999_1_640px] gap-3.5" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(250px, 100%), 1fr))" }}>
          <Skeleton className="h-[310px] rounded-2xl" />
          <Skeleton className="h-[310px] rounded-2xl" />
          <Skeleton className="h-[310px] rounded-2xl" />
          <Skeleton className="h-[310px] rounded-2xl" />
        </div>
        <Skeleton className="h-[310px] min-w-0 flex-[1_1_360px] rounded-2xl" />
      </div>
      <Skeleton className="h-[130px] rounded-2xl" />
    </div>
  )
}
