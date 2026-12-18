import { useState, useEffect, useMemo } from "react"
import { Link } from "react-router-dom"
import { useTranslation } from "react-i18next"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { ArrowLeft, BarChart3, TrendingUp } from "lucide-react"
import { ChartContainer } from "@/components/ui/chart-simple"
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, ResponsiveContainer, Tooltip, LabelList, Legend } from "recharts"
import { useAuth } from "@/hooks/use-auth"
import { api, AppointmentAnalytics, AppointmentAnalyticsByType, DealFunnelStage, ProposalWithDetails, Deal } from "@/lib/api-client"
import { formatDateForChart } from "@/lib/datetime"
import { useTimezone } from "@/hooks/use-timezone"
import { DealFunnelChart } from "@/components/charts/deal-funnel-chart"
import { PerformanceByOriginRadar } from "@/components/analytics/performance-by-origin-radar"
import {
  DateRangeFilter,
  DateRangeValue,
  computePresetRange,
  toIsoDate,
} from "@/components/analytics/date-range-filter"
import { UserFilter, UserFilterValue } from "@/components/analytics/user-filter"

const formatAppointmentAnalytics = (analytics: AppointmentAnalytics[], t: any) => {
  return analytics.map(item => ({
    date: formatDateForChart(item.date, t),
    [t('answered')]: parseInt(item.answered),
    [t('notAnswered')]: parseInt(item.not_answered),
  }))
}

/**
 * Combina TUDO num único dataset com 4 séries por dia + preenche dias vazios
 * no range solicitado. Isso garante que o eixo X mostre TODOS os dias do
 * período (últimos 30 dias, últimos 7 etc), mesmo aqueles sem atendimento —
 * ajuda o usuário a enxergar a tendência e os "vazios" reais.
 *
 * "Visita" no contexto do BRM = visita presencial ao imóvel (appointment
 * type='visit'). Os demais tipos (chat, call, in_person) são "atendimentos"
 * pré-visita. Chaves internas de status ainda usam 'visit_done_*' por
 * compatibilidade (renomear exigiria migration).
 */
const formatCombinedAnalytics = (
  byType: AppointmentAnalyticsByType,
  t: any,
  range?: { from?: string; to?: string }
) => {
  // Coleta todas as datas de todos os tipos e agrega
  const map = new Map<string, {
    atendResp: number; atendNao: number;
    apresResp: number; apresNao: number;
    agendados: number;
  }>()

  for (const [type, series] of Object.entries(byType || {})) {
    for (const item of series || []) {
      const cur = map.get(item.date) ?? { atendResp: 0, atendNao: 0, apresResp: 0, apresNao: 0, agendados: 0 }
      const answered = parseInt(item.answered) || 0
      const notAnswered = parseInt(item.not_answered) || 0
      if (type === 'visit') {
        cur.apresResp += answered
        cur.apresNao += notAnswered
        // Regra de negocio (pedido do usuario): visita REALIZADA tambem conta
        // como atendimento realizado (visita e um tipo de atendimento mais
        // avancado — nao ha como ter visita sem atendimento previo). "Nao
        // realizada" fica so na barra de Visitas, pq uma visita que nao
        // aconteceu nao implica atendimento feito.
        cur.atendResp += answered
      } else if (type === 'schedule') {
        // Agendamento: compromisso futuro marcado. Backend persiste sempre
        // com answered=true. Exibido na barra dedicada 'Agendamentos' e
        // tambem contabilizado como atendimento realizado (pedido do usuario:
        // marcar um agendamento ja' representa contato bem-sucedido com o
        // cliente, assim como a visita).
        cur.agendados += answered + notAnswered
        cur.atendResp += answered
      } else {
        cur.atendResp += answered
        cur.atendNao += notAnswered
      }
      map.set(item.date, cur)
    }
  }

  // Se range foi informado, preenche todos os dias entre from e to (mesmo vazios)
  if (range?.from && range?.to) {
    const start = new Date(range.from + 'T00:00:00')
    const end = new Date(range.to + 'T00:00:00')
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const iso = d.toISOString().slice(0, 10)
      if (!map.has(iso)) {
        map.set(iso, { atendResp: 0, atendNao: 0, apresResp: 0, apresNao: 0, agendados: 0 })
      }
    }
  }

  return Array.from(map.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, v]) => ({
      date: formatDateForChart(date, t),
      'Atendimentos realizados': v.atendResp,
      'Atendimentos não realizados': v.atendNao,
      'Visitas realizadas': v.apresResp,
      'Visitas não realizadas': v.apresNao,
      'Agendamentos': v.agendados,
    }))
}

