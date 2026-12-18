import { useState, useEffect, useMemo } from "react"
import { Link } from "react-router-dom"
import { useTranslation } from "react-i18next"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { ArrowLeft, BarChart3, TrendingUp, Target, ArrowRightLeft, Phone } from "lucide-react"
import { ChartContainer } from "@/components/ui/chart-simple"
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, ResponsiveContainer, Tooltip, LabelList, Legend } from "recharts"
import { useAuth } from "@/hooks/use-auth"
import { api, AppointmentAnalytics, AppointmentAnalyticsByType, DealFunnelStage, ProposalWithDetails, Deal, MonthlyGoals, TransferStats, CallsByDay } from "@/lib/api-client"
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
      // `iso` sobrevive ao lado do rótulo formatado porque o cálculo de meta
      // precisa saber o dia da semana, e "qui., 19" não diz o ano nem o mês.
      iso: date,
      date: formatDateForChart(date, t),
      'Atendimentos realizados': v.atendResp,
      'Atendimentos não realizados': v.atendNao,
      'Visitas realizadas': v.apresResp,
      'Visitas não realizadas': v.apresNao,
      'Agendamentos': v.agendados,
    }))
}

// ---------------------------------------------------------------------------
// Meta do dia a partir da meta MENSAL
// ---------------------------------------------------------------------------

/** true se a data ISO (YYYY-MM-DD) cai em sábado ou domingo. */
function ehFimDeSemana(iso: string): boolean {
  const [ano, mes, dia] = iso.split('-').map(Number)
  const dow = new Date(ano, mes - 1, dia).getDay()
  return dow === 0 || dow === 6
}

/** Quantidade de dias úteis (seg–sex) do mês a que a data ISO pertence. */
function diasUteisNoMes(iso: string): number {
  const [ano, mes] = iso.split('-').map(Number)
  const ultimoDia = new Date(ano, mes, 0).getDate()
  let uteis = 0
  for (let d = 1; d <= ultimoDia; d++) {
    const dow = new Date(ano, mes - 1, d).getDay()
    if (dow !== 0 && dow !== 6) uteis++
  }
  return uteis
}

/**
 * Converte a meta MENSAL na meta daquele DIA.
 *
 * Regra definida pelo usuário em 2026-12-18: divide pelos dias úteis do mês
 * (seg–sex) e fim de semana não tem meta. Sem isso, todo sábado e domingo
 * apareceria com percentual baixo em vermelho — e nos dados reais do BRM
 * esses dias são quase sempre zero, ou seja, cobrança de algo que ninguém
 * espera que aconteça.
 *
 * Divide pelos dias úteis do MÊS DAQUELE DIA, não do mês atual: um filtro de
 * 90 dias atravessa meses com 20, 21 e 23 dias úteis, e a meta diária muda.
 *
 * Devolve 0 quando não há meta cadastrada — o gráfico trata 0 como
 * "sem barra cinza e sem percentual", que é diferente de "meta zero".
 */
function metaDoDia(metaMensal: number, iso: string): number {
  if (!metaMensal || ehFimDeSemana(iso)) return 0
  const uteis = diasUteisNoMes(iso)
  return uteis > 0 ? metaMensal / uteis : 0
}

/**
 * Barra "meta x realizado": retângulo cinza largo = meta do dia, retângulo
 * colorido estreito por cima = realizado, atingimento em cima de tudo.
 *
 * O `dataKey` da Bar é o TOPO (o maior entre meta e realizado), não o
 * realizado. Isso resolve duas coisas de uma vez: o eixo Y passa a enxergar
 * a meta ao calcular a escala, e a própria barra entrega a conversão
 * valor→pixel (height/topo) de que o desenho precisa — sem depender de
 * detalhes internos do recharts.
 */
