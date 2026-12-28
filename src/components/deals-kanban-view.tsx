import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Card } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu"
import { Pencil, ChevronDown, User, Package, Inbox, Clock, ArrowRightLeft, Trash2 } from "lucide-react"
import { api, type Deal, type DealLabel, type LeadWithDetails } from "@/lib/api-client"
import { useAccount } from "@/hooks/use-account"
import { DeleteDealDialog } from "@/components/delete-deal-dialog"

/**
 * DealsKanbanView — visualização em colunas dos Negócios agrupados por fase.
 *
 * 10 status -> 8 colunas: Sem atendimento | Atendimento | Agendamento |
 * Visita | Proposta | Contrato | Vendido | Descartado.
 *
 * Drag-and-drop: HTML5 nativo. Funciona no desktop; no mobile o usuário abre
 * o menu ⋯ do card e muda status por dropdown (fallback acessível).
 */

// -----------------------------------------------------------------------------
// Modelo das fases (colunas)
// -----------------------------------------------------------------------------

interface PhaseColumn {
  key: string
  label: string
  status: Deal["status"] | null           // status unico que cai nesta coluna (null = coluna 'no_service' ou descartado)
  headerColor: string                     // classes tailwind pro topo da coluna
  // Se dropou aqui e é descartado, precisa perguntar o motivo
  requiresReason?: boolean
  // Statuses adicionais que caem nesta coluna (usado pra Descartado agrupar os 4 motivos)
  additionalStatuses?: Deal["status"][]
}

const PHASES: PhaseColumn[] = [
  {
    // Leads ainda nao atendidos — a coluna nao aceita drop, so exibe
    // leads com status 'novo' (nao aceitos ainda).
    key: "no_service",
    label: "Sem atendimento",
    status: null,
    headerColor: "bg-slate-100 text-slate-900 border-slate-300",
  },
  {
    key: "service",
    label: "Atendimento",
    status: "service",
    headerColor: "bg-blue-100 text-blue-900 border-blue-300",
  },
  {
    key: "visit_foreseen",
    label: "Agendamento",
    status: "visit_foreseen",
    headerColor: "bg-amber-100 text-amber-900 border-amber-300",
  },
  {
    key: "visit_done",
    label: "Visita",
    status: "visit_done",
    headerColor: "bg-orange-100 text-orange-900 border-orange-300",
  },
  {
    key: "proposal",
    label: "Proposta",
    status: "proposal",
    headerColor: "bg-purple-100 text-purple-900 border-purple-300",
  },
  {
    key: "contract",
    label: "Contrato",
    status: "contract",
    headerColor: "bg-cyan-100 text-cyan-900 border-cyan-300",
  },
  {
    key: "sold",
    label: "Vendido",
    status: "sold",
    headerColor: "bg-emerald-100 text-emerald-900 border-emerald-300",
  },
  {
    key: "discarded",
    label: "Descartado",
    status: null,
    additionalStatuses: [
      "discarded_no_profile",
      "discarded_no_interest",
      "discarded_competitor",
      "discarded_error",
    ],
    requiresReason: true,
    headerColor: "bg-slate-100 text-slate-900 border-slate-300",
  },
]

// Mapa reverso: status → fase key. Inclui o status principal + additionalStatuses.
const STATUS_TO_PHASE: Record<string, string> = PHASES.reduce((acc, phase) => {
  if (phase.status) acc[phase.status] = phase.key
  for (const s of phase.additionalStatuses || []) acc[s] = phase.key
  return acc
}, {} as Record<string, string>)

/**
 * Status a aplicar ao dropar numa coluna. Descartado retorna null (abre menu
 * de motivo); No-service nao aceita drop; demais tem status fixo.
 */
function resolveStatusOnDrop(targetPhase: PhaseColumn): Deal["status"] | null {
  if (targetPhase.requiresReason) return null
  return targetPhase.status
}

const DISCARD_REASONS: { value: Deal["status"]; label: string }[] = [
  { value: "discarded_no_profile",  label: "Sem perfil" },
  { value: "discarded_no_interest", label: "Sem interesse" },
  { value: "discarded_competitor",  label: "Foi pra concorrência" },
  { value: "discarded_error",       label: "Erro no cadastro" },
]

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

