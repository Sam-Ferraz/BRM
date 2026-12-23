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
import { BiPeriodKey, PERIOD_OPTIONS, fmtInt, periodRange, todayIsoIn } from "@/components/bi/bi-format"
import { PeriodDates } from "@/components/bi/period-dates"
import { FunnelCard } from "@/components/bi/funnel-card"
import { WorkCard } from "@/components/bi/work-card"
import { OriginsCard } from "@/components/bi/origins-card"
import { FirstContactCard } from "@/components/bi/first-contact-card"
import { CallsCard } from "@/components/bi/calls-card"
import { SecretaryCard } from "@/components/bi/secretary-card"
import { ProposalsCard, VisitsCard } from "@/components/bi/recent-tables"
import { AgendaStrip } from "@/components/bi/agenda-strip"
import { JourneyPanel } from "@/components/bi/journey-panel"

/**
 * Painel de Gestão (BI) — uma página só, para o gestor acompanhar o comercial:
 * funil, trabalhos × meta, origem dos novos clientes, SLA de primeiro atendimento,
 * secretaria (IA + SDR), propostas, visitas, agenda da semana e a jornada dos
 * clientes numa janela flutuante. Todos os blocos seguem o mesmo filtro de
 * período e corretor (o backend aplica resolveUserScope).
 *
 * O BI antigo continua em /analytics-legacy.
 */
export default function AnalyticsPage() {
  const timezone = useTimezone()
  const [periodKey, setPeriodKey] = useState<BiPeriodKey>("30d")
  /** Datas escolhidas a mao; null = vale o botao de periodo. */
  const [customRange, setCustomRange] = useState<{ from: string; to: string } | null>(null)
  const [selectedUser, setSelectedUser] = useState<UserFilterValue>("all")
  const [selectedOrigin, setSelectedOrigin] = useState<OriginFilterValue>("all")
  const [data, setData] = useState<BiOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [journeyOpen, setJourneyOpen] = useState(false)

  const range = useMemo(() => customRange ?? periodRange(periodKey, timezone), [customRange, periodKey, timezone])
  const today = todayIsoIn(timezone)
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

  return (
    <TooltipProvider delayDuration={150}>
      <div className="min-h-screen bg-slate-50 dark:bg-background">
        <div className="mx-auto flex max-w-[1800px] flex-col gap-3.5 px-3 py-4 sm:px-6">
          <header className="flex flex-wrap items-center gap-x-4 gap-y-3">
            <div className="flex w-full items-center gap-2.5 sm:mr-2 sm:w-auto">
              <Button asChild variant="ghost" size="icon" className="h-9 w-9 shrink-0">
                <Link to="/dashboard" aria-label="Voltar para o início">
                  <ArrowLeft className="h-4 w-4" />
                </Link>
              </Button>
              <h1 className="text-2xl font-semibold leading-tight tracking-tight">
                <span className="sm:hidden">BI</span>
                <span className="hidden sm:inline">Business Intelligence</span>
              </h1>
            </div>

            <div role="group" aria-label="Período" className="flex gap-0.5 rounded-lg bg-slate-200/70 p-[3px] dark:bg-muted">
              {PERIOD_OPTIONS.map((option) => {
                const active = customRange === null && option.key === periodKey
                return (
                  <button
                    key={option.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setPeriodKey(option.key)
                      setCustomRange(null)
                    }}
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
            <PeriodDates
              from={range.from}
              to={range.to}
              today={today}
              onChange={setCustomRange}
              className="w-full sm:w-auto"
            />
            {/* No celular: origens e corretores lado a lado, com a mesma largura */}
            <div className="flex w-full items-center gap-2 sm:w-auto sm:flex-row-reverse sm:gap-4">
              <OriginFilter value={selectedOrigin} onChange={setSelectedOrigin} className="h-9 min-w-0 flex-1 px-2 sm:w-[190px] sm:flex-none sm:px-3 [&>svg:first-child]:mr-1" />
              <UserFilter value={selectedUser} onChange={setSelectedUser} className="h-9 min-w-0 flex-1 px-2 sm:w-[210px] sm:flex-none sm:px-3 [&>svg:first-child]:mr-1" />
            </div>

            <Button
              className="mr-auto h-9 gap-2 sm:ml-auto sm:mr-0"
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
                  <FirstContactCard firstContact={data.firstContact} />
                  <CallsCard calls={data.calls} />
                  <SecretaryCard secretary={data.secretary} filteredByUser={query.userId !== undefined} />
                </div>
                <div className="flex min-w-0 flex-[1_1_360px] [&>section]:flex-1">
                  <VisitsCard visits={data.visits} todayIso={today} />
                </div>
              </div>

              <AgendaStrip agenda={data.agenda} />
            </main>
          )}
        </div>

        <JourneyPanel open={journeyOpen} onClose={closeJourney} query={query} todayIso={today} />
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
