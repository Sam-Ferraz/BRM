export interface User {
  id: number
  name: string
  email: string
  role: string
  account_id: number
  password_hash?: string
  created_at?: Date
  updated_at?: Date
}

// Multi-tenancy: cada empresa/cliente é uma account. Toda tabela de dados
// tem account_id — filtragem obrigatória em toda query pra garantir
// isolamento. Custom_config guarda tema/branding/feature flags do cliente.
export type AccountPlan = 'trial' | 'basic' | 'pro' | 'enterprise'

export interface AccountCustomConfig {
  theme?: {
    primary_color?: string
    secondary_color?: string
    sidebar_color?: string
  }
  branding?: {
    logo_url?: string
    company_name?: string
    browser_title?: string
  }
  features?: {
    contracts_enabled?: boolean
    google_calendar_enabled?: boolean
    whatsapp_enabled?: boolean
    leads_module_enabled?: boolean
  }
  defaults?: {
    timezone?: string
    currency?: string
    language?: string
  }
}

export interface Account {
  id: number
  name: string
  plan: AccountPlan
  custom_config: AccountCustomConfig
  is_active: boolean
  created_at?: string
  updated_at?: string
}

// ---------------------------------------------------------------------------
// Esteira de Leads (roulette / round-robin com timeout + escalação p/ gerente)
// ---------------------------------------------------------------------------

export interface LeadPipelineMember {
  user_id: number
  name?: string
  email?: string
  position: number
}

export interface LeadPipeline {
  id: number
  name: string
  hour_start: number
  hour_end: number
  timeout_seconds: number
  manager_user_id: number
  manager_name?: string
  is_active: boolean
  members: LeadPipelineMember[]
  created_at?: string
  updated_at?: string
}

export type LeadPipelinePayload = Omit<
  LeadPipeline,
  'id' | 'created_at' | 'updated_at' | 'members' | 'manager_name'
> & {
  member_user_ids: number[]
}

// ---------------------------------------------------------------------------
// Módulo Usuários + Permissões (isolado — não altera User/AuthResult acima)
// ---------------------------------------------------------------------------

export type ManagedUserRole = 'admin' | 'manager' | 'broker' | 'sdr' | 'administrative'

export interface ManagedUser {
  id: number
  name: string
  email: string
  role: ManagedUserRole
  active: boolean
  /**
   * Metas MENSAIS do corretor, por métrica. Alimentam as barras cinzas do
   * gráfico do BI. null = sem meta definida (diferente de 0, "meta zero") —
   * nesse caso a métrica não ganha barra de meta nem percentual.
   * `monthly_goal` (sem sufixo) é a de ATENDIMENTOS, por compatibilidade.
   */
  monthly_goal?: number | null
  monthly_goal_schedules?: number | null
  monthly_goal_visits?: number | null
  last_login_at?: string | null
  created_at?: string
  updated_at?: string
}

export interface Permission {
  id: number
  key: string
  module: string
  label: string
  description?: string | null
  display_order: number
  created_at?: string
}

export interface PermissionsMatrix {
  modules: {
    module: string
    label: string
    permissions: {
      id: number
      key: string
      label: string
      description?: string | null
      allowed: Record<ManagedUserRole, boolean>
    }[]
  }[]
}

/**
 * Visão de permissões pra um usuário específico. Mostra pra cada rotina:
 *   • role_default: o que o role dele permite (matriz de permissões)
 *   • override:     true (concedida explicitamente),
 *                   false (negada explicitamente),
 *                   null (sem override — segue o role)
 *   • effective:    valor final aplicado (override ?? role_default)
 */
export interface UserPermissionsView {
  modules: {
    module: string
    label: string
    permissions: {
      id: number
      key: string
      label: string
      description?: string | null
      role_default: boolean
      override: boolean | null
      effective: boolean
    }[]
  }[]
}