/** Cartão de indicador da coluna à direita do gráfico de Atendimento. */
function StatCard({
  icon,
  iconBg,
  label,
  value,
  valueClassName,
  title,
}: {
  icon: React.ReactNode
  iconBg: string
  label: string
  value: string
  valueClassName: string
  title?: string
}) {
  return (
    <Card className="flex-1" title={title}>
      <CardContent className="p-4 h-full flex items-center">
        <div className="flex items-center gap-3">
          <div className={`p-2.5 rounded-lg shrink-0 ${iconBg}`}>{icon}</div>
          <div className="min-w-0">
            <p className="text-sm font-medium text-muted-foreground truncate">{label}</p>
            <p className={`text-2xl font-bold ${valueClassName}`}>{value}</p>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}

// Generate header colors for appointment types (for the type indicator)
const getTypeHeaderColor = (index: number) => {
  const colors = [
    { gradient: 'from-blue-500 to-blue-600' }, // Blue
    { gradient: 'from-purple-500 to-purple-600' }, // Purple
    { gradient: 'from-amber-500 to-amber-600' }, // Amber
    { gradient: 'from-violet-500 to-violet-600' }, // Violet
    { gradient: 'from-cyan-500 to-cyan-600' }, // Cyan
    { gradient: 'from-indigo-500 to-indigo-600' }, // Indigo
  ]
  return colors[index % colors.length]
}

// Consistent colors for answered/not answered
const getAnswerColors = () => ({
  answered: {
    primary: 'hsl(var(--chart-2))', // Green from CSS variables
    secondary: 'hsl(var(--chart-2))',
    gradient: 'from-emerald-500 to-emerald-600 dark:from-emerald-400 dark:to-emerald-500'
  },
  notAnswered: {
    primary: 'hsl(var(--destructive))', // Red from CSS variables
    secondary: 'hsl(var(--destructive))',
    gradient: 'from-red-500 to-red-600 dark:from-red-400 dark:to-red-500'
  }
})

// Translate appointment types
const getAppointmentTypeTranslation = (type: string, t: any) => {
  switch (type) {
    case 'chat':
      return t('chatType')
    case 'call':
      return t('callType')
    case 'in_person':
      return t('inPersonType')
    case 'visit':
      return t('visitType')
    case 'schedule':
      return t('scheduleType')
    default:
      return type
  }
}

export default function AnalyticsPage() {
  const { t } = useTranslation()
  const { user } = useAuth()
  const timezone = useTimezone()

  const initialAppointmentsRange = useMemo<DateRangeValue>(() => {
    const { from, to } = computePresetRange("last30Days")
    return { from, to, preset: "last30Days" }
  }, [])

  // Funil começa em "Tempo total" — sem filtro de período, todos os negócios entram
  const [funnelDateRange, setFunnelDateRange] = useState<DateRangeValue>({ preset: "allTime" })
  const [appointmentsDateRange, setAppointmentsDateRange] = useState<DateRangeValue>(initialAppointmentsRange)

  // Filtro por corretor — vale pra TODOS os gráficos da página de uma vez.
  // Começa em "all" pra manter exatamente o que a página sempre mostrou.
  const [selectedUser, setSelectedUser] = useState<UserFilterValue>("all")
  const userIdFilter = selectedUser === "all" ? undefined : selectedUser

  const [appointmentAnalytics, setAppointmentAnalytics] = useState<AppointmentAnalytics[]>([])
  const [appointmentAnalyticsByType, setAppointmentAnalyticsByType] = useState<AppointmentAnalyticsByType>({})
  const [funnelData, setFunnelData] = useState<DealFunnelStage[]>([])
  // Ao lado do funil: 15 últimas propostas + 15 últimas visitas (deals visit_done_*)
  const [lastProposals, setLastProposals] = useState<ProposalWithDetails[]>([])
  const [lastPresentations, setLastPresentations] = useState<Deal[]>([])
  const [initialLoading, setInitialLoading] = useState(true)
  const [refetching, setRefetching] = useState(false)
  // Meta MENSAL: do corretor selecionado, ou a soma da equipe ativa em "Todos".
  const [metaMensal, setMetaMensal] = useState(0)

  // Indicadores do período filtrado, ao lado do gráfico de Atendimento.
  const totalRealizados = useMemo(
    () => appointmentAnalytics.reduce((sum, item) => sum + parseInt(String(item.answered)), 0),
    [appointmentAnalytics]
  )
  const totalNaoRealizados = useMemo(
    () => appointmentAnalytics.reduce((sum, item) => sum + parseInt(String(item.not_answered)), 0),
    [appointmentAnalytics]
  )
  const taxaConversao = useMemo(() => {
    const total = totalRealizados + totalNaoRealizados
    return total > 0 ? `${((totalRealizados / total) * 100).toFixed(1)}%` : '0%'
  }, [totalRealizados, totalNaoRealizados])

  // Quando o filtro está em 'allTime', from/to são undefined → não envia ao backend
  const funnelFromIso = useMemo(
    () => (funnelDateRange.from ? toIsoDate(funnelDateRange.from) : undefined),
    [funnelDateRange.from]
  )
  const funnelToIso = useMemo(
    () => (funnelDateRange.to ? toIsoDate(funnelDateRange.to) : undefined),
    [funnelDateRange.to]
  )
  const appointmentsFromIso = useMemo(
    () => (appointmentsDateRange.from ? toIsoDate(appointmentsDateRange.from) : undefined),
    [appointmentsDateRange.from]
  )
  const appointmentsToIso = useMemo(
    () => (appointmentsDateRange.to ? toIsoDate(appointmentsDateRange.to) : undefined),
    [appointmentsDateRange.to]
  )

  useEffect(() => {
    const fetchData = async () => {
      try {
        setRefetching(true)
        const [analytics, analyticsByType, funnel, proposals, deals] = await Promise.all([
          // Atendimentos: sempre passa from/to (mantém comportamento atual)
          appointmentsFromIso && appointmentsToIso
            ? api.appointments.getAnalyticsByDateRange({
                from: appointmentsFromIso,
                to: appointmentsToIso,
                timezone,
                dateField: 'scheduled_datetime',
                userId: userIdFilter,
              })
            : Promise.resolve({ data: [] as AppointmentAnalytics[] }),
          appointmentsFromIso && appointmentsToIso
            ? api.appointments.getAnalyticsByTypeByDateRange({
                from: appointmentsFromIso,
                to: appointmentsToIso,
                timezone,
                dateField: 'scheduled_datetime',
                userId: userIdFilter,
              })
            : Promise.resolve({ data: {} as AppointmentAnalyticsByType }),
          // Funil: se 'allTime', não manda from/to → backend retorna todos os deals
          api.deals.getFunnel(
            funnelFromIso && funnelToIso
              ? { from: funnelFromIso, to: funnelToIso, timezone, dateField: 'origin_date', userId: userIdFilter }
              : { timezone, dateField: 'origin_date', userId: userIdFilter }
          ),
          // Últimas 15 propostas (ordenadas por data desc)
          api.proposals.getAll({ sortBy: 'proposal_date', sortOrder: 'desc' }),
          // Todos os deals — filtramos as visitas (visit_done_*) no frontend
          // porque o backend só aceita status único e queremos os 3 variantes
          api.deals.getAll({ sortBy: 'updated_at', sortOrder: 'desc' }),
        ])

        setAppointmentAnalytics(analytics.data)
        setAppointmentAnalyticsByType(analyticsByType.data)
        setFunnelData(funnel.data)
        setLastProposals((proposals.data ?? []).slice(0, 15))
        setLastPresentations(
          (deals.data ?? []).filter((d) => d.status === 'visit_done').slice(0, 15)
        )
      } catch (error) {
        console.error('Error fetching analytics data:', error)
        setAppointmentAnalytics([])
        setAppointmentAnalyticsByType({})
        setFunnelData([])
        setLastProposals([])
        setLastPresentations([])
      } finally {
        setRefetching(false)
        setInitialLoading(false)
      }
    }

    fetchData()
  }, [timezone, funnelFromIso, funnelToIso, appointmentsFromIso, appointmentsToIso, userIdFilter])

  // A meta só depende do corretor selecionado, não do período — por isso fica
  // num efeito separado em vez de entrar no Promise.all acima.
  useEffect(() => {
    let ativo = true
    api.userMgmt
      .getGoalTotal({ userId: userIdFilter })
      .then((res) => {
        if (ativo) setMetaMensal(res.total ?? 0)
      })
      .catch(() => {
        // Falha aqui não pode derrubar os gráficos — o card mostra "—".
        if (ativo) setMetaMensal(0)
      })
    return () => {
      ativo = false
    }
  }, [userIdFilter])

  if (initialLoading) {
    return (
      <div className="min-h-screen bg-background">
        {/* Header */}
        <header className="bg-card shadow-sm border-b">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="flex justify-between items-center h-16">
              <div className="flex items-center">
                <Link to="/dashboard">
                  <Button variant="ghost" size="sm">
                    <ArrowLeft className="w-4 h-4 mr-2" />
                    {t('backButton')}
                  </Button>
                </Link>
              </div>
              <div className="flex items-center space-x-4"></div>
            </div>
          </div>
        </header>

        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <h2 className="text-xl font-semibold flex items-center gap-2 text-foreground mb-8">
            <BarChart3 className="w-5 h-5" />
            Business Intelligence
          </h2>
          <div className="flex items-center justify-center h-64">
            <div className="text-center">
              <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto"></div>
              <p className="mt-4 text-muted-foreground">{t('loading')}</p>
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <header className="bg-card shadow-sm border-b">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex justify-between items-center h-16">
            <div className="flex items-center">
              <Link to="/dashboard">
                <Button variant="ghost" size="sm">
                  <ArrowLeft className="w-4 h-4 mr-2" />
                  {t('backButton')}
                </Button>
              </Link>
            </div>
            <div className="flex items-center space-x-4"></div>
          </div>
        </div>
      </header>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="space-y-8">
          <h2 className="text-xl font-semibold flex items-center gap-2 text-foreground">
            <BarChart3 className="w-5 h-5" />
            Business Intelligence
          </h2>

          {refetching && (
            <p className="text-xs text-muted-foreground/70">{t('loading')}…</p>
          )}

          {/* === FUNNEL SECTION === */}
          <section className="space-y-4">
            {/* Período (desta seção) à esquerda, corretor à direita. O corretor
                é o MESMO estado nas duas seções de propósito: ele vale pra
                página inteira, só está repetido aqui e lá embaixo pra ficar
                sempre à mão sem precisar rolar. */}
            <div className="flex flex-wrap items-center justify-end gap-3">
              <span className="text-sm text-muted-foreground">{t('filterByPeriod')}</span>
              <DateRangeFilter value={funnelDateRange} onChange={setFunnelDateRange} />
              <span className="text-sm text-muted-foreground">Corretor</span>
              <UserFilter value={selectedUser} onChange={setSelectedUser} />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {/* Coluna esquerda 2/3: Funil */}
              <Card className="lg:col-span-2 bg-gradient-to-br from-slate-50 to-white dark:from-slate-900/50 dark:to-slate-800/50 border-slate-200 dark:border-slate-700 dark:backdrop-blur-sm dark:bg-slate-900/80">
                <CardHeader className="pb-4 px-3 sm:px-6">
                  <CardTitle className="text-xl font-semibold text-foreground flex items-center gap-3">
                    <div className="w-2 h-8 rounded-full" style={{ backgroundColor: '#0c343d' }}></div>
                    {t('dealFunnel')}
                  </CardTitle>
                </CardHeader>
                <CardContent className="pt-0 px-3 sm:px-6">
                  <DealFunnelChart data={funnelData} />
                </CardContent>
              </Card>

              {/* Coluna direita 1/3: Propostas + Últimas visitas */}
              <div className="lg:col-span-1 space-y-4">
                <LastProposalsCard proposals={lastProposals} />
                <LastPresentationsCard presentations={lastPresentations} />
              </div>
            </div>

            {/* Radar: Performance x Tipo de Origem — comparação de estágios do funil
                por origem do cliente (Lead Online, Indicação, Plantão etc). */}
            <PerformanceByOriginRadar userId={userIdFilter} />
          </section>

          {/* === APPOINTMENTS SECTION === */}
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-end gap-3">
              <span className="text-sm text-muted-foreground">{t('filterByPeriod')}</span>
              <DateRangeFilter value={appointmentsDateRange} onChange={setAppointmentsDateRange} />
              <span className="text-sm text-muted-foreground">Corretor</span>
              <UserFilter value={selectedUser} onChange={setSelectedUser} />
            </div>

            {/* Gráfico 3/4 à esquerda, indicadores empilhados 1/4 à direita —
                mesma divisão que a seção do funil usa logo acima. */}
            <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">

            {/* Main Chart: Atendimento e Visitas — 4 séries combinadas */}
            <Card className="lg:col-span-3 w-full bg-gradient-to-br from-slate-50 to-white dark:from-slate-900/50 dark:to-slate-800/50 border-slate-200 dark:border-slate-700 dark:backdrop-blur-sm dark:bg-slate-900/80">
              <CardHeader className="pb-4 px-3 sm:px-6">
                <CardTitle className="text-xl font-semibold text-foreground flex items-center gap-3">
                  <div className="w-2 h-8 rounded-full" style={{ backgroundColor: '#0c343d' }}></div>
                  Atendimento &amp; Visitas
                </CardTitle>
              </CardHeader>
            <CardContent className="pt-0 px-3 sm:px-6">
              <ChartContainer
                config={{
                  // Paleta com 2 tons proximos ao #0c343d (marca):
                  //   ATENDIMENTOS  = teal escuro    #0c343d  (realizados: base)
                  //                   teal claro     #5a8792  (nao realizados)
                  //   VISITAS       = ambar escuro   #3d340c  (realizadas: hue shift)
                  //                   ambar claro    #8d834a  (nao realizadas)
                  //
                  // Sao complementares no circulo cromatico e proximas em
                  // luminosidade — contraste natural sem cor gritante.
                  'Atendimentos realizados':      { label: 'Atendimentos realizados',      color: '#0c343d' },
                  'Atendimentos não realizados':  { label: 'Atendimentos não realizados',  color: '#5a8792' },
                  'Visitas realizadas':    { label: 'Visitas realizadas',    color: '#999999' },
                  'Visitas não realizadas': { label: 'Visitas não realizadas', color: '#d4d4d4' },
                  // Agendamento: amarelo mostarda (hue ambar escurecido) — categoria
                  // distinta de atendimento/visita, com peso visual proprio.
                  'Agendamentos': { label: 'Agendamentos', color: '#c9a227' },
                }}
                className="h-[280px]"
              >
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={formatCombinedAnalytics(appointmentAnalyticsByType, t, {
                      from: appointmentsFromIso,
                      to: appointmentsToIso,
                    })}
                    margin={{ top: 20, right: 5, left: 0, bottom: 40 }}
                    barCategoryGap="15%"
                  >
                    <defs>
                      <linearGradient id="atendRespGradient" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#0c343d" stopOpacity={1} />
                        <stop offset="100%" stopColor="#0c343d" stopOpacity={0.85} />
                      </linearGradient>
                      <linearGradient id="atendNaoGradient" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#5a8792" stopOpacity={1} />
                        <stop offset="100%" stopColor="#5a8792" stopOpacity={0.85} />
                      </linearGradient>
                      <linearGradient id="apresRespGradient" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#999999" stopOpacity={1} />
                        <stop offset="100%" stopColor="#999999" stopOpacity={0.85} />
                      </linearGradient>
                      <linearGradient id="apresNaoGradient" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#d4d4d4" stopOpacity={1} />
                        <stop offset="100%" stopColor="#d4d4d4" stopOpacity={0.85} />
                      </linearGradient>
                      <linearGradient id="agendamentoGradient" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#c9a227" stopOpacity={1} />
                        <stop offset="100%" stopColor="#c9a227" stopOpacity={0.85} />
                      </linearGradient>
                    </defs>
                    {/* Legenda customizada via content: agrupa as 5 series do
                        dataset em 3 categorias (Atendimentos, Agendamentos,
                        Visitas). O payload prop nao surtiu efeito com esta
                        versao do recharts, entao renderizo o HTML direto.
                        A ordem aqui e so da legenda — nao mexe nas barras. */}
                    <Legend
                      verticalAlign="bottom"
                      height={36}
                      content={() => (
                        <div className="flex gap-6 justify-center items-center pt-3 text-sm">
                          <span className="flex items-center gap-2">
                            <span
                              className="w-3 h-3 rounded-full inline-block"
                              style={{ backgroundColor: '#0c343d' }}
                            />
                            <span className="font-medium text-foreground">Atendimentos</span>
                          </span>
                          <span className="flex items-center gap-2">
                            <span
                              className="w-3 h-3 rounded-full inline-block"
                              style={{ backgroundColor: '#c9a227' }}
                            />
                            <span className="font-medium text-foreground">Agendamentos</span>
                          </span>
                          <span className="flex items-center gap-2">
                            <span
                              className="w-3 h-3 rounded-full inline-block"
                              style={{ backgroundColor: '#999999' }}
                            />
                            <span className="font-medium text-foreground">Visitas</span>
                          </span>
                        </div>
                      )}
                    />
                    <CartesianGrid
                      strokeDasharray="3 3"
                      stroke="hsl(var(--border))"
                      strokeOpacity={0.6}
                      horizontal={true}
                      vertical={false}
                    />
                    <XAxis
                      dataKey="date"
                      axisLine={false}
                      tickLine={false}
                      tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }}
                      tickMargin={8}
                      // interval={0} forca TODOS os dias a aparecerem; sem isso
                      // Recharts auto-oculta labels intermediarias e "Ontem"
                      // (dia anterior a Hoje) nao aparece. angle+textAnchor+height
                      // rotacionam labels pra caberem mesmo em range de 30+ dias.
                      interval={0}
                      angle={-35}
                      textAnchor="end"
                      height={55}
                    />
                    <YAxis
                      axisLine={false}
                      tickLine={false}
                      tick={{ fontSize: 12, fill: 'hsl(var(--muted-foreground))' }}
                      tickMargin={2}
                      width={30}
                      domain={[0, 50]}
                      allowDataOverflow
                    />
                    <Tooltip
                      cursor={{ fill: 'rgba(59, 130, 246, 0.1)' }}
                      content={({ active, payload, label }) => {
                        if (active && payload && payload.length) {
                          const total = payload.reduce((sum, entry) => sum + (Number(entry.value) || 0), 0)
                          const answeredEntry = payload.find(entry => entry.dataKey === t('answered'))
                          const responseRate = total > 0 ? ((Number(answeredEntry?.value) || 0) / total * 100).toFixed(1) : '0.0'

                          return (
                            <div className="bg-card border border-border rounded-lg shadow-xl p-4 min-w-[200px]">
                              <div className="flex items-center gap-2 mb-3 pb-2 border-b border-border">
                                <div className="w-2 h-2 bg-blue-600 rounded-full"></div>
                                <p className="font-semibold text-foreground">{label}</p>
                              </div>

                              {payload.map((entry, index) => (
                                <div key={index} className="flex items-center justify-between gap-4 mb-2">
                                  <div className="flex items-center gap-2">
                                    <div
                                      className="w-3 h-3 rounded-full shadow-sm"
                                      style={{ backgroundColor: entry.color }}
                                    ></div>
                                    <span className="text-muted-foreground text-sm">{entry.dataKey}</span>
                                  </div>
                                  <div className="flex items-center gap-2">
                                    <span className="font-bold text-foreground">{entry.value}</span>
                                    <span className="text-xs text-muted-foreground">
                                      ({total > 0 ? ((Number(entry.value) || 0) / total * 100).toFixed(1) : '0.0'}%)
                                    </span>
                                  </div>
                                </div>
                              ))}

                              <div className="mt-3 pt-2 border-t border-border">
                                <div className="flex items-center justify-between text-sm">
                                  <span className="text-muted-foreground font-medium">{t('totalAppointments')}:</span>
                                  <span className="font-bold text-blue-600">{total}</span>
                                </div>
                                <div className="flex items-center justify-between text-sm mt-1">
                                  <span className="text-muted-foreground font-medium">{t('responseRate')}:</span>
                                  <span className={`font-bold ${parseFloat(responseRate) >= 50 ? 'text-emerald-600' : 'text-amber-600'}`}>
                                    {responseRate}%
                                  </span>
                                </div>
                              </div>
                            </div>
                          )
                        }
                        return null
                      }}
                    />
                    <Bar
                      dataKey="Atendimentos realizados"
                      fill="url(#atendRespGradient)"
                      radius={[4, 4, 0, 0]}
                      stroke="#0c343d"
                      strokeWidth={1}
                      maxBarSize={16}
                    >
                      <LabelList
                        dataKey="Atendimentos realizados"
                        position="top"
                        style={{ fontSize: 10, fill: '#0c343d', fontWeight: 600 }}
                        formatter={(v: any) => (v && v > 0 ? v : '')}
                      />
                    </Bar>
                    <Bar
                      dataKey="Atendimentos não realizados"
                      fill="url(#atendNaoGradient)"
                      radius={[4, 4, 0, 0]}
                      stroke="#5a8792"
                      strokeWidth={1}
                      maxBarSize={16}
                    >
                      <LabelList
                        dataKey="Atendimentos não realizados"
                        position="top"
                        style={{ fontSize: 10, fill: '#0c343d', fontWeight: 600 }}
                        formatter={(v: any) => (v && v > 0 ? v : '')}
                      />
                    </Bar>
                    <Bar
                      dataKey="Visitas realizadas"
                      fill="url(#apresRespGradient)"
                      radius={[4, 4, 0, 0]}
                      stroke="#999999"
                      strokeWidth={1}
                      maxBarSize={16}
                    >
                      <LabelList
                        dataKey="Visitas realizadas"
                        position="top"
                        style={{ fontSize: 10, fill: '#525252', fontWeight: 600 }}
                        formatter={(v: any) => (v && v > 0 ? v : '')}
                      />
                    </Bar>
                    <Bar
                      dataKey="Visitas não realizadas"
                      fill="url(#apresNaoGradient)"
                      radius={[4, 4, 0, 0]}
                      stroke="#d4d4d4"
                      strokeWidth={1}
                      maxBarSize={16}
                    >
                      <LabelList
                        dataKey="Visitas não realizadas"
                        position="top"
                        style={{ fontSize: 10, fill: '#525252', fontWeight: 600 }}
                        formatter={(v: any) => (v && v > 0 ? v : '')}
                      />
                    </Bar>
                    <Bar
                      dataKey="Agendamentos"
                      fill="url(#agendamentoGradient)"
                      radius={[4, 4, 0, 0]}
                      stroke="#c9a227"
                      strokeWidth={1}
                      maxBarSize={16}
                    >
                      <LabelList
                        dataKey="Agendamentos"
                        position="top"
                        style={{ fontSize: 10, fill: '#8a6d14', fontWeight: 600 }}
                        formatter={(v: any) => (v && v > 0 ? v : '')}
                      />
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </ChartContainer>
            </CardContent>
          </Card>

            {/* Coluna direita 1/4: indicadores do período filtrado */}
            <div className="lg:col-span-1 flex flex-col gap-4">
              <StatCard
                icon={<TrendingUp className="w-5 h-5 text-emerald-600" />}
                iconBg="bg-emerald-100"
                label="Meta"
                value={metaMensal > 0 ? String(metaMensal) : '—'}
                valueClassName="text-foreground"
                title={
                  metaMensal > 0
                    ? 'Meta mensal de atendimentos. Cadastrada por corretor na tela de Usuários.'
                    : 'Nenhuma meta cadastrada. Defina em Configurações → Usuários, no campo "Meta mensal" de cada corretor.'
                }
              />
              <StatCard
                icon={<TrendingUp className="w-5 h-5 text-emerald-600" />}
                iconBg="bg-emerald-100"
                label={t('totalAnswered')}
                value={String(totalRealizados)}
                valueClassName="text-emerald-600"
              />
              <StatCard
                icon={<TrendingUp className="w-5 h-5 text-red-600" />}
                iconBg="bg-red-100"
                label={t('totalNotAnswered')}
                value={String(totalNaoRealizados)}
                valueClassName="text-red-600"
              />
              <StatCard
                icon={<BarChart3 className="w-5 h-5 text-blue-600" />}
                iconBg="bg-blue-100"
                label={t('responseRate')}
                value={taxaConversao}
                valueClassName="text-blue-600"
              />
            </div>

            </div>

            {/* Card dedicado removido — Visitas agora sao 2 series dentro do
                grafico principal "Atendimento e Visitas" acima. */}
          </section>
        </div>
      </div>
    </div>
  )
}