function BarraMetaRealizado(props: any) {
  const { x, y, width, height, payload, metaKey, realKey, pctKey, cor } = props
  const meta = payload?.[metaKey] ?? 0
  const real = payload?.[realKey] ?? 0
  const topo = Math.max(meta, real)
  if (!topo || !height || height <= 0) return null

  const base = y + height
  const px = height / topo
  const hMeta = meta * px
  const hReal = real * px

  // A cinza ocupa a largura toda da faixa; a colorida fica mais estreita por
  // cima. Alargar a cinza é só aumentar o maxBarSize das Bars — esta razão
  // controla o quanto a colorida fica fina dentro dela.
  // Série sem meta (Ligações) não tem a barra cinza atrás, então a colorida
  // fina ficaria solta no gráfico — nesse caso ela ocupa a faixa inteira.
  const larguraReal = hMeta > 0 ? Math.max(3, width * 0.4) : width
  const xReal = x + (width - larguraReal) / 2
  const topoDesenho = base - Math.max(hMeta, hReal)
  const pct = payload?.[pctKey]

  return (
    <g>
      {hMeta > 0 && (
        <rect x={x} y={base - hMeta} width={width} height={hMeta} fill="#d9d9d9" rx={2} />
      )}
      {hReal > 0 && (
        <rect x={xReal} y={base - hReal} width={larguraReal} height={hReal} fill={cor} rx={2} />
      )}
      {pct != null && (
        <text
          x={x + width / 2}
          y={topoDesenho - 4}
          textAnchor="middle"
          style={{ fontSize: 9, fontWeight: 700 }}
          fill={pct >= 100 ? '#059669' : '#dc2626'}
        >
          {Math.round(pct)}%
        </text>
      )}
    </g>
  )
}