export interface Deal {
  id: number
  client: string
  origin_date: string
  description?: string | null
  // Snapshot original do lead (nome, email, telefone, form data do Meta).
  // Existe apenas quando client_origin='online_lead'. Read-only na UI.
  lead_data?: string | null
  client_phone?: string | null
  client_origin?: 'online_lead' | 'own_portfolio' | 'duty_shift' | 'referral' | 'street_client' | null
  purpose?: 'investment' | 'recreation' | 'both' | null
  deal_type?: 'purchase' | 'purchase_exchange' | 'exchange' | null
  gsv: string
  property_name?: string | null
  status: 'service' | 'visit_foreseen' | 'visit_done' | 'proposal' | 'contract' | 'sold' | 'discarded_no_profile' | 'discarded_no_interest' | 'discarded_competitor' | 'discarded_error'
  user_id: number
  // Funil (pipeline) ao qual o deal pertence. Opcional pra compat com
  // codigo antigo; a migration de seed garante que deals existentes caem
  // no funil 'Principal' da conta.
  pipeline_id?: number | null
  /**
   * Quando o `status` mudou pela última vez — base do "X dias nesta etapa"
   * no card do Kanban. Diferente de `updated_at`, que muda a cada edição
   * do negócio. Ver V2026_12_18_01.
   */
  status_changed_at?: Date | null
  created_at?: Date
  updated_at?: Date
}

// Multiplos funis por conta (Vendas, Locacao, Lancamento, etc).
export interface Pipeline {
  id: number
  account_id: number
  name: string
  color: string
  position: number
  is_default: boolean
  custom_config: Record<string, any>
  created_at?: Date
  updated_at?: Date
}

export interface Client {
  id: number
  name: string
  email: string
  phone: string
  city: string
  address: string
  origin: string
  created_at?: Date
  updated_at?: Date
}

export interface Product {
  id: number
  name: string
  price: string | null
  type: string
  category: 'off-plan' | 'completed'
  description: string
  capture_date?: string | null
  capturer?: string | null
  payment_condition?: string | null
  exchange_car?: boolean
  exchange_property?: boolean
  exclusivity?: boolean
  bedrooms?: number | null
  suites?: number | null
  parking_spots?: number | null
  bathrooms?: number | null
  total_area?: string | null
  private_area?: string | null
  condo_fee?: string | null
  address?: string | null
  neighborhood?: string | null
  city?: string | null
  state?: string | null
  country?: string | null
  available_for_sale?: boolean
  status?: ProductStatus
  user_id?: number
  has_thumbnail?: boolean
  // Empreendimento (type='enterprise') pode ter unidades filhas; cada unidade
  // e um Product normal apontando pra ele via parent_product_id.
  parent_product_id?: number | null
  created_at?: Date
  updated_at?: Date
}

export type ProductStatus = 'available' | 'inactive' | 'sold'

export interface ProductImage {
  id: number
  product_id: number
  image_url: string
  display_order: number
  is_thumbnail: boolean
  alt_text: string
  created_at?: Date
  updated_at?: Date
}

export type AppointmentOrigin = 'manual' | 'whatsapp'

export type AppointmentType = 'chat' | 'call' | 'in_person' | 'visit' | 'schedule'
export type ScheduleAction = 'meeting' | 'visit' | 'remote_presentation'

export interface Appointment {
  id: number
  client: string
  type: AppointmentType
  scheduled_datetime: string
  description?: string | null
  answered: boolean
  property_name?: string | null
  user_id: number
  // 'manual' (criado na tela) ou 'whatsapp' (auto-criado pelo ChatService).
  // Opcional porque o banco aplica DEFAULT 'manual' quando o campo não é informado.
  origin?: AppointmentOrigin
  // Quando origin='whatsapp', referencia a conversa que disparou a auto-criação.
  conversation_id?: number | null
  // URL do arquivo de áudio gravado pelo corretor (opcional).
  // A transcrição do áudio vai pro campo description.
  audio_url?: string | null
  // Vínculo opcional com um Negócio (Deal). O código humano N-XXXX no front
  // é derivado do id do deal via lib/deal-code. Aqui persistimos só o id.
  deal_id?: number | null
  // Preenchido quando type='schedule': acao prevista no agendamento.
  // 'meeting' = reuniao, 'visit' = visita ao imovel.
  schedule_action?: ScheduleAction | null
  created_at?: Date
  updated_at?: Date
}