// ===========================================================================
// LastProposalsCard — mostra as 15 últimas propostas ao lado do funil
// ===========================================================================

function formatCurrencyBRL(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === "") return "—"
  const n = typeof v === "string" ? parseFloat(v) : v
  if (isNaN(n)) return "—"
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
    maximumFractionDigits: 0,
  }).format(n)
}

function formatShortDate(d: string | null | undefined): string {
  if (!d) return "—"
  try {
    const date = new Date(d)
    if (isNaN(date.getTime())) return "—"
    return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit" }).format(date)
  } catch {
    return "—"
  }
}

function proposalStatusBadge(status: string): { label: string; className: string } {
  switch (status) {
    case "accepted":
      return { label: "Aceita", className: "bg-emerald-100 text-emerald-800 border-emerald-200" }
    case "rejected":
      return { label: "Rejeitada", className: "bg-red-100 text-red-800 border-red-200" }
    case "counter_proposal":
      return { label: "Contra", className: "bg-amber-100 text-amber-800 border-amber-200" }
    case "expired":
      return { label: "Expirada", className: "bg-slate-100 text-slate-800 border-slate-200" }
    default:
      return { label: "Pendente", className: "bg-blue-100 text-blue-800 border-blue-200" }
  }
}

function LastProposalsCard({ proposals }: { proposals: ProposalWithDetails[] }) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold flex items-center gap-2">
          <div className="w-1.5 h-6 bg-primary rounded-full" />
          Propostas
          <span className="text-xs text-muted-foreground font-normal ml-1">
            ({proposals.length})
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        {proposals.length === 0 ? (
          <p className="text-xs text-muted-foreground text-center py-6 px-4">
            Nenhuma proposta ainda.
          </p>
        ) : (
          <div className="divide-y divide-border max-h-[500px] overflow-y-auto">
            {proposals.map((p) => {
              const badge = proposalStatusBadge(p.status)
              return (
                <div key={p.id} className="px-3 py-2 hover:bg-accent/50 transition-colors text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium truncate flex-1">
                      {p.deal_client || `Deal #${p.deal_id}`}
                    </span>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded border ${badge.className}`}>
                      {badge.label}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-muted-foreground mt-0.5">
                    <span className="truncate">{p.deal_property_name || "—"}</span>
                    <span className="font-medium text-foreground shrink-0 ml-2">
                      {formatCurrencyBRL(p.proposal_value)}
                    </span>
                  </div>
                  <div className="text-[10px] text-muted-foreground mt-0.5">
                    {formatShortDate(p.proposal_date)}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

// ===========================================================================
// LastPresentationsCard — 15 deals mais recentes com status visit_done_*
// ===========================================================================

function presentationTempBadge(status: string): { label: string; className: string } {
  if (status.endsWith("_warm")) return { label: "Quente", className: "bg-red-100 text-red-800 border-red-200" }
  if (status.endsWith("_mild")) return { label: "Morno", className: "bg-amber-100 text-amber-800 border-amber-200" }
  if (status.endsWith("_cold")) return { label: "Fria", className: "bg-blue-100 text-blue-800 border-blue-200" }
  return { label: "—", className: "bg-slate-100 text-slate-800" }
}

function LastPresentationsCard({ presentations }: { presentations: Deal[] }) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold flex items-center gap-2">
          <div className="w-1.5 h-6 bg-primary rounded-full" />
          Últimas Visitas
          <span className="text-xs text-muted-foreground font-normal ml-1">
            ({presentations.length})
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        {presentations.length === 0 ? (
          <p className="text-xs text-muted-foreground text-center py-6 px-4">
            Nenhuma visita ainda.
          </p>
        ) : (
          <div className="divide-y divide-border max-h-[500px] overflow-y-auto">
            {presentations.map((d) => {
              const badge = presentationTempBadge(d.status)
              return (
                <div key={d.id} className="px-3 py-2 hover:bg-accent/50 transition-colors text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium truncate flex-1">{d.client}</span>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded border ${badge.className}`}>
                      {badge.label}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-muted-foreground mt-0.5">
                    <span className="truncate">{d.property_name || "—"}</span>
                    <span className="font-medium text-foreground shrink-0 ml-2">
                      {formatCurrencyBRL(d.gsv)}
                    </span>
                  </div>
                  <div className="text-[10px] text-muted-foreground mt-0.5">
                    {formatShortDate(d.origin_date)}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