function formatCurrency(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—"
  const n = typeof value === "string" ? parseFloat(value) : value
  if (isNaN(n)) return "—"
  // Sempre 2 casas decimais (R$ 750.000,00)
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n)
}

// -----------------------------------------------------------------------------
// Component
// -----------------------------------------------------------------------------

interface DealsKanbanViewProps {
  deals: Deal[]
  leads?: LeadWithDetails[]
  onEdit: (deal: Deal) => void
  onStatusChange: (dealId: number, newStatus: Deal["status"]) => Promise<void>
  /** Abre o diálogo de transferência (fluxo SDR → corretor). */
  onTransfer?: (deal: Deal) => void
  /**
   * Avisa que um Negócio foi excluído, pra a página recarregar a lista.
   * A confirmação em si é do Kanban (DeleteDealDialog) — a página só
   * precisa saber que a lista mudou.
   */
  onDeleted?: (dealId: number) => void
}

export function DealsKanbanView({ deals, leads = [], onEdit, onStatusChange, onTransfer, onDeleted }: DealsKanbanViewProps) {
  const { t } = useTranslation()
  const { account, updateConfig } = useAccount()

  // Negocio que o usuario pediu pra excluir — abre o DeleteDealDialog.
  const [dealParaExcluir, setDealParaExcluir] = useState<Deal | null>(null)

  // Lookup de onde cada deal foi "colocado" via drag numa coluna extra.
  // Estrutura: { [deal_id]: extra_column_id }. Deal sem placement cai na
  // coluna derivada do status (comportamento padrao).
  const dealPlacements = useMemo<Record<number, string>>(() => {
    const raw = (account?.custom_config as any)?.pipeline_deal_placements
    return typeof raw === "object" && raw !== null ? raw : {}
  }, [account?.custom_config])

  /**
   * Aplica override do custom_config.pipeline_columns sobre PHASES +
   * concatena colunas extras do pipeline_extra_columns no final.
   * Extras tem key='extra:<id>' pra nao colidir com phase.key de status.
   */
  const phasesToRender = useMemo(() => {
    const overrides = account?.custom_config?.pipeline_columns as Record<string, { label?: string; color?: string; hidden?: boolean; deleted?: boolean; position?: number }> | undefined
    const base = overrides
      ? PHASES
          // 'deleted' remove permanentemente a coluna padrao do funil. Nao
          // volta pela UI (nao ha mais botao de restaurar). 'hidden' continua
          // sendo o toggle de visibilidade via olho.
          .filter((p) => !(overrides[p.key]?.deleted))
          .map((p, idx) => {
            const ov = overrides[p.key] || {}
            return {
              ...p,
              label: ov.label ?? p.label,
              overrideColorHex: ov.color as string | undefined,
              _hidden: ov.hidden ?? false,
              _position: ov.position ?? idx,
              _isExtra: false as boolean,
              _extraId: null as string | null,
            }
          })
      : PHASES.map((p, idx) => ({
          ...p,
          overrideColorHex: undefined as string | undefined,
          _hidden: false,
          _position: idx,
          _isExtra: false as boolean,
          _extraId: null as string | null,
        }))

    const extras = ((account?.custom_config as any)?.pipeline_extra_columns || []) as Array<{
      id: string
      label: string
      color: string
      hidden?: boolean
    }>
    const extraPhases = extras
      .filter((e) => !e.hidden)
      .map((e, idx) => ({
        key: `extra:${e.id}`,
        label: e.label,
        headerColor: "",
        overrideColorHex: e.color,
        _hidden: false,
        _position: PHASES.length + idx,
        _isExtra: true,
        _extraId: e.id,
      })) as any

    return [...base, ...extraPhases]
      .filter((p: any) => !p._hidden)
      .sort((a: any, b: any) => a._position - b._position)
  }, [account?.custom_config])
  const [draggingId, setDraggingId] = useState<number | null>(null)
  const [dragOverPhase, setDragOverPhase] = useState<string | null>(null)
  // Se o usuário dropou num descartado, precisamos perguntar o motivo
  const [pendingDiscard, setPendingDiscard] = useState<{ dealId: number } | null>(null)

  // Set de dealIds em atraso de cadência — consumido pelo <DealCard> pra decidir
  // se renderiza o badge vermelho. Fetchado uma vez por montagem do Kanban.
  // Recarrega quando o array de deals muda (ex: usuário criou/moveu/deletou).
  const [cadenceSet, setCadenceSet] = useState<Set<number>>(() => new Set())
  useEffect(() => {
    let cancelled = false
    api.deals.getCadence()
      .then((res) => {
        if (!cancelled) setCadenceSet(new Set(res.data.map((r) => r.deal_id)))
      })
      .catch((err) => {
        console.warn("[Kanban] falha ao buscar cadência:", err)
      })
    return () => {
      cancelled = true
    }
  }, [deals.length])

  // Bulk lookup das etiquetas de todos os deals — evita N+1. Reagrupa em
  // Map<dealId, DealLabel[]> pra o <DealCard> consultar em O(1).
  const [labelsByDeal, setLabelsByDeal] = useState<Map<number, DealLabel[]>>(new Map())
  useEffect(() => {
    let cancelled = false
    const dealIds = deals.map((d) => d.id)
    if (dealIds.length === 0) {
      setLabelsByDeal(new Map())
      return
    }
    api.dealLabels
      .listByDeals(dealIds)
      .then((res) => {
        if (cancelled) return
        const map = new Map<number, DealLabel[]>()
        for (const row of res.data) {
          const list = map.get(row.deal_id) || []
          list.push(row)
          map.set(row.deal_id, list)
        }
        setLabelsByDeal(map)
      })
      .catch((err) => {
        console.warn("[Kanban] falha ao buscar etiquetas:", err)
      })
    return () => {
      cancelled = true
    }
  }, [deals])

  // Drag-to-scroll horizontal: usuário clica numa área vazia (não em card do
  // deal, que tem seu próprio HTML5 drag) e arrasta pra rolar as colunas.
  // Refs em vez de state — evitamos re-renders no mousemove.
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const dragState = useRef<{ startX: number; startScrollLeft: number } | null>(null)

  const handleScrollMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    // Se o click começou dentro de um elemento draggable (card do deal),
    // deixa o HTML5 drag do card assumir. Não sequestra o gesto.
    const target = e.target as HTMLElement
    if (target.closest('[draggable="true"]')) return
    // Só botão esquerdo
    if (e.button !== 0) return
    const el = scrollRef.current
    if (!el) return
    dragState.current = { startX: e.pageX, startScrollLeft: el.scrollLeft }
    el.style.cursor = "grabbing"
    el.style.userSelect = "none"
  }, [])

  const handleScrollMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const st = dragState.current
    const el = scrollRef.current
    if (!st || !el) return
    e.preventDefault()
    const dx = e.pageX - st.startX
    el.scrollLeft = st.startScrollLeft - dx
  }, [])

  const stopScrollDrag = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    dragState.current = null
    el.style.cursor = ""
    el.style.userSelect = ""
  }, [])

  const dealsByPhase = useMemo(() => {
    // Mapa base inclui PHASES + chaves extra:<id>
    const map: Record<string, Deal[]> = Object.fromEntries(PHASES.map((p) => [p.key, []]))
    const extras = ((account?.custom_config as any)?.pipeline_extra_columns || []) as Array<{ id: string }>
    for (const e of extras) map[`extra:${e.id}`] = []
    for (const deal of deals) {
      // Se o deal foi "colocado" numa coluna extra via drag, ele mora la
      // ate alguem mover de volta pra uma coluna padrao.
      const placedExtra = dealPlacements[deal.id]
      if (placedExtra && map[`extra:${placedExtra}`]) {
        map[`extra:${placedExtra}`].push(deal)
        continue
      }
      const phaseKey = STATUS_TO_PHASE[deal.status]
      if (phaseKey && map[phaseKey]) {
        map[phaseKey].push(deal)
      }
    }
    // Ordena dentro da coluna por data de origem (mais recente primeiro).
    for (const key of Object.keys(map)) {
      map[key].sort((a, b) => (b.origin_date || "").localeCompare(a.origin_date || ""))
    }
    return map
  }, [deals, dealPlacements, account?.custom_config])

  const handleDragStart = (dealId: number) => (e: React.DragEvent) => {
    setDraggingId(dealId)
    e.dataTransfer.effectAllowed = "move"
    e.dataTransfer.setData("text/plain", String(dealId))
  }

  const handleDragOver = (phaseKey: string) => (e: React.DragEvent) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = "move"
    setDragOverPhase(phaseKey)
  }

  const handleDragLeave = (phaseKey: string) => (e: React.DragEvent) => {
    // Só remove se saiu do container (não dos filhos)
    if ((e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) return
    if (dragOverPhase === phaseKey) setDragOverPhase(null)
  }

  const handleDrop = (phase: PhaseColumn | any) => async (e: React.DragEvent) => {
    e.preventDefault()
    setDragOverPhase(null)
    const dealId = parseInt(e.dataTransfer.getData("text/plain"))
    setDraggingId(null)
    if (!dealId) return

    const deal = deals.find((d) => d.id === dealId)
    if (!deal) return

    // Drop numa coluna EXTRA: nao muda status do deal, so grava placement
    // em custom_config.pipeline_deal_placements e deixa o useMemo decidir
    // em qual coluna aparecer.
    if ((phase as any)._isExtra && (phase as any)._extraId) {
      const extraId = (phase as any)._extraId as string
      const current = { ...dealPlacements }
      if (current[deal.id] === extraId) return
      current[deal.id] = extraId
      const nextConfig = {
        ...(account?.custom_config || {}),
        pipeline_deal_placements: current,
      }
      try {
        await updateConfig(nextConfig as any)
      } catch (err) {
        console.error("Erro salvando placement:", err)
      }
      return
    }

    // Drop numa coluna PADRAO: se o deal estava num placement extra, remove
    // o placement E muda o status pra fase destino.
    if (dealPlacements[deal.id]) {
      const current = { ...dealPlacements }
      delete current[deal.id]
      const nextConfig = {
        ...(account?.custom_config || {}),
        pipeline_deal_placements: current,
      }
      try {
        await updateConfig(nextConfig as any)
      } catch (err) {
        console.error("Erro limpando placement:", err)
      }
    }

    // Não faz nada se já está na mesma fase
    if (STATUS_TO_PHASE[deal.status] === phase.key) return

    const newStatus = resolveStatusOnDrop(phase)
    if (newStatus === null) {
      // Descartado — abrir menu de motivos
      setPendingDiscard({ dealId })
      return
    }
    await onStatusChange(dealId, newStatus)
  }

  const handleDiscardReasonPick = async (status: Deal["status"]) => {
    if (!pendingDiscard) return
    await onStatusChange(pendingDiscard.dealId, status)
    setPendingDiscard(null)
  }

  const handleManualStatusChange = async (deal: Deal, phase: PhaseColumn) => {
    if (STATUS_TO_PHASE[deal.status] === phase.key) return
    const newStatus = resolveStatusOnDrop(phase)
    if (newStatus === null) {
      setPendingDiscard({ dealId: deal.id })
      return
    }
    await onStatusChange(deal.id, newStatus)
  }

  return (
    <div className="relative">
      {/* Modal simples pra pedir motivo do descarte */}
      {pendingDiscard && (
        <div
          className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4"
          onClick={() => setPendingDiscard(null)}
        >
          <div
            className="bg-card rounded-lg shadow-lg max-w-sm w-full p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <h3 className="font-semibold text-lg">Motivo do descarte</h3>
              <p className="text-sm text-muted-foreground">
                Por que este negócio está sendo descartado?
              </p>
            </div>
            <div className="space-y-2">
              {DISCARD_REASONS.map((r) => (
                <button
                  key={r.value}
                  onClick={() => handleDiscardReasonPick(r.value)}
                  className="w-full text-left px-3 py-2 rounded border hover:bg-accent transition-colors text-sm"
                >
                  {r.label}
                </button>
              ))}
            </div>
            <button
              onClick={() => setPendingDiscard(null)}
              className="w-full text-center text-sm text-muted-foreground hover:text-foreground"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {/* Barra de cursor do quadro — indicador simples da posicao do scroll
          horizontal: trilho fino + thumb proporcional. Da pro usuario noticao
          visual de "onde esta no quadro" quando ha muitas colunas. Puro
          indicador, nao e interativo (clique/drag nao scrolla por enquanto). */}
      <KanbanScrollCursor scrollRef={scrollRef} />


      <div
        ref={scrollRef}
        className="flex gap-3 overflow-x-auto pb-2 cursor-grab hide-scrollbar"
        style={{ scrollbarWidth: "none", msOverflowStyle: "none" }}
        onMouseDown={handleScrollMouseDown}
        onMouseMove={handleScrollMouseMove}
        onMouseUp={stopScrollDrag}
        onMouseLeave={stopScrollDrag}
      >
        {phasesToRender.map((phase) => {
          const isNoService = phase.key === "no_service"
          // Leads em espera na coluna "Sem atendimento": nao aceitos e sem deal.
          const leadsInPhase = isNoService
            ? leads.filter((l) => l.status !== "aceito" && !l.deal_id)
            : []
          const dealsInPhase = dealsByPhase[phase.key] || []
          const itemCount = isNoService ? leadsInPhase.length : dealsInPhase.length
          const totalValue = dealsInPhase.reduce((sum, d) => {
            const v = typeof d.gsv === "string" ? parseFloat(d.gsv) : (d.gsv || 0)
            return sum + (isNaN(v) ? 0 : v)
          }, 0)
          const isDragOver = dragOverPhase === phase.key
          return (
            <div
              key={phase.key}
              className={`shrink-0 w-72 flex flex-col rounded-lg border-2 transition-colors ${
                isDragOver
                  ? "border-primary bg-primary/5"
                  : "border-transparent bg-muted/30"
              }`}
              onDragOver={isNoService ? undefined : handleDragOver(phase.key)}
              onDragLeave={isNoService ? undefined : handleDragLeave(phase.key)}
              onDrop={isNoService ? undefined : handleDrop(phase)}
            >
              {/* Header da coluna — sticky. Se ha override de cor (hex),
                  usa via style; senao usa a classe Tailwind default. */}
              <div
                className={`sticky top-0 z-10 px-3 py-2 rounded-t-lg border-b ${
                  phase.overrideColorHex ? "text-slate-900 border-slate-300" : phase.headerColor
                }`}
                style={phase.overrideColorHex ? { backgroundColor: phase.overrideColorHex } : undefined}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="font-semibold text-sm">{phase.label}</div>
                  <Badge variant="secondary" className="bg-white/60 text-xs">
                    {itemCount}
                  </Badge>
                </div>
                {totalValue > 0 && (
                  <div className="whitespace-nowrap text-[11px] mt-0.5 opacity-70">
                    Total: {formatCurrency(totalValue)}
                  </div>
                )}
              </div>

              {/* Cards */}
              <div className="flex-1 p-2 space-y-2 min-h-[80px]">
                {isNoService ? (
                  leadsInPhase.length === 0 ? (
                    <div className="text-center py-6 text-xs text-muted-foreground">—</div>
                  ) : (
                    leadsInPhase.map((lead) => (
                      <Card key={`lead-${lead.id}`} className="p-2.5 bg-white">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <Inbox className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                              <div className="font-medium text-sm truncate">
                                {lead.name || lead.phone || lead.email || "Lead sem nome"}
                              </div>
                            </div>
                            {lead.phone && (
                              <div className="text-[11px] text-muted-foreground mt-1">{lead.phone}</div>
                            )}
                            {lead.source_name && (
                              <div className="text-[10px] text-muted-foreground mt-0.5">
                                {lead.source_name}
                              </div>
                            )}
                          </div>
                          <Badge variant="outline" className="text-[10px]">Lead</Badge>
                        </div>
                      </Card>
                    ))
                  )
                ) : dealsInPhase.length === 0 ? (
                  <div className="text-center py-6 text-xs text-muted-foreground">
                    {isDragOver ? "Solte aqui" : "—"}
                  </div>
                ) : (
                  dealsInPhase.map((deal) => (
                    <DealCard
                      key={deal.id}
                      deal={deal}
                      isDragging={draggingId === deal.id}
                      onDragStart={handleDragStart(deal.id)}
                      onDragEnd={() => setDraggingId(null)}
                      onEdit={() => onEdit(deal)}
                      onMoveTo={(targetPhase) => handleManualStatusChange(deal, targetPhase)}
                      onTransfer={onTransfer ? () => onTransfer(deal) : undefined}
                      onDelete={() => setDealParaExcluir(deal)}
                      needsCadence={cadenceSet.has(deal.id)}
                      labels={labelsByDeal.get(deal.id) || []}
                    />
                  ))
                )}
              </div>
            </div>
          )
        })}
      </div>

      <DeleteDealDialog
        dealId={dealParaExcluir?.id ?? null}
        dealName={dealParaExcluir?.client}
        open={dealParaExcluir !== null}
        onOpenChange={(aberto) => {
          if (!aberto) setDealParaExcluir(null)
        }}
        onDeleted={(id) => onDeleted?.(id)}
      />
    </div>
  )
}

// -----------------------------------------------------------------------------
// DealCard — card compacto dentro da coluna Kanban
// -----------------------------------------------------------------------------

/**
 * Etapas terminais: depois de vendido ou descartado o negócio não está mais
 * "parado esperando ação", está encerrado. Contar dias ali vira ruído — todo
 * card antigo ficaria vermelho pra sempre sem significar nada.
 */
const TERMINAL_STATUSES: Deal["status"][] = [
  "sold",
  "discarded_no_profile",
  "discarded_no_interest",
  "discarded_competitor",
  "discarded_error",
]

/**
 * Há quantos dias o negócio está na etapa atual.
 *
 * Conta dias de CALENDÁRIO, não períodos de 24h: um negócio movido ontem às
 * 23h aparece como "1 dia" hoje de manhã, que é como a pessoa enxerga. Com
 * diferença bruta de horas daria "0" e pareceria que não saiu do lugar.
 *
 * Retorna null quando não há como saber (negócio terminal, ou sem
 * status_changed_at — o que só acontece se a migration não rodou).
 */
function daysInStage(deal: Deal): number | null {
  if (!deal.status_changed_at) return null
  if (TERMINAL_STATUSES.includes(deal.status)) return null

  const entrada = new Date(deal.status_changed_at)
  if (Number.isNaN(entrada.getTime())) return null

  const inicioEntrada = new Date(entrada.getFullYear(), entrada.getMonth(), entrada.getDate())
  const agora = new Date()
  const inicioHoje = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate())

  const dias = Math.round((inicioHoje.getTime() - inicioEntrada.getTime()) / 86_400_000)
  // Relógio do cliente adiantado / data futura no banco não deve virar negativo
  return dias < 0 ? 0 : dias
}

/**
 * Cor do selo. Os cortes (15 e 30 dias) são um palpite razoável pro ciclo
 * imobiliário e ficam fáceis de ajustar aqui num lugar só.
 */
function stageAgeTone(dias: number): string {
  if (dias >= 30) return "border-red-500 bg-red-50 text-red-700"
  if (dias >= 15) return "border-amber-500 bg-amber-50 text-amber-700"
  return "border-border text-muted-foreground"
}

function stageAgeLabel(dias: number): string {
  if (dias === 0) return "hoje"
  if (dias === 1) return "1 dia"
  return `${dias} dias`
}

interface DealCardProps {
  deal: Deal
  isDragging: boolean
  onDragStart: (e: React.DragEvent) => void
  onDragEnd: () => void
  onEdit: () => void
  onMoveTo: (phase: PhaseColumn) => void
  onTransfer?: () => void
  /** Abre a confirmação de exclusão (o dialog vive no DealsKanbanView). */
  onDelete?: () => void
  needsCadence?: boolean
  labels?: DealLabel[]
}

function DealCard({ deal, isDragging, onDragStart, onDragEnd, onEdit, onMoveTo, onTransfer, onDelete, needsCadence, labels = [] }: DealCardProps) {
  // Origem: lead vs manual (heurística — se tem lead_id no futuro, usar aquilo)
  const fromLead = deal.client_origin === "online_lead"
  const diasNaEtapa = daysInStage(deal)

  return (
    <Card
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onEdit}
      className={`p-2.5 cursor-pointer active:cursor-grabbing transition-all ${
        isDragging ? "opacity-40" : "hover:shadow-md"
      }`}
    >
      {/* Header do card: nome cliente + menu (bolinha de temperatura movida
          pra badge no rodape junto com etiquetas) */}
      <div className="flex items-start justify-between gap-2 mb-1.5">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <span className="font-medium text-sm truncate">{deal.client}</span>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              className="p-0.5 rounded hover:bg-accent shrink-0"
              onClick={(e) => e.stopPropagation()}
              aria-label="Ações"
            >
              <ChevronDown className="w-3.5 h-3.5 text-muted-foreground" />
            </button>
          </DropdownMenuTrigger>
          {/* O Card inteiro tem onClick={onEdit}. Eventos do React sobem pela
              árvore de COMPONENTES, não pela DOM, então o clique num item daqui
              chega no Card mesmo o menu estando num portal — e o editor abria
              por cima. Barrar no Content cobre todos os itens de uma vez. */}
          {/* max-h + overflow-y: a lista "Mover para" cresce com o numero de
              fases, e o menu passava do rodape da janela. O item que ficava
              embaixo (Excluir) simplesmente nao aparecia — nem dava pra rolar,
              porque a base do componente so tem overflow-hidden. A var do
              Radix da a altura que sobra ate a borda da viewport. */}
          <DropdownMenuContent
            align="end"
            className="w-52 max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <DropdownMenuItem onClick={onEdit}>
              <Pencil className="w-3.5 h-3.5 mr-2" />
              Editar
            </DropdownMenuItem>
            {onTransfer && (
              <DropdownMenuItem onClick={onTransfer}>
                <ArrowRightLeft className="w-3.5 h-3.5 mr-2" />
                Transferir para...
              </DropdownMenuItem>
            )}
            {/* Excluir fica no grupo de cima, junto das outras acoes do card.
                No fim da lista ele caia fora da tela e o usuario nao achava. */}
            {onDelete && (
              <DropdownMenuItem onClick={onDelete} className="text-red-600 focus:text-red-600">
                <Trash2 className="w-3.5 h-3.5 mr-2" />
                Excluir negócio
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs">Mover para</DropdownMenuLabel>
            {PHASES.filter((p) => STATUS_TO_PHASE[deal.status] !== p.key).map((p) => (
              <DropdownMenuItem key={p.key} onClick={() => onMoveTo(p)}>
                {p.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Info secundária */}
      <div className="space-y-1 text-xs text-muted-foreground">
        {deal.property_name && (
          <div className="flex items-center gap-1.5 truncate">
            <Package className="w-3 h-3 shrink-0" />
            <span className="truncate">{deal.property_name}</span>
          </div>
        )}
        {deal.gsv && parseFloat(String(deal.gsv)) > 0 && (
          <div className="whitespace-nowrap font-medium text-foreground">
            {formatCurrency(deal.gsv)}
          </div>
        )}
        {deal.client_phone && (
          <div className="truncate">{deal.client_phone}</div>
        )}
        {(diasNaEtapa !== null || needsCadence) && (
          <div className="pt-1 flex flex-wrap items-center gap-1">
            {diasNaEtapa !== null && (
              <Badge
                variant="outline"
                className={`text-[9px] h-4 px-1 font-medium gap-0.5 ${stageAgeTone(diasNaEtapa)}`}
                title={
                  diasNaEtapa === 0
                    ? "Entrou nesta etapa hoje."
                    : `Está nesta etapa há ${stageAgeLabel(diasNaEtapa)} (desde ${new Date(
                        deal.status_changed_at as string
                      ).toLocaleDateString("pt-BR")}).`
                }
              >
                <Clock className="w-2.5 h-2.5" />
                {stageAgeLabel(diasNaEtapa)}
              </Badge>
            )}
            {needsCadence && (
              <Badge
                variant="outline"
                className="text-[9px] h-4 px-1 border-red-500 bg-red-50 text-red-700 font-semibold"
                title="Tentativas de atendimento estão abaixo da cadência esperada (menos tentativas do que dias em carteira)."
              >
                Cadência
              </Badge>
            )}
          </div>
        )}
      </div>

      {/* Rodape do card: etiquetas + temperatura + Lead. Aparece em qualquer
          coluna exceto 'Sem atendimento' (leads nao classificados) — nesse
          caso o card e renderizado por outro componente e nao chega aqui. */}
      {(labels.length > 0 || fromLead) && (
        <div className="mt-2 pt-2 border-t flex flex-wrap items-center gap-1">
          {labels.map((lb) => (
            <span
              key={lb.id}
              className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium text-white"
              style={{ backgroundColor: lb.color }}
              title={lb.name}
            >
              {lb.name}
            </span>
          ))}
          {fromLead && (
            <Badge variant="outline" className="text-[9px] h-4 px-1 border-blue-400 text-blue-700">
              Lead
            </Badge>
          )}
        </div>
      )}
    </Card>
  )
}

// ===========================================================================
// KanbanScrollCursor — trilho + thumb que refletem a posicao do scroll
// horizontal do container de colunas E controlam o scroll (drag + click).
// Substitui a scrollbar nativa (que fica escondida via classe hide-scrollbar).
// ===========================================================================
function KanbanScrollCursor({ scrollRef }: { scrollRef: React.RefObject<HTMLDivElement> }) {
  const trackRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{ startX: number; startScrollLeft: number } | null>(null)
  const [metrics, setMetrics] = useState<{ thumbPct: number; leftPct: number; needsBar: boolean }>({
    thumbPct: 100,
    leftPct: 0,
    needsBar: false,
  })

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const update = () => {
      const total = el.scrollWidth
      const visible = el.clientWidth
      if (total <= visible + 1) {
        setMetrics({ thumbPct: 100, leftPct: 0, needsBar: false })
        return
      }
      const thumbPct = (visible / total) * 100
      const leftPct = (el.scrollLeft / total) * 100
      setMetrics({ thumbPct, leftPct, needsBar: true })
    }
    update()
    el.addEventListener("scroll", update, { passive: true })
    const ro = new ResizeObserver(update)
    ro.observe(el)
    window.addEventListener("resize", update)
    return () => {
      el.removeEventListener("scroll", update)
      ro.disconnect()
      window.removeEventListener("resize", update)
    }
  }, [scrollRef])

  // Drag no thumb: cada 1px arrastado no trilho = (total/trackWidth)px no scroll.
  const onThumbMouseDown = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const el = scrollRef.current
    if (!el) return
    dragRef.current = { startX: e.pageX, startScrollLeft: el.scrollLeft }
    const onMove = (ev: MouseEvent) => {
      const st = dragRef.current
      const sEl = scrollRef.current
      const tr = trackRef.current
      if (!st || !sEl || !tr) return
      const dx = ev.pageX - st.startX
      const ratio = sEl.scrollWidth / tr.clientWidth
      sEl.scrollLeft = st.startScrollLeft + dx * ratio
    }
    const onUp = () => {
      dragRef.current = null
      window.removeEventListener("mousemove", onMove)
      window.removeEventListener("mouseup", onUp)
    }
    window.addEventListener("mousemove", onMove)
    window.addEventListener("mouseup", onUp)
  }

  // Click no trilho (fora do thumb): pula pra posicao centralizando a janela
  // visivel no ponto clicado.
  const onTrackClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = scrollRef.current
    const tr = trackRef.current
    if (!el || !tr) return
    const rect = tr.getBoundingClientRect()
    const x = e.clientX - rect.left
    const clickRatio = x / rect.width
    const target = clickRatio * el.scrollWidth - el.clientWidth / 2
    el.scrollTo({ left: Math.max(0, target), behavior: "smooth" })
  }

  if (!metrics.needsBar) return null

  return (
    <div
      ref={trackRef}
      onClick={onTrackClick}
      className="mb-3 h-2 w-full rounded-full bg-muted/50 cursor-pointer relative"
    >
      <div
        onMouseDown={onThumbMouseDown}
        className="absolute top-0 h-full rounded-full bg-foreground/40 hover:bg-foreground/60 cursor-grab active:cursor-grabbing transition-colors"
        style={{
          width: `${metrics.thumbPct}%`,
          left: `${metrics.leftPct}%`,
        }}
      />
    </div>
  )
}