export interface SalesAgenda {
  id: number
  account_id: number
  title: string
  product_name: string
  product_id: number | null
  date: string
  status: 'Ativa' | 'Concluída' | 'Cancelada'
  user_id: number
  created_at?: Date
  updated_at?: Date
  // Campos opcionais vindos do JOIN com products na listagem da vitrine
  product_price?: string | number | null
  product_type?: string | null
  product_category?: string | null
  product_bedrooms?: number | null
  product_suites?: number | null
  product_parking_spots?: number | null
  product_bathrooms?: number | null
  product_total_area?: string | null
  product_private_area?: string | null
  product_neighborhood?: string | null
  product_city?: string | null
  product_state?: string | null
  product_description?: string | null
  has_thumbnail?: boolean
}

export interface FollowUp {
  id: number
  appointment_id: number | null
  client_name: string
  next_action: string
  next_action_date: string
  completed: boolean
  completed_at?: Date | null
  user_id: number
  created_at?: Date
  updated_at?: Date
}

export interface FollowUpWithDetails extends FollowUp {
  appointment?: Appointment
  followup_status: 'open' | 'pending' | 'overdue'
}

export type ProposalStatus = 'pending' | 'accepted' | 'rejected' | 'counter_proposal' | 'expired'

// ---------------------------------------------------------------------------
// Módulo Agenda
// ---------------------------------------------------------------------------

export type CalendarEventStatus = 'scheduled' | 'completed' | 'cancelled'

export interface CalendarEvent {
  id: number
  account_id: number
  user_id: number
  title: string
  description?: string | null
  location?: string | null
  start_at: string | Date
  end_at?: string | Date | null
  all_day: boolean
  color?: string | null
  client_id?: number | null
  deal_id?: number | null
  product_id?: number | null
  status: CalendarEventStatus
  /** true = colegas veem so "Ocupado"; null = anterior a essa escolha. */
  hide_title?: boolean | null
  created_at?: Date
  updated_at?: Date
}

export interface CalendarEventWithDetails extends CalendarEvent {
  user_name?: string          // dono do evento (via JOIN users)
  client_name?: string | null
  deal_client?: string | null // deal.client (nome no negócio)
  product_name?: string | null
}

/**
 * Item unificado da agenda — pode ser calendar_event (manual) ou follow-up
 * em aberto. Serve pra endpoint /api/agenda que devolve tudo agregado.
 */
export type AgendaItemKind = 'event' | 'followup' | 'google'

export interface AgendaItem {
  kind: AgendaItemKind
  id: number | string           // id numérico nas tabelas locais; string no Google (event id da API)
  user_id: number
  user_name?: string | null
  title: string
  description?: string | null
  start_at: string              // ISO string
  end_at?: string | null
  all_day: boolean
  color?: string | null
  status: string                // scheduled/completed/cancelled (event) ou completed=false (followup)
  // Contexto adicional (varia por kind)
  client_name?: string | null
  deal_client?: string | null
  product_name?: string | null
  followup_next_action?: string | null  // só quando kind='followup'
  location?: string | null              // usado no kind='google'
  html_link?: string | null             // link pro evento no Google Calendar (kind='google')
  hide_title?: boolean | null           // kind='event'
  masked?: boolean                      // nome oculto para quem consulta
}

/** Compromisso de um colega no dia consultado (minutos desde 00:00). */
export interface AvailabilityEvent {
  start_min: number
  end_min: number
  /** null = o dono ocultou o nome: mostrar so "Ocupado". */
  title: string | null
}

export interface UserAvailability {
  user_id: number
  user_name: string
  events: AvailabilityEvent[]
}

// -----------------------------------------------------------------------------
// Integração Google Calendar (unidirecional Google → BRM)
// -----------------------------------------------------------------------------

export interface GoogleCalendarConnection {
  id: number
  account_id: number
  user_id: number
  connected_email: string
  access_token: string
  refresh_token: string
  token_expires_at: string
  scope?: string | null
  last_sync_at?: string | null
  created_at: string
  updated_at: string
}

export interface GoogleCalendarStatus {
  connected: boolean
  email?: string
  last_sync_at?: string | null
}