/** Cartão de indicador da coluna à direita do gráfico de Atendimento. */
function StatCard({
  icon,
  iconBg,
  label,
  value,
  valueClassName,
  labelClassName = 'text-muted-foreground',
  title,
}: {
  icon: React.ReactNode
  iconBg: string
  label: string
  value: string
  valueClassName: string
  labelClassName?: string
  title?: string
}) {
  return (
    <Card className="flex-1" title={title}>
      <CardContent className="p-4 h-full flex items-center">
        <div className="flex items-center gap-3">
          <div className={`p-2.5 rounded-lg shrink-0 ${iconBg}`}>{icon}</div>
          <div className="min-w-0">
            <p className={`text-sm font-medium truncate ${labelClassName}`}>{label}</p>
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

export default function AnalyticsLegacyPage() {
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
  // Metas MENSAIS: do corretor selecionado, ou a soma da equipe ativa em "Todos".
  const [metas, setMetas] = useState<MonthlyGoals>({ appointments: 0, schedules: 0, visits: 0 })
  // Repasses: clientes que mudaram de mão no período (operação do SDR).
  const [repasses, setRepasses] = useState<TransferStats>({ total: 0, sent: null, received: null })
  // Ligações de WhatsApp por dia, indexadas por ISO pra casar com o gráfico.
  const [ligacoes, setLigacoes] = useState<CallsByDay[]>([])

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

  /**
   * Dados do gráfico: valores realizados + meta de cada dia + atingimento.
   * `topo*` existe só pra servir de dataKey das Bars (ver BarraMetaRealizado).
   */
  const dadosGrafico = useMemo(() => {
    const base = formatCombinedAnalytics(appointmentAnalyticsByType, t, {
      from: appointmentsFromIso,
      to: appointmentsToIso,
    })
    // Ligações chegam numa lista só dos dias que tiveram alguma; o gráfico
    // tem todos os dias do período. O índice casa um no outro pelo ISO e
    // deixa 0 nos dias sem ligação.
    const porDia = new Map(ligacoes.map((l) => [l.date, l]))
    return base.map((row) => {
      const lig = porDia.get(row.iso)
      const metaAtend = metaDoDia(metas.appointments, row.iso)
      const metaAgend = metaDoDia(metas.schedules, row.iso)
      const metaVisit = metaDoDia(metas.visits, row.iso)
      const rAtend = row['Atendimentos realizados']
      const rAgend = row['Agendamentos']
      const rVisit = row['Visitas realizadas']
      return {
        ...row,
        metaAtend, metaAgend, metaVisit,
        rAtend, rAgend, rVisit,
        // null (e não 0) quando não há meta: o desenho usa isso pra omitir o
        // percentual em vez de estampar "0%" num dia sem cobrança.
        pctAtend: metaAtend > 0 ? (rAtend / metaAtend) * 100 : null,
        pctAgend: metaAgend > 0 ? (rAgend / metaAgend) * 100 : null,
        pctVisit: metaVisit > 0 ? (rVisit / metaVisit) * 100 : null,
        topoAtend: Math.max(metaAtend, rAtend),
        topoAgend: Math.max(metaAgend, rAgend),
        topoVisit: Math.max(metaVisit, rVisit),
        // Ligações não têm meta: metaLigacoes fica 0 e pctLigacoes null, o que
        // faz o shape desenhar só a barra colorida, sem fundo nem percentual.
        rLigacoes: lig?.feitas ?? 0,
        ligRecebidas: lig?.recebidas ?? 0,
        ligAtendidas: lig?.atendidas ?? 0,
        metaLigacoes: 0,
        pctLigacoes: null,
      }
    })
  }, [appointmentAnalyticsByType, t, appointmentsFromIso, appointmentsToIso, metas, ligacoes])

  /**
   * Indicadores ao lado do gráfico. Média e atingimento consideram só DIAS
   * ÚTEIS — os mesmos dias que têm meta. Incluir fim de semana puxaria a
   * média pra baixo por dias em que ninguém espera atendimento.
   */
  const resumo = useMemo(() => {
    const uteis = dadosGrafico.filter((r) => !ehFimDeSemana(r.iso))
    const somaRealizado = uteis.reduce((s, r) => s + r.rAtend, 0)
    const somaMeta = uteis.reduce((s, r) => s + r.metaAtend, 0)
    // Ligações somam o período INTEIRO, não só dias úteis: ligação feita no
    // sábado é trabalho feito, e não há meta diária pra comparar.
    const ligacoesFeitas = dadosGrafico.reduce((s, r) => s + (r.rLigacoes ?? 0), 0)
    const ligacoesAtendidas = dadosGrafico.reduce((s, r) => s + (r.ligAtendidas ?? 0), 0)
    return {
      diasUteis: uteis.length,
      mediaRealizados: uteis.length > 0 ? somaRealizado / uteis.length : 0,
      atingimento: somaMeta > 0 ? (somaRealizado / somaMeta) * 100 : null,
      ligacoesFeitas,
      ligacoesAtendidas,
    }
  }, [dadosGrafico])

  useEffect(() => {
    const fetchData = async () => {
      try {
        setRefetching(true)
        const [analytics, analyticsByType, funnel, proposals, deals, transfers, calls] = await Promise.all([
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
          // Repasses do período. Usa a mesma janela do gráfico de atendimentos,
          // porque o card fica na coluna ao lado dele.
          api.deals.getTransferStats({
            from: appointmentsFromIso,
            to: appointmentsToIso,
            timezone,
            userId: userIdFilter,
          }),
          // Ligações do WhatsApp, na mesma janela do gráfico de atendimento.
          appointmentsFromIso && appointmentsToIso
            ? api.chat.getCallsByDay({
                from: appointmentsFromIso,
                to: appointmentsToIso,
                timezone,
                userId: userIdFilter,
              })
            : Promise.resolve({ data: [] as CallsByDay[] }),
        ])

        setAppointmentAnalytics(analytics.data)
        setAppointmentAnalyticsByType(analyticsByType.data)
        setFunnelData(funnel.data)
        setLastProposals((proposals.data ?? []).slice(0, 15))
        setLastPresentations(
          (deals.data ?? []).filter((d) => d.status === 'visit_done').slice(0, 15)
        )
        setRepasses(transfers)
        setLigacoes(calls.data ?? [])
      } catch (error) {
        console.error('Error fetching analytics data:', error)
        setAppointmentAnalytics([])
        setAppointmentAnalyticsByType({})
        setFunnelData([])
        setLastProposals([])
        setLastPresentations([])
        setRepasses({ total: 0, sent: null, received: null })
        setLigacoes([])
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
        if (ativo) {
          setMetas({
            appointments: res.appointments ?? 0,
            schedules: res.schedules ?? 0,
            visits: res.visits ?? 0,
          })
        }
      })
      .catch(() => {
        // Falha aqui não pode derrubar os gráficos — os cards mostram "—".
        if (ativo) setMetas({ appointments: 0, schedules: 0, visits: 0 })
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
                    data={dadosGrafico}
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
                        <div className="flex gap-6 justify-center items-center pt-3 text-sm flex-wrap">
                          <span className="flex items-center gap-2">
                            <span
                              className="w-3 h-3 rounded-full inline-block"
                              style={{ backgroundColor: '#d9d9d9' }}
                            />
                            <span className="font-medium text-foreground">Meta</span>
                          </span>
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
                          <span className="flex items-center gap-2">
                            <span
                              className="w-3 h-3 rounded-full inline-block"
                              style={{ backgroundColor: '#7c3aed' }}
                            />
                            <span className="font-medium text-foreground">Ligações</span>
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
                      // Escala automática: o teto fixo de 50 que existia aqui
                      // cortava a barra em dia movimentado, e agora a meta
                      // também precisa caber.
                      domain={[0, 'auto']}
                    />
                    <Tooltip
                      cursor={{ fill: 'rgba(12, 52, 61, 0.06)' }}
                      content={({ active, payload, label }) => {
                        if (!active || !payload || !payload.length) return null
                        const row: any = payload[0]?.payload
                        if (!row) return null

                        const linhas = [
                          { nome: 'Atendimentos', cor: '#0c343d', real: row.rAtend, meta: row.metaAtend, pct: row.pctAtend },
                          { nome: 'Agendamentos', cor: '#c9a227', real: row.rAgend, meta: row.metaAgend, pct: row.pctAgend },
                          { nome: 'Visitas',      cor: '#999999', real: row.rVisit, meta: row.metaVisit, pct: row.pctVisit },
                        ]

                        return (
                          <div className="bg-card border border-border rounded-lg shadow-xl p-4 min-w-[230px]">
                            <div className="flex items-center gap-2 mb-3 pb-2 border-b border-border">
                              <div className="w-2 h-2 rounded-full" style={{ backgroundColor: '#0c343d' }} />
                              <p className="font-semibold text-foreground">{label}</p>
                            </div>

                            {linhas.map((l) => (
                              <div key={l.nome} className="flex items-center justify-between gap-4 mb-2">
                                <div className="flex items-center gap-2">
                                  <div className="w-3 h-3 rounded-full shadow-sm" style={{ backgroundColor: l.cor }} />
                                  <span className="text-muted-foreground text-sm">{l.nome}</span>
                                </div>
                                <div className="flex items-center gap-2">
                                  <span className="font-bold text-foreground">{l.real}</span>
                                  <span className="text-xs text-muted-foreground">
                                    {l.meta > 0 ? `/ ${l.meta.toFixed(1)}` : '/ sem meta'}
                                  </span>
                                  {l.pct != null && (
                                    <span
                                      className="text-xs font-semibold"
                                      style={{ color: l.pct >= 100 ? '#059669' : '#dc2626' }}
                                    >
                                      {Math.round(l.pct)}%
                                    </span>
                                  )}
                                </div>
                              </div>
                            ))}

                            {/* Ligações não têm meta, então fogem do formato
                                "realizado / meta" das linhas acima. Recebidas
                                e atendidas entram aqui porque não cabem no
                                gráfico sem poluir, mas respondem a pergunta
                                que sempre vem depois: "e deu em conversa?". */}
                            <div className="flex items-center justify-between gap-4 mb-2 pt-2 border-t border-border">
                              <div className="flex items-center gap-2">
                                <div className="w-3 h-3 rounded-full shadow-sm" style={{ backgroundColor: '#7c3aed' }} />
                                <span className="text-muted-foreground text-sm">Ligações feitas</span>
                              </div>
                              <span className="font-bold text-foreground">{row.rLigacoes ?? 0}</span>
                            </div>
                            {(row.ligRecebidas > 0 || row.ligAtendidas > 0) && (
                              <p className="text-xs text-muted-foreground mb-2">
                                {row.ligRecebidas ?? 0} recebida(s) · {row.ligAtendidas ?? 0} atendida(s)
                              </p>
                            )}

                            {ehFimDeSemana(row.iso) && (
                              <p className="mt-2 pt-2 border-t border-border text-xs text-muted-foreground">
                                Fim de semana — sem meta.
                              </p>
                            )}
                          </div>
                        )
                      }}
                    />
                    {/* Uma Bar por métrica. O dataKey é o TOPO (maior entre
                        meta e realizado) pra o eixo Y considerar a meta; o
                        desenho real sai do shape. */}
                    <Bar
                      dataKey="topoAtend"
                      maxBarSize={26}
                      isAnimationActive={false}
                      shape={
                        <BarraMetaRealizado
                          metaKey="metaAtend"
                          realKey="rAtend"
                          pctKey="pctAtend"
                          cor="#0c343d"
                        />
                      }
                    />
                    <Bar
                      dataKey="topoAgend"
                      maxBarSize={26}
                      isAnimationActive={false}
                      shape={
                        <BarraMetaRealizado
                          metaKey="metaAgend"
                          realKey="rAgend"
                          pctKey="pctAgend"
                          cor="#c9a227"
                        />
                      }
                    />
                    <Bar
                      dataKey="topoVisit"
                      maxBarSize={26}
                      isAnimationActive={false}
                      shape={
                        <BarraMetaRealizado
                          metaKey="metaVisit"
                          realKey="rVisit"
                          pctKey="pctVisit"
                          cor="#999999"
                        />
                      }
                    />
                    {/* Ligações do WhatsApp. Não há meta cadastrada pra elas,
                        então a barra sai sem o fundo cinza e sem percentual —
                        é contagem pura. */}
                    <Bar
                      dataKey="rLigacoes"
                      maxBarSize={26}
                      isAnimationActive={false}
                      shape={
                        <BarraMetaRealizado
                          metaKey="metaLigacoes"
                          realKey="rLigacoes"
                          pctKey="pctLigacoes"
                          cor="#7c3aed"
                        />
                      }
                    />
                  </BarChart>
                </ResponsiveContainer>
              </ChartContainer>
            </CardContent>
          </Card>

            {/* Coluna direita 1/4: indicadores do período filtrado */}
            <div className="lg:col-span-1 flex flex-col gap-4">
              {/* Meta em cinza claro de propósito: ela é a referência, não um
                  resultado. Verde/vermelho ficam reservados pros cards que
                  dizem se foi bem ou mal. Ícone de alvo em vez da seta, que
                  era igual à do card de Realizados. */}
              <StatCard
                icon={<Target className="w-5 h-5 text-slate-500" />}
                iconBg="bg-slate-100"
                label="Meta"
                labelClassName="text-slate-400"
                value={metas.appointments > 0 ? String(metas.appointments) : '—'}
                valueClassName="text-foreground"
                title={
                  metas.appointments > 0
                    ? 'Meta MENSAL de atendimentos. Cadastrada por corretor em Configurações → Usuários.'
                    : 'Nenhuma meta cadastrada. Defina em Configurações → Usuários, no bloco "Metas mensais" de cada corretor.'
                }
              />
              <StatCard
                icon={<TrendingUp className="w-5 h-5 text-emerald-600" />}
                iconBg="bg-emerald-100"
                label={t('totalAnswered')}
                value={resumo.mediaRealizados.toFixed(1)}
                valueClassName="text-emerald-600"
                title={`Média de atendimentos por dia útil no período (${resumo.diasUteis} dia(s) útil(eis)).`}
              />
              <StatCard
                icon={<BarChart3 className="w-5 h-5 text-blue-600" />}
                iconBg="bg-blue-100"
                label="Atingimento"
                value={resumo.atingimento != null ? `${resumo.atingimento.toFixed(1)}%` : '—'}
                valueClassName={
                  resumo.atingimento == null
                    ? 'text-muted-foreground'
                    : resumo.atingimento >= 100
                      ? 'text-emerald-600'
                      : 'text-red-600'
                }
                title={
                  resumo.atingimento != null
                    ? 'Atendimentos realizados dividido pela meta acumulada dos dias úteis do período.'
                    : 'Sem meta de atendimentos cadastrada, não há como calcular atingimento.'
                }
              />
              <StatCard
                icon={<Phone className="w-5 h-5 text-violet-700" />}
                iconBg="bg-violet-100"
                label="Ligações"
                value={String(resumo.ligacoesFeitas)}
                valueClassName="text-violet-700"
                title={`Ligações de WhatsApp feitas no período. ${resumo.ligacoesAtendidas} foram atendidas (mais de 2 segundos).`}
              />
              {/* Repasses: clientes que mudaram de mão. Com um corretor
                  filtrado, mostra repassou/recebeu — o mesmo repasse conta de
                  formas diferentes conforme de quem se olha. */}
              <StatCard
                icon={<ArrowRightLeft className="w-5 h-5 text-violet-600" />}
                iconBg="bg-violet-100"
                label="Repasses"
                value={
                  repasses.sent != null && repasses.received != null
                    ? `${repasses.sent} / ${repasses.received}`
                    : String(repasses.total)
                }
                valueClassName="text-violet-600"
                labelClassName={
                  repasses.sent != null ? 'text-muted-foreground' : undefined
                }
                title={
                  repasses.sent != null && repasses.received != null
                    ? `No período: repassou ${repasses.sent} cliente(s) e recebeu ${repasses.received}.`
                    : 'Clientes transferidos entre a equipe no período (fluxo do SDR para o corretor).'
                }
              />
              {repasses.sent != null && (
                <p className="text-[11px] text-muted-foreground -mt-2 px-1">
                  repassou / recebeu
                </p>
              )}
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