export interface Proposal {
  id: number
  deal_id: number
  proposal_value: string | number
  payment_condition?: string | null
  proposal_date: string
  validity_date?: string | null
  status: ProposalStatus
  notes?: string | null
  // Campos financeiros adicionais (todos nullable, decimal/moeda):
  vgv?: string | number | null                  // Valor Geral de Vendas
  vgc?: string | number | null                  // Volume Geral de Comissão
  intermediation_rate?: string | number | null  // Taxa de Intermediação (%, ex: 6 = 6%)
  user_id: number
  created_at?: Date
  updated_at?: Date
}

export interface ProposalWithDetails extends Proposal {
  deal_client?: string
  deal_property_name?: string | null
  deal_property_price?: string | number | null  // preço do imóvel via JOIN com products
}

// Modulos Contratos e Vendas removidos na V1 — workflow de aprovacao
// engessado (Jurídico/Gestor/Aprovação) saiu do produto. Voltam depois
// como pacotes opcionais ativaveis por conta.

// ---------------------------------------------------------------------------
// Módulo Chat (WhatsApp)
// ---------------------------------------------------------------------------

export type WhatsAppSessionStatus = 'connected' | 'disconnected' | 'pending_setup' | 'invalid_credentials'

export interface WhatsAppSession {
  id: number
  account_id: number
  user_id: number
  phone_number: string
  display_name?: string | null
  status: WhatsAppSessionStatus
  connected_at?: Date | null
  // Provider em uso: 'baileys' (legado) | 'cloud_api' (Meta oficial)
  provider?: 'baileys' | 'cloud_api'
  // Campos do Cloud API (BYOK — cadastrados pelo usuário via UI):
  phone_number_id?: string | null      // ID do número na Meta
  access_token?: string | null         // Token longa duração da WABA
  app_secret?: string | null           // Pra validar assinatura do webhook
  verify_token?: string | null         // Pra Meta challenge inicial
  business_account_id?: string | null  // ID da WABA (templates etc.)
  created_at?: Date
  updated_at?: Date
}

export interface Conversation {
  id: number
  account_id: number
  owner_user_id: number
  contact_phone: string
  contact_name?: string | null
  client_id?: number | null
  last_message_at?: Date | null
  unread_count: number
  created_at?: Date
  updated_at?: Date
}

export interface ConversationWithDetails extends Conversation {
  // Enriquecimentos do JOIN — exibidos na lista de conversas
  client_name?: string | null
  owner_user_name?: string | null
  last_message_preview?: string | null
  last_message_direction?: 'inbound' | 'outbound' | null
  // So no detalhe da conversa: contato tem ao menos 1 negocio na conta
  has_deal?: boolean
  /** Contato tem negocio criado, em funil ou nao (regra de visibilidade do gestor). */
  deal_exists?: boolean
  /**
   * Os negocios em funil deste contato. So no detalhe da conversa. Existe pra
   * a tela poder AGIR sobre o negocio (excluir) e nao so mostrar o selo —
   * has_deal e derivado desta lista.
   */
  deals?: Array<{ id: number; client: string; status: string; gsv: string | null }>
}

export type MessageDirection = 'inbound' | 'outbound'
export type MessageStatus = 'sent' | 'delivered' | 'read' | 'failed' | 'received'

export interface Message {
  id: number
  account_id: number
  conversation_id: number
  direction: MessageDirection
  content: string
  media_url?: string | null
  status: MessageStatus
  provider_message_id?: string | null
  /**
   * Tipo semântico: image | audio | video | document | call_missed |
   * call_short | call_answered. Null nas mensagens de texto.
   */
  media_type?: string | null
  /** Duração da ligação atendida, em segundos. */
  call_duration_sec?: number | null
  sent_at?: Date
  created_at?: Date
}

// ---------------------------------------------------------------------------
// Módulo Leads (integrações com Meta, Google Ads, etc.)
// ---------------------------------------------------------------------------

export type LeadSourceType = 'meta' | 'webhook_generic' | 'manual'
export type LeadSourceStatus = 'active' | 'paused'
export type LeadStatus = 'novo' | 'aceito' | 'descartado'

export interface LeadSource {
  id: number
  account_id: number
  name: string
  type: LeadSourceType
  config?: Record<string, any> | null
  webhook_token: string
  status: LeadSourceStatus
  last_lead_at?: Date | null
  created_at?: Date
  updated_at?: Date
}

export interface Lead {
  id: number
  account_id: number
  source_id?: number | null
  external_id?: string | null
  name?: string | null
  email?: string | null
  phone?: string | null
  form_data?: Record<string, any> | null
  status: LeadStatus
  client_id?: number | null
  deal_id?: number | null
  accepted_by_user_id?: number | null
  accepted_at?: Date | null
  notes?: string | null
  received_at?: Date
  created_at?: Date
  updated_at?: Date
}

export interface LeadWithDetails extends Lead {
  source_name?: string | null
  source_type?: LeadSourceType | null
  accepted_by_user_name?: string | null
  client_name?: string | null
}

export interface DashboardStats {
  totalDeals: number
  totalClients: number
  totalProducts: number
  totalAppointments: number
  totalSalesAgenda: number
  // Imóveis visíveis na Vitrine (available_for_sale = true)
  totalShowcaseProducts: number
  totalFollowUps: number
  totalProposals: number
  // Pendências de comunicação: conversas não respondidas + ligações não atendidas
  pendingChatAndCalls: number
  // Leads aguardando triagem (status='novo')
  newLeads: number
}

export interface AppointmentAnalytics {
  date: string
  answered: number
  not_answered: number
}

export interface DealFunnelStage {
  status: string
  count: number
}

export interface AuthResult {
  success: boolean
  token?: string
  user?: Omit<User, 'password_hash'>
  error?: string
}

export interface ApiResponse<T> {
  data?: T
  total?: number
  success?: boolean
  error?: string
  message?: string
}

// Catalogo de modulos vendaveis. Expostos publicamente pela LP via
// GET /api/public/modules pra renderizar o "monte seu plano".
export interface Module {
  id: number
  slug: string
  name: string
  description: string | null
  price_cents: number
  is_base: boolean
  active: boolean
  display_order: number
  created_at?: string
  updated_at?: string
}

export interface AccountModule {
  id: number
  account_id: number
  module_id: number
  enabled_at: string
  disabled_at: string | null
}

export interface QueryFilters {
  search?: string
  status?: string
  type?: string
  category?: string
  sortBy?: string
  sortOrder?: 'asc' | 'desc'
  // Filtros de data de criação (inclusivo, formato YYYY-MM-DD).
  // Usado nos módulos Propostas e Vendas.
  createdFrom?: string
  createdTo?: string
  // Filtro por Negócio vinculado — usado pela Timeline no modal do Deal
  // pra listar só os atendimentos daquele Negócio.
  dealId?: number
  // Filtro por Empreendimento pai — usado pela listagem de unidades filhas
  // dentro do ProductForm. `null` filtra "só standalone/pai"; undefined
  // significa "todos" (comportamento global, inclui unidades e pais).
  parentProductId?: number | null
  // Filtro por funil (multi-pipeline). Kanban carrega so os deals do
  // funil ativo.
  pipelineId?: number
}

// ---------------------------------------------------------------------------
// Modulo IA de Pre-Atendimento (Fase 1)
// ---------------------------------------------------------------------------

export interface HandoffRule {
  // Gatilho que faz a IA marcar a conversa pra handoff humano.
  trigger: 'cliente_pede_visita' | 'cliente_pede_humano' | 'mensagens_count_gt' | 'intencao_compra_alta'
  value?: number | string
  action: 'handoff' | 'tag' | 'notify'
}

export type DayBusinessHours = [string, string] | null

export interface BusinessHoursConfig {
  mon?: DayBusinessHours
  tue?: DayBusinessHours
  wed?: DayBusinessHours
  thu?: DayBusinessHours
  fri?: DayBusinessHours
  sat?: DayBusinessHours
  sun?: DayBusinessHours
}

export interface AiAgentConfig {
  id: number
  account_id: number
  enabled: boolean
  // user_id do usuario virtual que possui o chip WA do agente. NULL antes de o
  // chip ser conectado.
  agent_user_id: number | null
  agent_name: string
  system_prompt: string
  business_context: string | null
  handoff_rules: HandoffRule[]
  business_hours: BusinessHoursConfig | null
  model: string
  temperature: number
  created_at?: string
  updated_at?: string
}

// ---------------------------------------------------------------------------
// Painel de Gestão (BI) — linhas cruas do BiRepository e respostas da API
// ---------------------------------------------------------------------------

export interface BiFunnelCounts {
  leads: number
  attended: number
  scheduled: number
  visited: number
  proposals: number
  sold: number
}

export interface BiWorkTotals {
  appointments: number
  schedules: number
  visits: number
  proposals: number
  sales: number
}

export interface BiOriginRow {
  origin: string
  leads: number
  sold: number
}

/** Primeiro atendimento por usuario (tempos em segundos). */
export interface BiFirstContactRow {
  user_id: number
  user_name: string
  attended: number
  total_seconds: number
  min_seconds: number
  max_seconds: number
}

export interface BiFirstContactMetric {
  seconds: number
  user_name: string
}

export interface BiFirstContact {
  attended: number
  /** 'team' = compara usuarios; 'user' = filtrado num usuario so. */
  scope: 'team' | 'user'
  min: BiFirstContactMetric | null
  avg_seconds: number | null
  max: BiFirstContactMetric | null
}

export interface BiSecretaryRow {
  ai_enabled: boolean
  ai_name: string | null
  ai_conversations: number
  ai_handoffs: number
  ai_first_reply_sec: number | null
  ai_schedules: number
  sdr_users: number
  sdr_conversations: number
  sdr_appointments: number
  sdr_first_reply_sec: number | null
  sdr_schedules: number
  sdr_transfers: number
  schedules_total: number
}

/**
 * Ligações do WhatsApp no período.
 *
 * `received` é o total que chegou; `answered` e `missed` o dividem. Só
 * entram ligações que o WhatsApp registrou de fato — o telefone do
 * corretor tocando fora do app não chega aqui.
 */
export interface BiCallTotals {
  /** Todas as ligações do período, nos dois sentidos. */
  total: number
  /** Feitas pelo corretor (saída). */
  made: number
  /** Recebidas do cliente (entrada). */
  received: number
  answered: number
  missed: number
  /** Minutos somados das ligações atendidas com duração conhecida. */
  answered_minutes: number
}

export interface BiAgendaItemRow {
  kind: 'schedule' | 'event'
  id: number
  title: string
  detail: string | null
  place: string | null
  user_name: string | null
  local_at: string
  all_day: boolean
}

export interface BiRecentProposalRow {
  id: number
  deal_id: number | null
  status: string
  value: number | null
  date: string
  client: string | null
  property_name: string | null
  user_name: string | null
}

export interface BiRecentVisitRow {
  id: number
  deal_id: number | null
  client: string | null
  property_name: string | null
  local_at: string
  user_name: string | null
  deal_status: string | null
}

export interface BiJourneyRow {
  id: number
  client: string
  client_origin: string | null
  status: string | null
  property_name: string | null
  owner_name: string | null
  is_open: boolean
  arrived_on: string
  reached: number
  last_activity: { type: string; answered: boolean; at: string; description: string | null } | null
  first_transfer: { name: string | null; role: string | null } | null
  next_action: { kind: 'followup' | 'schedule' | 'event'; label: string | null; at: string; all_day: boolean } | null
}

export type BiAgendaKind = 'arrival' | 'birthday' | 'award' | 'convention' | 'event'

export interface BiOverview {
  period: { from: string; to: string; timezone: string; userId: number | null; days: number }
  funnel: BiFunnelCounts
  work: {
    done: BiWorkTotals
    /** Meta do período (metas mensais rateadas por dia útil). null = sem meta cadastrada. */
    goals: { appointments: number | null; schedules: number | null; visits: number | null }
  }
  origins: { total: number; previousTotal: number; rows: BiOriginRow[] }
  calls: BiCallTotals
  firstContact: BiFirstContact
  /** Sempre a visão da conta inteira (setor de secretaria), mesmo com filtro de corretor. */
  secretary: BiSecretaryRow
  agenda: {
    start: string
    end: string
    counts: Record<BiAgendaKind, number>
    items: Array<BiAgendaItemRow & { type: BiAgendaKind }>
  }
  proposals: BiRecentProposalRow[]
  visits: BiRecentVisitRow[]
}

export interface BiJourneyResponse {
  total: number
  withoutAction: number
  limit: number
  offset: number
  rows: BiJourneyRow[]
}
