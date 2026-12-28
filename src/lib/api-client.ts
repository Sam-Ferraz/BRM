// API client with authentication support

class ApiClient {
  private baseUrl: string
  
  constructor(baseUrl: string = '/api') {
    this.baseUrl = baseUrl
  }
  
  private getAuthHeaders() {
    const token = localStorage.getItem('auth-token')
    return {
      'Content-Type': 'application/json',
      ...(token && { 'Authorization': `Bearer ${token}` }),
    }
  }
  
  private async request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
    const url = `${this.baseUrl}${endpoint}`
    const headers = this.getAuthHeaders()

    const response = await fetch(url, {
      // no-store impede que browser/proxy sirvam versão em cache — critico pra
      // dados que mudam em tempo real (telefone editado, novo appointment, etc)
      cache: 'no-store',
      ...options,
      headers: {
        ...headers,
        ...options.headers,
      },
    })
    
    if (!response.ok) {
      if (response.status === 401) {
        // Token expired or invalid
        localStorage.removeItem('auth-token')
        localStorage.removeItem('auth-user')
        window.location.href = '/'
        throw new Error('Authentication required')
      }
      
      const errorData = await response.json().catch(() => ({ error: 'Unknown error' }))
      throw new Error(errorData.error || `HTTP ${response.status}`)
    }
    
    return response.json()
  }
  
  // Generic CRUD methods
  async get<T>(endpoint: string): Promise<T> {
    return this.request<T>(endpoint)
  }
  
  async post<T>(endpoint: string, data: any): Promise<T> {
    return this.request<T>(endpoint, {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }
  
  async put<T>(endpoint: string, data: any): Promise<T> {
    return this.request<T>(endpoint, {
      method: 'PUT',
      body: JSON.stringify(data),
    })
  }

  async patch<T>(endpoint: string, data: any): Promise<T> {
    return this.request<T>(endpoint, {
      method: 'PATCH',
      body: JSON.stringify(data),
    })
  }

  async delete<T>(endpoint: string): Promise<T> {
    return this.request<T>(endpoint, {
      method: 'DELETE',
    })
  }
}

export const apiClient = new ApiClient()

// API endpoints with type safety

// ---------------------------------------------------------------------------
// Cupons de desconto
export interface Coupon {
  id: number
  code: string
  description?: string | null
  discount_type: 'percent' | 'fixed_brl'
  discount_value: number
  valid_from?: string | null
  valid_until?: string | null
  max_uses?: number | null
  uses_count: number
  plan_filter?: string | null
  is_active: boolean
  created_at?: string
  updated_at?: string
}
export type CouponPayload = Omit<Coupon, 'id' | 'uses_count' | 'created_at' | 'updated_at'>

// ---------------------------------------------------------------------------
// Catalogo de modulos vendaveis — base da LP "monte seu plano"
export interface Module {
  id: number
  slug: string
  name: string
  description: string | null
  // Preco mensal em CENTAVOS (ex: 9900 = R$99,00)
  price_cents: number
  // is_base = pacote minimo obrigatorio (sempre selecionado na LP)
  is_base: boolean
  active: boolean
  display_order: number
  created_at?: string
  updated_at?: string
}
export type ModulePayload = Omit<Module, 'id' | 'created_at' | 'updated_at'>

// IA de Pre-Atendimento — config do agente por account.
export interface HandoffRule {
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
export type AiAgentConfigPatch = Partial<Omit<AiAgentConfig, 'id' | 'account_id' | 'agent_user_id' | 'created_at' | 'updated_at'>>

// Multi-tenancy — Account (empresa/cliente do BRM)
export interface AccountCustomConfigLike {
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
  pipeline_columns?: {
    [key: string]: {
      label?: string
      color?: string
      hidden?: boolean
      position?: number
    }
  }
  site_api?: {
    api_key?: string
    generated_at?: string
  }
}
export interface Account {
  id: number
  name: string
  plan: 'trial' | 'basic' | 'pro' | 'enterprise'
  custom_config: AccountCustomConfigLike
  is_active: boolean
  created_at?: string
  updated_at?: string
}

// Esteira de Leads (roulette / round-robin com timeout + gerente)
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

// Módulo Usuários + Permissões (isolado — endpoints /api/user-mgmt/*)
// ---------------------------------------------------------------------------

export type ManagedUserRole = 'admin' | 'manager' | 'broker' | 'sdr' | 'administrative'

export interface ManagedUser {
  id: number
  name: string
  email: string
  role: ManagedUserRole
  active: boolean
  /**
   * Metas MENSAIS por métrica. null = sem meta definida (≠ meta 0).
   * `monthly_goal` é a de ATENDIMENTOS (nome mantido por compatibilidade).
   */
  monthly_goal?: number | null
  monthly_goal_schedules?: number | null
  monthly_goal_visits?: number | null
  last_login_at?: string | null
  created_at?: string
  updated_at?: string
}

/** Metas MENSAIS somadas do escopo consultado (um corretor ou a equipe). */
export interface MonthlyGoals {
  appointments: number
  schedules: number
  visits: number
}

// ---------------------------------------------------------------------------
// Painel de Gestão (BI) — /api/bi
// ---------------------------------------------------------------------------

export type BiAgendaKind = 'arrival' | 'birthday' | 'award' | 'convention' | 'event'

export interface BiOverview {
  period: { from: string; to: string; timezone: string; userId: number | null; days: number }
  /** Negócios que entraram no período e até onde chegaram (coorte). */
  funnel: { leads: number; attended: number; scheduled: number; visited: number; proposals: number; sold: number }
  work: {
    done: { appointments: number; schedules: number; visits: number; proposals: number; sales: number }
    /** Meta do período (metas mensais rateadas por dia útil). null = sem meta cadastrada. */
    goals: { appointments: number | null; schedules: number | null; visits: number | null }
  }
  origins: { total: number; previousTotal: number; rows: { origin: string; leads: number; sold: number }[] }
  /**
   * Ligações do WhatsApp. `total` é o todo; `made` + `received` o dividem por
   * sentido, `answered` + `missed` por desfecho.
   */
  calls: {
    total: number
    made: number
    received: number
    answered: number
    missed: number
    answered_minutes: number
  }
  firstContact: {
    attended: number
    /** 'team' = compara usuários; 'user' = filtrado num usuário só. */
    scope: 'team' | 'user'
    min: { seconds: number; user_name: string } | null
    avg_seconds: number | null
    max: { seconds: number; user_name: string } | null
  }
  secretary: {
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
  agenda: {
    start: string
    end: string
    counts: Record<BiAgendaKind, number>
    items: {
      kind: 'schedule' | 'event'
      type: BiAgendaKind
      id: number
      title: string
      detail: string | null
      place: string | null
      user_name: string | null
      local_at: string
      all_day: boolean
    }[]
  }
  proposals: {
    id: number
    deal_id: number | null
    status: string
    value: number | null
    date: string
    client: string | null
    property_name: string | null
    user_name: string | null
  }[]
  visits: {
    id: number
    deal_id: number | null
    client: string | null
    property_name: string | null
    local_at: string
    user_name: string | null
    deal_status: string | null
  }[]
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
  /** 0 lead · 1 atendido · 2 agendou · 3 visitou · 4 proposta · 5 venda */
  reached: number
  last_activity: { type: string; answered: boolean; at: string; description: string | null } | null
  first_transfer: { name: string | null; role: string | null } | null
  next_action: { kind: 'followup' | 'schedule' | 'event'; label: string | null; at: string; all_day: boolean } | null
}

export interface BiJourneyResponse {
  total: number
  withoutAction: number
  limit: number
  offset: number
  rows: BiJourneyRow[]
}

export interface BiPeriodQuery {
  from: string
  to: string
  timezone: string
  userId?: number
  /** Origem do cliente; 'unknown' para quem foi cadastrado sem origem. */
  origin?: string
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

// Modulos Contratos e Vendas removidos na V1 — workflow de aprovacao
// engessado (Juridico/Gestor/Aprovacao) saiu do produto. Voltam depois como
// pacotes opcionais ativaveis por conta.

export interface Deal {
  id: number
  client: string
  origin_date: string
  description?: string
  /** Snapshot original do lead (webhook Meta / form). Read-only na UI. */
  lead_data?: string | null
  client_phone?: string
  client_origin?: 'online_lead' | 'own_portfolio' | 'duty_shift' | 'referral' | 'street_client'
  purpose?: 'investment' | 'recreation' | 'both'
  deal_type?: 'purchase' | 'purchase_exchange' | 'exchange'
  gsv: string
  property_name?: string
  status: 'service' | 'visit_foreseen' | 'visit_done' | 'proposal' | 'contract' | 'sold' | 'discarded_no_profile' | 'discarded_no_interest' | 'discarded_competitor' | 'discarded_error'
  /** Funil ao qual o deal pertence (multi-pipeline). Default: funil 'Principal' da conta. */
  pipeline_id?: number | null
  /**
   * Quando o negócio entrou na etapa atual. Alimenta o "X dias nesta etapa"
   * no card do Kanban. NÃO é updated_at — esse muda a cada edição.
   */
  status_changed_at?: string | null
  /** Dono atual do Negócio. Muda quando alguém transfere pra outro corretor. */
  user_id?: number
}

/** Dados de Repasse agregados — quantos clientes mudaram de mão no período. */
export interface TransferStats {
  total: number
  /** Repassados POR o corretor filtrado. null quando o filtro está em "Todos". */
  sent: number | null
  /** Recebidos PELO corretor filtrado. null quando o filtro está em "Todos". */
  received: number | null
}

/** Uma linha do histórico de transferências de um Negócio. */
export interface DealTransfer {
  id: number
  from_user_name: string | null
  to_user_name: string | null
  performed_by_name: string | null
  note: string | null
  created_at: string
}

export interface Pipeline {
  id: number
  name: string
  color: string
  position: number
  is_default: boolean
  custom_config?: Record<string, any>
  created_at?: string
  updated_at?: string
}

export interface Client {
  id: number
  name: string
  email: string
  phone: string
  city: string
  address?: string
  origin?: 'online_lead' | 'own_portfolio' | 'duty_shift' | 'referral' | 'street_client'
}

export type AppointmentType = "chat" | "call" | "in_person" | "visit" | "schedule"
export type ScheduleAction = "meeting" | "visit" | "remote_presentation"

export interface Appointment {
  id: number
  client: string
  type: AppointmentType
  scheduled_datetime: string
  description?: string
  answered: boolean
  property_name?: string | null
  audio_url?: string | null
  deal_id?: number | null
  // Preenchido quando type='schedule': acao prevista (reuniao ou visita).
  schedule_action?: ScheduleAction | null
}

export interface ProductImage {
  id: number
  product_id: number
  image_url: string
  display_order: number
  is_thumbnail: boolean
  alt_text?: string
  created_at: string
  updated_at: string
}

export interface Product {
  id: number
  name: string
  price?: number
  type?: string
  category?: 'off-plan' | 'completed'
  description?: string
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
  images?: ProductImage[]
  thumbnail?: ProductImage
  has_thumbnail: boolean
  // Empreendimento (type='enterprise') pode ter unidades filhas. Cada unidade
  // e um Product normal cujo parent_product_id aponta pro empreendimento pai.
  parent_product_id?: number | null
  created_at?: string
  updated_at?: string
}

export type ProductStatus = 'available' | 'inactive' | 'sold'

// ---------------------------------------------------------------------------
// Módulo Agenda
// ---------------------------------------------------------------------------

export type CalendarEventStatus = 'scheduled' | 'completed' | 'cancelled'

export interface CalendarEvent {
  id: number
  user_id: number
  title: string
  description?: string | null
  location?: string | null
  start_at: string
  end_at?: string | null
  all_day: boolean
  color?: string | null
  client_id?: number | null
  deal_id?: number | null
  product_id?: number | null
  status: CalendarEventStatus
  /** true = colegas veem só "Ocupado"; null = anterior a essa escolha. */
  hide_title?: boolean | null
  created_at?: string
  updated_at?: string
}

export interface CalendarEventWithDetails extends CalendarEvent {
  user_name?: string
  client_name?: string | null
  deal_client?: string | null
  product_name?: string | null
}

export type AgendaItemKind = 'event' | 'followup' | 'google'

export interface AgendaItem {
  kind: AgendaItemKind
  id: number | string
  user_id: number
  user_name?: string | null
  title: string
  description?: string | null
  start_at: string
  end_at?: string | null
  all_day: boolean
  color?: string | null
  status: string
  client_name?: string | null
  deal_client?: string | null
  product_name?: string | null
  followup_next_action?: string | null
  location?: string | null
  html_link?: string | null
  /** Nome oculto pelo dono: só aparece "Ocupado". */
  masked?: boolean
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

export interface GoogleCalendarStatus {
  connected: boolean
  email?: string
  last_sync_at?: string | null
}

export interface SalesAgenda {
  id: number
  title: string
  product_name: string
  product_id?: number
  date: string
  status: "Ativa" | "Concluída" | "Cancelada"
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

export interface SalesAgendaCreateInput {
  title: string
  product_name: string
  product_id?: number
  status: "Ativa" | "Concluída" | "Cancelada"
}

export interface FollowUp {
  id: number
  appointment_id: number | null
  client_name: string
  next_action: string
  next_action_date: string
  completed: boolean
  completed_at?: string | null
  created_at?: string
  updated_at?: string
}

export interface FollowUpWithDetails extends FollowUp {
  appointment?: Appointment
  followup_status: 'open' | 'pending' | 'overdue'
}

export type ProposalStatus = 'pending' | 'accepted' | 'rejected' | 'counter_proposal' | 'expired'

export interface Proposal {
  id: number
  deal_id: number
  proposal_value: string | number
  payment_condition?: string | null
  proposal_date: string
  validity_date?: string | null
  status: ProposalStatus
  notes?: string | null
  // Campos financeiros (decimal/moeda em BRL):
  vgv?: string | number | null                  // Valor Geral de Vendas
  vgc?: string | number | null                  // Volume Geral de Comissão
  intermediation_rate?: string | number | null  // Taxa de Intermediação em % (ex: 6 = 6%)
  user_id?: number
  created_at?: string
  updated_at?: string
}

export interface ProposalWithDetails extends Proposal {
  deal_client?: string
  deal_property_name?: string | null
  deal_property_price?: string | number | null  // preço do imóvel vinculado (JOIN)
}

// ---------------------------------------------------------------------------
// Módulo Chat (WhatsApp)
// ---------------------------------------------------------------------------

export type WhatsAppSessionStatus = 'connected' | 'disconnected' | 'pending_setup' | 'invalid_credentials'

// Estado vindo do provedor (Baileys) durante o pareamento
export type WhatsAppProviderStatus =
  | 'idle'
  | 'pending_qr'
  | 'connecting'
  | 'connected'
  | 'disconnected'

export interface WhatsAppProviderState {
  status: WhatsAppProviderStatus
  qrCode?: string | null       // data URL PNG (presente quando status === 'pending_qr')
  phoneNumber?: string | null
  displayName?: string | null
}

export interface WhatsAppSession {
  id: number
  user_id: number
  phone_number: string
  display_name?: string | null
  status: WhatsAppSessionStatus
  connected_at?: string | null
  // Cloud API (Meta): campos do BYOK. access_token e app_secret são mascarados ("****") na resposta da API.
  provider?: 'baileys' | 'cloud_api'
  phone_number_id?: string | null
  access_token?: string | null
  app_secret?: string | null
  verify_token?: string | null
  business_account_id?: string | null
  created_at?: string
  updated_at?: string
}

export interface Conversation {
  id: number
  owner_user_id: number
  contact_phone: string
  contact_name?: string | null
  client_id?: number | null
  last_message_at?: string | null
  unread_count: number
  created_at?: string
  updated_at?: string
}

export interface ConversationWithDetails extends Conversation {
  client_name?: string | null
  owner_user_name?: string | null
  last_message_preview?: string | null
  last_message_direction?: 'inbound' | 'outbound' | null
  /** So no detalhe da conversa: contato tem ao menos 1 negócio na conta */
  has_deal?: boolean
  /**
   * Os negócios em funil deste contato. Só no detalhe da conversa — existe
   * pra tela poder AGIR sobre o negócio (excluir), não só mostrar o selo.
   */
  deals?: ConversationDeal[]
}

export interface ConversationDeal {
  id: number
  client: string
  status: string
  gsv: string | null
}

/** O que some junto quando um Negócio é apagado (GET /deals/:id/delete-impact). */
export interface DealDeleteImpact {
  propostas: number
  vendas: number
  contratos: number
  etiquetas: number
  atendimentos: number
  eventosAgenda: number
}

// ---------------------------------------------------------------------------
// Módulo Leads
// ---------------------------------------------------------------------------

export type LeadSourceType = 'meta' | 'webhook_generic' | 'manual'
export type LeadSourceStatus = 'active' | 'paused'
export type LeadStatus = 'novo' | 'aceito' | 'descartado'

export interface LeadSource {
  id: number
  name: string
  type: LeadSourceType
  config?: Record<string, any> | null
  webhook_token: string
  status: LeadSourceStatus
  last_lead_at?: string | null
  created_at?: string
  updated_at?: string
}

/**
 * Estado da conexão Facebook/Instagram Lead Ads (App BRM central).
 * `configured_on_server` é false quando falta META_APP_ID/META_APP_SECRET no
 * backend — a UI avisa o admin em vez de mostrar um botão que não funciona.
 */
export interface MetaConnectionStatus {
  connected: boolean
  awaiting_page_choice: boolean
  page_id?: string | null
  page_name?: string | null
  status?: 'active' | 'paused'
  last_lead_at?: string | null
  configured_on_server: boolean
}

export interface MetaPageOption {
  id: string
  name: string
}

export interface Lead {
  id: number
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
  accepted_at?: string | null
  notes?: string | null
  received_at?: string
  created_at?: string
  updated_at?: string
}

export interface LeadWithDetails extends Lead {
  source_name?: string | null
  source_type?: LeadSourceType | null
  accepted_by_user_name?: string | null
  client_name?: string | null
}

export type MessageDirection = 'inbound' | 'outbound'
export type MessageStatus = 'sent' | 'delivered' | 'read' | 'failed' | 'received'

export interface Message {
  id: number
  conversation_id: number
  direction: MessageDirection
  content: string
  media_url?: string | null
  status: MessageStatus
  provider_message_id?: string | null
  /**
   * Tipo semântico da mensagem. As três variantes `call_*` fazem a conversa
   * desenhar o card de ligação em vez de um balão de texto.
   */
  media_type?: MessageMediaType | null
  /** Duração da ligação atendida, em segundos. Null no histórico antigo. */
  call_duration_sec?: number | null
  sent_at?: string
  created_at?: string
}

export type MessageMediaType =
  | 'image'
  | 'audio'
  | 'video'
  | 'document'
  | 'call_missed'
  | 'call_short'
  | 'call_answered'

/**
 * Ligações de um dia. Feitas e recebidas vêm separadas de propósito: ligação
 * feita é esforço do corretor, recebida é demanda do cliente.
 */
export interface CallsByDay {
  date: string
  feitas: number
  recebidas: number
  /** Subconjunto: as que foram atendidas de fato (mais de 2 segundos). */
  atendidas: number
}

/** As três variantes que representam uma ligação de WhatsApp. */
export const CALL_MEDIA_TYPES: MessageMediaType[] = [
  'call_missed',
  'call_short',
  'call_answered',
]

export interface ApiResponse<T> {
  data: T[]
  total: number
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
  // Conversas não respondidas + ligações não atendidas
  pendingChatAndCalls: number
  // Leads aguardando triagem (status='novo')
  newLeads: number
}

export interface AppointmentAnalytics {
  date: string
  answered: number
  not_answered: number
}

export interface AppointmentAnalyticsByType {
  [appointmentType: string]: AppointmentAnalytics[]
}

export interface DealFunnelStage {
  status: string
  count: number
}

// API service methods
export const api = {
  // Users
  users: {
    list: async (): Promise<{ id: number; name: string; email: string }[]> => {
      const result = await apiClient.get<{ success: boolean; users: { id: number; name: string; email: string }[] }>('/auth/users')
      return result.users || []
    },
  },

  // Dashboard
  dashboard: {
    getStats: async (): Promise<DashboardStats> => {
      return apiClient.get<DashboardStats>('/dashboard/stats')
    },
  },

  // Painel de Gestão (BI)
  bi: {
    getOverview: async (params: BiPeriodQuery): Promise<BiOverview> => {
      const search = new URLSearchParams({ from: params.from, to: params.to, timezone: params.timezone })
      if (params.userId != null) search.append('userId', String(params.userId))
      if (params.origin) search.append('origin', params.origin)
      return apiClient.get<BiOverview>(`/bi/overview?${search.toString()}`)
    },
    getJourney: async (
      params: BiPeriodQuery & { filter?: 'all' | 'no_action'; search?: string; limit?: number; offset?: number }
    ): Promise<BiJourneyResponse> => {
      const search = new URLSearchParams({ from: params.from, to: params.to, timezone: params.timezone })
      if (params.userId != null) search.append('userId', String(params.userId))
      if (params.origin) search.append('origin', params.origin)
      if (params.filter === 'no_action') search.append('filter', 'no_action')
      if (params.search) search.append('search', params.search)
      if (params.limit != null) search.append('limit', String(params.limit))
      if (params.offset != null) search.append('offset', String(params.offset))
      return apiClient.get<BiJourneyResponse>(`/bi/journey?${search.toString()}`)
    },
  },

  // Deals
  deals: {
    getAll: async (filters?: { search?: string; status?: string; sortBy?: string; sortOrder?: "asc" | "desc"; pipelineId?: number }): Promise<ApiResponse<Deal>> => {
      const params = new URLSearchParams()
      if (filters?.search) params.append('search', filters.search)
      if (filters?.status) params.append('status', filters.status)
      if (filters?.sortBy) params.append('sortBy', filters.sortBy)
      if (filters?.sortOrder) params.append('sortOrder', filters.sortOrder)
      if (filters?.pipelineId != null) params.append('pipelineId', String(filters.pipelineId))

      const query = params.toString()
      return apiClient.get<ApiResponse<Deal>>(`/deals${query ? `?${query}` : ''}`)
    },

    create: async (data: Omit<Deal, "id">): Promise<Deal> => {
      return apiClient.post<Deal>('/deals', data)
    },

    update: async (id: number, data: Partial<Deal>): Promise<Deal> => {
      return apiClient.put<Deal>(`/deals/${id}`, data)
    },

    /**
     * O que será destruído se o Negócio for apagado. A tela chama ANTES de
     * abrir a confirmação — o DELETE cascateia em propostas, vendas e
     * contratos, então a confirmação precisa dizer o estrago.
     */
    getDeleteImpact: async (id: number): Promise<DealDeleteImpact> => {
      return apiClient.get<DealDeleteImpact>(`/deals/${id}/delete-impact`)
    },

    delete: async (id: number): Promise<{ success: boolean }> => {
      return apiClient.delete<{ success: boolean }>(`/deals/${id}`)
    },

    /**
     * Transfere o Negócio pra outra pessoa da equipe (fluxo SDR → corretor).
     * O backend grava o histórico e decide quem tem permissão.
     */
    transfer: async (id: number, toUserId: number, note?: string): Promise<{ data: Deal }> => {
      return apiClient.post<{ data: Deal }>(`/deals/${id}/transfer`, {
        to_user_id: toUserId,
        note: note ?? null,
      })
    },

    getTransfers: async (id: number): Promise<{ data: DealTransfer[] }> => {
      return apiClient.get<{ data: DealTransfer[] }>(`/deals/${id}/transfers`)
    },

    /**
     * Dados de Repasse do BI. `sent`/`received` só vêm preenchidos quando há
     * um corretor filtrado — sem filtro são null (ver getTransferStats).
     */
    getTransferStats: async (params?: {
      from?: string
      to?: string
      timezone?: string
      userId?: number
    }): Promise<TransferStats> => {
      const qs = new URLSearchParams()
      if (params?.from) qs.append('from', params.from)
      if (params?.to) qs.append('to', params.to)
      if (params?.timezone) qs.append('timezone', params.timezone)
      if (params?.userId != null) qs.append('userId', String(params.userId))
      const query = qs.toString()
      return apiClient.get<TransferStats>(`/deals/analytics/transfers${query ? `?${query}` : ''}`)
    },

    getWithoutFollowUps: async (): Promise<ApiResponse<Deal>> => {
      return apiClient.get<ApiResponse<Deal>>('/deals/without-followups')
    },

    getFunnel: async (params?: {
      from?: string
      to?: string
      timezone?: string
      dateField?: 'origin_date' | 'created_at'
      /** Filtro por corretor. Omitido = conta inteira. */
      userId?: number
    }): Promise<{ data: DealFunnelStage[] }> => {
      const search = new URLSearchParams()
      if (params?.from) search.append('from', params.from)
      if (params?.to) search.append('to', params.to)
      if (params?.timezone) search.append('timezone', params.timezone)
      if (params?.dateField) search.append('dateField', params.dateField)
      if (params?.userId != null) search.append('userId', String(params.userId))
      const query = search.toString()
      return apiClient.get<{ data: DealFunnelStage[] }>(`/deals/analytics/funnel${query ? `?${query}` : ''}`)
    },

    /**
     * Cadência: quais Negócios do usuário estão "em atraso" de tentativas
     * (tentativas < dias em carteira, dentro dos 8 primeiros dias, Lead, sem
     * atendimento realizado). Usado pelo badge no Kanban.
     */
    getCadence: async (): Promise<{
      data: Array<{ deal_id: number; attempts: number; days_in_wallet: number }>
    }> => {
      return apiClient.get('/deals/analytics/cadence')
    },

    /**
     * Performance dos Negócios agregados por origem do cliente. Usado pelo
     * radar chart no BI (Business Intelligence).
     */
    getPerformanceByOrigin: async (params?: {
      /** Filtro por corretor. Omitido = conta inteira. */
      userId?: number
    }): Promise<{
      data: Array<{
        origin: string
        service_count: number
        visit_count: number
        proposal_count: number
        sale_count: number
      }>
    }> => {
      const search = new URLSearchParams()
      if (params?.userId != null) search.append('userId', String(params.userId))
      const query = search.toString()
      return apiClient.get(`/deals/analytics/by-origin${query ? `?${query}` : ''}`)
    },
  },

  // Clients
  clients: {
    getAll: async (filters?: { search?: string; sortBy?: string; sortOrder?: "asc" | "desc" }): Promise<ApiResponse<Client>> => {
      const params = new URLSearchParams()
      if (filters?.search) params.append('search', filters.search)
      if (filters?.sortBy) params.append('sortBy', filters.sortBy)
      if (filters?.sortOrder) params.append('sortOrder', filters.sortOrder)
      
      const query = params.toString()
      return apiClient.get<ApiResponse<Client>>(`/clients${query ? `?${query}` : ''}`)
    },

    create: async (data: Omit<Client, "id">): Promise<Client> => {
      return apiClient.post<Client>('/clients', data)
    },

    update: async (id: number, data: Partial<Client>): Promise<Client> => {
      return apiClient.put<Client>(`/clients/${id}`, data)
    },

    delete: async (id: number): Promise<{ success: boolean }> => {
      return apiClient.delete<{ success: boolean }>(`/clients/${id}`)
    },
  },

  // Products
  products: {
    getAll: async (filters?: {
      search?: string
      type?: string
      category?: string
      sortBy?: string
      sortOrder?: "asc" | "desc"
      /**
       * null -> so pais/standalone (sem parent); numero -> so unidades do
       * empreendimento com aquele id; undefined -> todos (comportamento legado).
       */
      parentProductId?: number | null
    }): Promise<ApiResponse<Product>> => {
      const params = new URLSearchParams()
      if (filters?.search) params.append('search', filters.search)
      if (filters?.type) params.append('type', filters.type)
      if (filters?.category) params.append('category', filters.category)
      if (filters?.sortBy) params.append('sortBy', filters.sortBy)
      if (filters?.sortOrder) params.append('sortOrder', filters.sortOrder)
      if (filters?.parentProductId !== undefined) {
        params.append('parentProductId', filters.parentProductId === null ? 'null' : String(filters.parentProductId))
      }

      const query = params.toString()
      return apiClient.get<ApiResponse<Product>>(`/products${query ? `?${query}` : ''}`)
    },

    create: async (data: Omit<Product, "id">): Promise<Product> => {
      return apiClient.post<Product>('/products', data)
    },

    update: async (id: number, data: Partial<Product>): Promise<Product> => {
      return apiClient.put<Product>(`/products/${id}`, data)
    },

    delete: async (id: number): Promise<{ success: boolean }> => {
      return apiClient.delete<{ success: boolean }>(`/products/${id}`)
    },

    // Toggle dedicado pra visibilidade na Vitrine, sem precisar enviar o
    // produto inteiro no PUT (que falha porque a rota PUT exige campos NOT NULL).
    setAvailability: async (id: number, available: boolean): Promise<Product> => {
      return apiClient.patch<Product>(`/products/${id}/availability`, { available_for_sale: available })
    },

    // Multiple images management methods
    getImages: async (id: number): Promise<{ images: ProductImage[] }> => {
      return apiClient.get<{ images: ProductImage[] }>(`/products/${id}/images`)
    },

    uploadImage: async (id: number, imageFile: File, altText?: string): Promise<{ success: boolean; image: ProductImage; message: string }> => {
      const formData = new FormData()
      formData.append('image', imageFile)
      if (altText) {
        formData.append('alt_text', altText)
      }
      
      const response = await fetch(`/api/products/${id}/images`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('auth-token')}`
        },
        body: formData
      })

      if (!response.ok) {
        if (response.status === 401) {
          localStorage.removeItem('auth-token')
          localStorage.removeItem('auth-user')
          window.location.href = '/'
          throw new Error('Authentication required')
        }
        
        const errorData = await response.json().catch(() => ({ error: 'Unknown error' }))
        throw new Error(errorData.error || `HTTP ${response.status}`)
      }

      return response.json()
    },

    uploadMultipleImages: async (id: number, imageFiles: File[]): Promise<{ success: boolean; uploaded: number; total: number; images: ProductImage[]; errors: any[]; message: string }> => {
      const formData = new FormData()
      
      // Append all files with the same field name that multer expects
      imageFiles.forEach((file) => {
        formData.append('images', file)
      })
      
      const response = await fetch(`/api/products/${id}/images/bulk`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('auth-token')}`
        },
        body: formData
      })

      if (!response.ok) {
        if (response.status === 401) {
          localStorage.removeItem('auth-token')
          localStorage.removeItem('auth-user')
          window.location.href = '/'
          throw new Error('Authentication required')
        }
        
        const errorData = await response.json().catch(() => ({ error: 'Unknown error' }))
        throw new Error(errorData.error || `HTTP ${response.status}`)
      }

      return response.json()
    },

    getImageUrl: (id: number, imageId: number): string => {
      return `/api/products/${id}/images/${imageId}`
    },

    // Cache-busting: como a URL do thumbnail é fixa por produto, sem `version`
    // o navegador serve a versão antiga até o cache expirar (24h por padrão).
    // Passe `updated_at` do produto para forçar o navegador a buscar a foto
    // nova sempre que ele for atualizado.
    getThumbnailUrl: (id: number, version?: string | null): string => {
      const v = version ? `?v=${encodeURIComponent(version)}` : ''
      return `/api/products/${id}/thumbnail${v}`
    },

    updateImage: async (id: number, imageId: number, updates: { is_thumbnail?: boolean; display_order?: number; alt_text?: string }): Promise<{ success: boolean; image: ProductImage; message: string }> => {
      return apiClient.put<{ success: boolean; image: ProductImage; message: string }>(`/products/${id}/images/${imageId}`, updates)
    },

    deleteImage: async (id: number, imageId: number): Promise<{ success: boolean; message: string }> => {
      return apiClient.delete<{ success: boolean; message: string }>(`/products/${id}/images/${imageId}`)
    },
  },

  // Appointments
  appointments: {
    getAll: async (filters?: {
      search?: string
      type?: string
      sortBy?: string
      sortOrder?: "asc" | "desc"
      dealId?: number
    }): Promise<ApiResponse<Appointment>> => {
      const params = new URLSearchParams()
      if (filters?.search) params.append('search', filters.search)
      if (filters?.type) params.append('type', filters.type)
      if (filters?.sortBy) params.append('sortBy', filters.sortBy)
      if (filters?.sortOrder) params.append('sortOrder', filters.sortOrder)
      if (filters?.dealId) params.append('dealId', String(filters.dealId))

      const query = params.toString()
      return apiClient.get<ApiResponse<Appointment>>(`/appointments${query ? `?${query}` : ''}`)
    },

    /**
     * Upload de áudio gravado pelo corretor. Devolve a URL relativa que
     * pode ser passada como `audio_url` ao criar/editar um Atendimento.
     * Não usa apiClient.post porque precisa enviar FormData.
     */
    uploadAudio: async (audioBlob: Blob, filename?: string): Promise<{ data: { url: string; filename: string; size: number; mime_type: string } }> => {
      const form = new FormData()
      form.append('audio', audioBlob, filename || 'audio.webm')
      const token = localStorage.getItem('auth-token')
      const res = await fetch('/api/appointments/upload-audio', {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body.error || `HTTP ${res.status}`)
      }
      return res.json()
    },

    getAnalyticsLast7Days: async (timezone?: string): Promise<{ data: AppointmentAnalytics[] }> => {
      const params = new URLSearchParams()
      if (timezone) params.append('timezone', timezone)
      const query = params.toString()
      return apiClient.get<{ data: AppointmentAnalytics[] }>(`/appointments/analytics/last-7-days${query ? `?${query}` : ''}`)
    },

    getAnalyticsByTypeLast7Days: async (timezone?: string): Promise<{ data: AppointmentAnalyticsByType }> => {
      const params = new URLSearchParams()
      if (timezone) params.append('timezone', timezone)
      const query = params.toString()
      return apiClient.get<{ data: AppointmentAnalyticsByType }>(`/appointments/analytics/by-type/last-7-days${query ? `?${query}` : ''}`)
    },

    getAnalyticsByDateRange: async (input: {
      from: string
      to: string
      timezone?: string
      dateField?: 'scheduled_datetime' | 'created_at'
      /** Filtro por corretor. Omitido = conta inteira. */
      userId?: number
    }): Promise<{ data: AppointmentAnalytics[] }> => {
      const params = new URLSearchParams()
      params.append('from', input.from)
      params.append('to', input.to)
      if (input.timezone) params.append('timezone', input.timezone)
      if (input.dateField) params.append('dateField', input.dateField)
      if (input.userId != null) params.append('userId', String(input.userId))
      return apiClient.get<{ data: AppointmentAnalytics[] }>(`/appointments/analytics/by-date-range?${params.toString()}`)
    },

    getAnalyticsByTypeByDateRange: async (input: {
      from: string
      to: string
      timezone?: string
      dateField?: 'scheduled_datetime' | 'created_at'
      /** Filtro por corretor. Omitido = conta inteira. */
      userId?: number
    }): Promise<{ data: AppointmentAnalyticsByType }> => {
      const params = new URLSearchParams()
      params.append('from', input.from)
      params.append('to', input.to)
      if (input.timezone) params.append('timezone', input.timezone)
      if (input.dateField) params.append('dateField', input.dateField)
      if (input.userId != null) params.append('userId', String(input.userId))
      return apiClient.get<{ data: AppointmentAnalyticsByType }>(`/appointments/analytics/by-type/by-date-range?${params.toString()}`)
    },

    create: async (data: Omit<Appointment, "id">): Promise<Appointment> => {
      return apiClient.post<Appointment>('/appointments', data)
    },

    update: async (id: number, data: Partial<Appointment>): Promise<Appointment> => {
      return apiClient.put<Appointment>(`/appointments/${id}`, data)
    },

    delete: async (id: number): Promise<{ success: boolean }> => {
      return apiClient.delete<{ success: boolean }>(`/appointments/${id}`)
    },
  },

  // Sales Agenda
  salesAgenda: {
    getAll: async (filters?: { search?: string; status?: string; sortBy?: string; sortOrder?: "asc" | "desc" }): Promise<ApiResponse<SalesAgenda>> => {
      const params = new URLSearchParams()
      if (filters?.search) params.append('search', filters.search)
      if (filters?.status) params.append('status', filters.status)
      if (filters?.sortBy) params.append('sortBy', filters.sortBy)
      if (filters?.sortOrder) params.append('sortOrder', filters.sortOrder)

      const query = params.toString()
      return apiClient.get<ApiResponse<SalesAgenda>>(`/sales-agenda${query ? `?${query}` : ''}`)
    },

    create: async (data: Omit<SalesAgenda, "id">): Promise<SalesAgenda> => {
      return apiClient.post<SalesAgenda>('/sales-agenda', data)
    },

    update: async (id: number, data: Partial<SalesAgenda>): Promise<SalesAgenda> => {
      return apiClient.put<SalesAgenda>(`/sales-agenda/${id}`, data)
    },

    delete: async (id: number): Promise<{ success: boolean }> => {
      return apiClient.delete<{ success: boolean }>(`/sales-agenda/${id}`)
    },
  },

  // Follow-ups
  followUps: {
    getAll: async (filters?: {
      search?: string
      sortBy?: string
      sortOrder?: "asc" | "desc"
      dealId?: number
    }): Promise<ApiResponse<FollowUpWithDetails>> => {
      const params = new URLSearchParams()
      if (filters?.search) params.append('search', filters.search)
      if (filters?.sortBy) params.append('sortBy', filters.sortBy)
      if (filters?.sortOrder) params.append('sortOrder', filters.sortOrder)
      if (filters?.dealId != null) params.append('dealId', String(filters.dealId))

      const query = params.toString()
      return apiClient.get<ApiResponse<FollowUpWithDetails>>(`/follow-ups${query ? `?${query}` : ''}`)
    },

    getById: async (id: number): Promise<FollowUpWithDetails> => {
      return apiClient.get<FollowUpWithDetails>(`/follow-ups/${id}`)
    },

    getByAppointmentId: async (appointmentId: number): Promise<ApiResponse<FollowUp>> => {
      return apiClient.get<ApiResponse<FollowUp>>(`/follow-ups/appointment/${appointmentId}`)
    },

    getStats: async (): Promise<{ data: { open: number; pending: number; overdue: number } }> => {
      return apiClient.get<{ data: { open: number; pending: number; overdue: number } }>('/follow-ups/stats')
    },

    create: async (data: Omit<FollowUp, "id" | "created_at" | "updated_at" | "completed_at">): Promise<FollowUp> => {
      return apiClient.post<FollowUp>('/follow-ups', data)
    },

    update: async (id: number, data: Partial<Omit<FollowUp, "id" | "created_at" | "updated_at">>): Promise<FollowUp> => {
      return apiClient.put<FollowUp>(`/follow-ups/${id}`, data)
    },

    markAsCompleted: async (id: number): Promise<FollowUp> => {
      return apiClient.request<FollowUp>(`/follow-ups/${id}/complete`, {
        method: 'PATCH'
      })
    },

    delete: async (id: number): Promise<{ success: boolean }> => {
      return apiClient.delete<{ success: boolean }>(`/follow-ups/${id}`)
    },
  },

  // Proposals
  proposals: {
    getAll: async (filters?: {
      search?: string
      status?: string
      sortBy?: string
      sortOrder?: 'asc' | 'desc'
      createdFrom?: string
      createdTo?: string
    }): Promise<ApiResponse<ProposalWithDetails>> => {
      const params = new URLSearchParams()
      if (filters?.search) params.append('search', filters.search)
      if (filters?.status) params.append('status', filters.status)
      if (filters?.sortBy) params.append('sortBy', filters.sortBy)
      if (filters?.sortOrder) params.append('sortOrder', filters.sortOrder)
      if (filters?.createdFrom) params.append('createdFrom', filters.createdFrom)
      if (filters?.createdTo) params.append('createdTo', filters.createdTo)
      const query = params.toString()
      return apiClient.get<ApiResponse<ProposalWithDetails>>(`/proposals${query ? `?${query}` : ''}`)
    },

    getById: async (id: number): Promise<ProposalWithDetails> => {
      return apiClient.get<ProposalWithDetails>(`/proposals/${id}`)
    },

    create: async (data: Omit<Proposal, 'id' | 'user_id' | 'created_at' | 'updated_at'>): Promise<Proposal> => {
      return apiClient.post<Proposal>('/proposals', data)
    },

    update: async (id: number, data: Partial<Omit<Proposal, 'id' | 'user_id' | 'created_at' | 'updated_at'>>): Promise<Proposal> => {
      return apiClient.put<Proposal>(`/proposals/${id}`, data)
    },

    delete: async (id: number): Promise<{ success: boolean }> => {
      return apiClient.delete<{ success: boolean }>(`/proposals/${id}`)
    },
  },

  // Agenda — compromissos manuais + follow-ups em aberto
  calendar: {
    getAgenda: async (filters?: {
      from?: string
      to?: string
      viewAll?: boolean
    }): Promise<ApiResponse<AgendaItem>> => {
      const params = new URLSearchParams()
      if (filters?.from) params.append('from', filters.from)
      if (filters?.to) params.append('to', filters.to)
      if (filters?.viewAll) params.append('viewAll', '1')
      const q = params.toString()
      return apiClient.get<ApiResponse<AgendaItem>>(`/calendar/agenda${q ? `?${q}` : ''}`)
    },
    /** Horários ocupados dos colegas num dia (yyyy-MM-dd). */
    getAvailability: async (date: string, timezone: string): Promise<{ data: UserAvailability[] }> => {
      const params = new URLSearchParams({ date, timezone })
      return apiClient.get<{ data: UserAvailability[] }>(`/calendar/availability?${params}`)
    },
    listEvents: async (filters?: { from?: string; to?: string; viewAll?: boolean }): Promise<ApiResponse<CalendarEventWithDetails>> => {
      const params = new URLSearchParams()
      if (filters?.from) params.append('from', filters.from)
      if (filters?.to) params.append('to', filters.to)
      if (filters?.viewAll) params.append('viewAll', '1')
      const q = params.toString()
      return apiClient.get<ApiResponse<CalendarEventWithDetails>>(`/calendar/events${q ? `?${q}` : ''}`)
    },
    getEvent: async (id: number): Promise<{ data: CalendarEventWithDetails }> => {
      return apiClient.get<{ data: CalendarEventWithDetails }>(`/calendar/events/${id}`)
    },
    createEvent: async (input: Partial<CalendarEvent>): Promise<{ data: CalendarEvent }> => {
      return apiClient.post<{ data: CalendarEvent }>('/calendar/events', input)
    },
    updateEvent: async (id: number, input: Partial<CalendarEvent>): Promise<{ data: CalendarEvent }> => {
      return apiClient.put<{ data: CalendarEvent }>(`/calendar/events/${id}`, input)
    },
    deleteEvent: async (id: number): Promise<{ success: boolean }> => {
      return apiClient.delete<{ success: boolean }>(`/calendar/events/${id}`)
    },
  },

  // Gestão de usuários + permissões (admin only, endpoints /api/user-mgmt/*)
  userMgmt: {
    listUsers: async (): Promise<{ data: ManagedUser[] }> => {
      return apiClient.get<{ data: ManagedUser[] }>('/user-mgmt/users')
    },
    createUser: async (input: {
      name: string
      email: string
      password: string
      role: ManagedUserRole
    }): Promise<{ data: ManagedUser }> => {
      return apiClient.post<{ data: ManagedUser }>('/user-mgmt/users', input)
    },
    updateUser: async (
      id: number,
      input: Partial<{
        name: string
        email: string
        role: ManagedUserRole
        active: boolean
        monthly_goal: number | null
        monthly_goal_schedules: number | null
        monthly_goal_visits: number | null
      }>
    ): Promise<{ data: ManagedUser }> => {
      return apiClient.put<{ data: ManagedUser }>(`/user-mgmt/users/${id}`, input)
    },

    /**
     * Metas mensais somadas, por métrica, pro gráfico do BI. Sem userId =
     * equipe ativa da conta. Ao contrário do resto deste bloco, NÃO é
     * admin-only: quem abre o BI precisa dos números.
     */
    getGoalTotal: async (params?: { userId?: number }): Promise<MonthlyGoals> => {
      const search = new URLSearchParams()
      if (params?.userId != null) search.append('userId', String(params.userId))
      const query = search.toString()
      return apiClient.get<MonthlyGoals>(`/user-mgmt/goal-total${query ? `?${query}` : ''}`)
    },
    resetPassword: async (id: number, newPassword: string): Promise<{ success: boolean }> => {
      return apiClient.post<{ success: boolean }>(`/user-mgmt/users/${id}/reset-password`, {
        new_password: newPassword,
      })
    },
    getPermissionsMatrix: async (): Promise<{ data: PermissionsMatrix }> => {
      return apiClient.get<{ data: PermissionsMatrix }>('/user-mgmt/permissions/matrix')
    },
    savePermissionsMatrix: async (
      updates: { role: ManagedUserRole; permission_id: number; allowed: boolean }[]
    ): Promise<{ success: boolean; count: number }> => {
      return apiClient.put<{ success: boolean; count: number }>('/user-mgmt/permissions/matrix', {
        updates,
      })
    },
    getUserPermissions: async (userId: number): Promise<{ data: UserPermissionsView }> => {
      return apiClient.get<{ data: UserPermissionsView }>(`/user-mgmt/users/${userId}/permissions`)
    },
    saveUserPermissions: async (
      userId: number,
      updates: { permission_id: number; allowed: boolean | null }[]
    ): Promise<{ success: boolean; count: number }> => {
      return apiClient.put<{ success: boolean; count: number }>(
        `/user-mgmt/users/${userId}/permissions`,
        { updates }
      )
    },
  },

  // Accounts / Multi-tenancy — a account do user logado + super-admin CRUD.
  accounts: {
    getMe: async (): Promise<{ data: Account }> => {
      return apiClient.get('/accounts/me')
    },
    updateMyConfig: async (custom_config: AccountCustomConfigLike): Promise<{ data: Account }> => {
      return apiClient.patch('/accounts/me/config', { custom_config })
    },
    // Super-admin (só o admin da account #1 BRM Demo consegue)
    list: async (): Promise<{ data: Account[] }> => {
      return apiClient.get('/accounts')
    },
    provision: async (input: {
      account_name: string
      plan?: 'trial' | 'basic' | 'pro' | 'enterprise'
      admin_name: string
      admin_email: string
    }): Promise<{ data: { account: Account; admin_user: { id: number; email: string; name: string }; email_sent: boolean } }> => {
      return apiClient.post('/accounts', input)
    },
    resendSetup: async (userId: number): Promise<{ data: { email_sent: boolean } }> => {
      return apiClient.post('/accounts/resend-setup', { user_id: userId })
    },
    update: async (
      id: number,
      input: Partial<{ name: string; plan: 'trial' | 'basic' | 'pro' | 'enterprise'; is_active: boolean }>
    ): Promise<{ data: Account }> => {
      return apiClient.patch(`/accounts/${id}`, input)
    },
    delete: async (id: number): Promise<{ data: { deleted: boolean } }> => {
      return apiClient.delete(`/accounts/${id}`)
    },
    getSiteApiKey: async (): Promise<{ data: { api_key: string | null; generated_at: string | null } }> => {
      return apiClient.get('/accounts/me/site-api-key')
    },
    generateSiteApiKey: async (): Promise<{ data: { api_key: string; generated_at: string } }> => {
      return apiClient.post('/accounts/me/site-api-key', {})
    },
  },

  // Catalogo de modulos vendaveis — super-admin CRUD + LP consome via publicList()
  modules: {
    list: async (): Promise<{ data: Module[] }> => apiClient.get('/modules'),
    create: async (input: ModulePayload): Promise<{ data: Module }> => apiClient.post('/modules', input),
    update: async (id: number, input: Partial<ModulePayload>): Promise<{ data: Module }> => apiClient.patch(`/modules/${id}`, input),
    delete: async (id: number): Promise<{ data: { success: boolean } }> => apiClient.delete(`/modules/${id}`),
    // Publico (sem auth) — consumido pela LP pra renderizar "monte seu plano"
    publicList: async (): Promise<{ data: Module[] }> => apiClient.get('/public/modules'),
  },

  // Cupons de desconto — super-admin CRUD + LP validate público
  coupons: {
    list: async (): Promise<{ data: Coupon[] }> => apiClient.get('/coupons'),
    create: async (input: CouponPayload): Promise<{ data: Coupon }> => apiClient.post('/coupons', input),
    update: async (id: number, input: Partial<CouponPayload>): Promise<{ data: Coupon }> => apiClient.patch(`/coupons/${id}`, input),
    delete: async (id: number): Promise<{ data: { success: boolean } }> => apiClient.delete(`/coupons/${id}`),
    // Endpoint público (sem auth) — sua LP consome
    validate: async (code: string, plan?: string): Promise<{
      valid: boolean
      error?: string
      coupon?: { code: string; discount_type: 'percent' | 'fixed_brl'; discount_value: number; description?: string | null }
      discount_display?: string
    }> => apiClient.post('/coupons/validate', { code, plan }),
  },

  // Esteira de Leads — CRUD (admin/gerente).
  leadPipelines: {
    list: async (): Promise<{ data: LeadPipeline[] }> => {
      return apiClient.get('/lead-pipelines')
    },
    get: async (id: number): Promise<{ data: LeadPipeline }> => {
      return apiClient.get(`/lead-pipelines/${id}`)
    },
    create: async (input: LeadPipelinePayload): Promise<{ data: LeadPipeline }> => {
      return apiClient.post('/lead-pipelines', input)
    },
    update: async (id: number, input: LeadPipelinePayload): Promise<{ data: LeadPipeline }> => {
      return apiClient.put(`/lead-pipelines/${id}`, input)
    },
    delete: async (id: number): Promise<{ data: { success: boolean } }> => {
      return apiClient.delete(`/lead-pipelines/${id}`)
    },
  },

  // IA de Pre-Atendimento — config do agente por account.
  aiAgentConfig: {
    get: async (): Promise<{ data: AiAgentConfig | null }> =>
      apiClient.get('/ai-agent-config'),
    bootstrap: async (): Promise<{ data: AiAgentConfig }> =>
      apiClient.post('/ai-agent-config/bootstrap', {}),
    update: async (patch: AiAgentConfigPatch): Promise<{ data: AiAgentConfig }> =>
      apiClient.patch('/ai-agent-config', patch),
    toggle: async (enabled: boolean): Promise<{ data: { enabled: boolean } }> =>
      apiClient.post('/ai-agent-config/toggle', { enabled }),
  },

  // Google Calendar — integração unidirecional Google → BRM (read-only)
  googleCalendar: {
    getStatus: async (): Promise<{ data: GoogleCalendarStatus }> => {
      return apiClient.get<{ data: GoogleCalendarStatus }>('/google-calendar/status')
    },
    getAuthUrl: async (): Promise<{ data: { url: string } }> => {
      return apiClient.get<{ data: { url: string } }>('/google-calendar/auth-url')
    },
    disconnect: async (): Promise<{ success: boolean }> => {
      return apiClient.delete<{ success: boolean }>('/google-calendar/disconnect')
    },
  },

  // WhatsApp — sessão (vínculo entre usuário do BRM e número WhatsApp)
  whatsapp: {
    getBaileysDebug: async (): Promise<{ data: { session_in_memory: boolean; status: string; socket_alive: boolean; events: Array<{ at: string; event: string; detail?: string }> } }> => {
      return apiClient.get('/whatsapp/baileys-debug')
    },
    getContactPhoto: async (phone: string): Promise<{ data: { url: string | null } }> => {
      return apiClient.get(`/whatsapp/contact-photo?phone=${encodeURIComponent(phone)}`)
    },
    getPresence: async (phone: string): Promise<{ data: { state: string; lastSeen?: number } }> => {
      return apiClient.get(`/whatsapp/presence?phone=${encodeURIComponent(phone)}`)
    },
    getSession: async (): Promise<{ data: WhatsAppSession | null; debug?: { socket_alive?: boolean; runtime_status?: string | null; provider?: string | null } }> => {
      return apiClient.get<{ data: WhatsAppSession | null; debug?: any }>('/whatsapp/session')
    },
    connect: async (input: { phone_number: string; display_name?: string | null }): Promise<{ data: WhatsAppSession }> => {
      return apiClient.post<{ data: WhatsAppSession }>('/whatsapp/session', input)
    },
    disconnect: async (): Promise<{ success: boolean }> => {
      return apiClient.delete<{ success: boolean }>('/whatsapp/session')
    },
    // Pareamento via QR Code (Baileys)
    start: async (): Promise<{ data: WhatsAppProviderState }> => {
      return apiClient.post<{ data: WhatsAppProviderState }>('/whatsapp/start', {})
    },
    getState: async (): Promise<{ data: WhatsAppProviderState }> => {
      return apiClient.get<{ data: WhatsAppProviderState }>('/whatsapp/state')
    },

    // Conexão via WhatsApp Cloud API (Meta oficial) — BYOK
    cloudApiConnect: async (input: {
      phone_number: string
      display_name?: string | null
      phone_number_id: string
      access_token: string
      app_secret: string
      verify_token: string
      business_account_id?: string | null
    }): Promise<{ data: WhatsAppSession }> => {
      return apiClient.post<{ data: WhatsAppSession }>('/whatsapp/cloud-api/connect', input)
    },
  },

  // Chat — conversas e mensagens
  chat: {
    listConversations: async (): Promise<ApiResponse<ConversationWithDetails>> => {
      return apiClient.get<ApiResponse<ConversationWithDetails>>('/chat/conversations')
    },
    /** Ligações por dia — série "Ligações" do gráfico de atendimento. */
    getCallsByDay: async (params: {
      from: string
      to: string
      timezone?: string
      userId?: number
    }): Promise<{ data: CallsByDay[] }> => {
      const qs = new URLSearchParams({ from: params.from, to: params.to })
      if (params.timezone) qs.append('timezone', params.timezone)
      if (params.userId != null) qs.append('userId', String(params.userId))
      return apiClient.get<{ data: CallsByDay[] }>(`/chat/analytics/calls?${qs.toString()}`)
    },
    getConversation: async (id: number): Promise<{ conversation: ConversationWithDetails; messages: Message[] }> => {
      return apiClient.get<{ conversation: ConversationWithDetails; messages: Message[] }>(`/chat/conversations/${id}`)
    },
    startConversation: async (input: {
      contact_phone: string
      contact_name?: string | null
      message: string
    }): Promise<{ conversation: ConversationWithDetails; message: Message }> => {
      return apiClient.post<{ conversation: ConversationWithDetails; message: Message }>('/chat/conversations', input)
    },
    openConversation: async (input: {
      contact_phone: string
      contact_name?: string | null
    }): Promise<{ conversation: ConversationWithDetails }> => {
      return apiClient.post<{ conversation: ConversationWithDetails }>('/chat/conversations/open', input)
    },
    sendMessage: async (conversationId: number, content: string): Promise<{ data: Message }> => {
      return apiClient.post<{ data: Message }>(`/chat/conversations/${conversationId}/messages`, { content })
    },
    /**
     * Envia midia (imagem/audio/video/documento) numa conversa. Usa multipart
     * direto via fetch pra o multer parsear no backend. Requer WhatsApp Web
     * (Baileys) conectado — Cloud API atualmente nao aceita midia.
     */
    sendMedia: async (
      conversationId: number,
      file: File | Blob,
      filename: string,
      caption?: string,
    ): Promise<{ data: Message }> => {
      const form = new FormData()
      form.append('file', file, filename)
      if (caption) form.append('caption', caption)
      const token = localStorage.getItem('token') || ''
      const res = await fetch(`/api/chat/conversations/${conversationId}/media`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        throw new Error(err.error || `HTTP ${res.status}`)
      }
      return res.json()
    },
    logCall: async (
      conversationId: number,
      input: {
        direction: 'inbound' | 'outbound'
        answered?: boolean
        duration_sec?: number | null
        duration_minutes?: number | null
        notes?: string | null
      },
    ): Promise<{ data: Message }> => {
      return apiClient.post<{ data: Message }>(`/chat/conversations/${conversationId}/call-log`, input)
    },
    deleteConversation: async (conversationId: number): Promise<{ deleted: boolean }> => {
      return apiClient.delete<{ deleted: boolean }>(`/chat/conversations/${conversationId}`)
    },
    deleteMessage: async (messageId: number): Promise<{ deleted: boolean; conversation_id: number | null }> => {
      return apiClient.delete<{ deleted: boolean; conversation_id: number | null }>(`/chat/messages/${messageId}`)
    },
    resendMessage: async (messageId: number): Promise<{ data: Message }> => {
      return apiClient.post<{ data: Message }>(`/chat/messages/${messageId}/resend`, {})
    },
    // Endpoint stub para simular entrada de mensagem enquanto não há provedor real.
    simulateInbound: async (input: {
      owner_user_id?: number
      from_phone: string
      from_name?: string | null
      content: string
    }): Promise<{ data: Message }> => {
      return apiClient.post<{ data: Message }>('/chat/inbound', input)
    },
  },

  // Leads — integrações de captação + triagem
  leads: {
    list: async (status?: LeadStatus): Promise<ApiResponse<LeadWithDetails>> => {
      const query = status ? `?status=${status}` : ''
      return apiClient.get<ApiResponse<LeadWithDetails>>(`/leads${query}`)
    },
    import: async (leads: Array<{ name?: string; email?: string; phone?: string; notes?: string }>): Promise<{ data: { created: number; skipped: number; errors: string[] } }> => {
      return apiClient.post<{ data: { created: number; skipped: number; errors: string[] } }>('/leads/import', { leads })
    },
    getCounts: async (): Promise<{ data: Record<LeadStatus, number> }> => {
      return apiClient.get<{ data: Record<LeadStatus, number> }>(`/leads/counts`)
    },
    getById: async (id: number): Promise<{ data: LeadWithDetails }> => {
      return apiClient.get<{ data: LeadWithDetails }>(`/leads/${id}`)
    },
    createManual: async (input: {
      name?: string | null
      email?: string | null
      phone?: string | null
      notes?: string | null
    }): Promise<{ data: Lead }> => {
      return apiClient.post<{ data: Lead }>('/leads', input)
    },
    accept: async (id: number): Promise<{ data: { lead: Lead; client_id: number; deal_id: number } }> => {
      return apiClient.post<{ data: { lead: Lead; client_id: number; deal_id: number } }>(`/leads/${id}/accept`, {})
    },
    discard: async (id: number, notes?: string | null): Promise<{ data: Lead }> => {
      return apiClient.post<{ data: Lead }>(`/leads/${id}/discard`, { notes })
    },

    // Lead Sources (somente admin)
    sources: {
      list: async (): Promise<{ data: LeadSource[] }> => {
        return apiClient.get<{ data: LeadSource[] }>('/leads/sources')
      },
      create: async (input: {
        name: string
        type: LeadSourceType
        config?: Record<string, any> | null
      }): Promise<{ data: LeadSource }> => {
        return apiClient.post<{ data: LeadSource }>('/leads/sources', input)
      },
      update: async (
        id: number,
        input: { name?: string; config?: Record<string, any> | null; status?: LeadSourceStatus }
      ): Promise<{ data: LeadSource }> => {
        return apiClient.put<{ data: LeadSource }>(`/leads/sources/${id}`, input)
      },
      delete: async (id: number): Promise<{ success: boolean }> => {
        return apiClient.delete<{ success: boolean }>(`/leads/sources/${id}`)
      },
    },
  },

  // Facebook / Instagram Lead Ads — conexão de 1 clique via App BRM central.
  // O cliente nunca informa App ID, token ou URL de webhook: tudo vem do
  // OAuth. Só admin da conta acessa.
  meta: {
    status: async (): Promise<{ data: MetaConnectionStatus }> => {
      return apiClient.get<{ data: MetaConnectionStatus }>('/meta/status')
    },
    /** URL do diálogo de autorização do Facebook (com state assinado). */
    authUrl: async (): Promise<{ data: { url: string } }> => {
      return apiClient.get<{ data: { url: string } }>('/meta/auth-url')
    },
    /** Páginas disponíveis quando o cliente administra mais de uma. */
    pages: async (): Promise<{ data: MetaPageOption[] }> => {
      return apiClient.get<{ data: MetaPageOption[] }>('/meta/pages')
    },
    connect: async (pageId: string): Promise<{ data: { page_id: string; page_name: string } }> => {
      return apiClient.post<{ data: { page_id: string; page_name: string } }>('/meta/connect', {
        page_id: pageId,
      })
    },
    /** Desiste de escolher a Página, preservando a conexão que já valia. */
    cancelChoice: async (): Promise<{ data: { success: boolean } }> => {
      return apiClient.post<{ data: { success: boolean } }>('/meta/cancel-choice', {})
    },
    toggle: async (status: 'active' | 'paused'): Promise<{ data: { status: string } }> => {
      return apiClient.post<{ data: { status: string } }>('/meta/toggle', { status })
    },
    disconnect: async (): Promise<{ data: { success: boolean } }> => {
      return apiClient.delete<{ data: { success: boolean } }>('/meta/disconnect')
    },
  },

  // Funis (multi-pipeline)
  pipelines: {
    list: async (): Promise<ApiResponse<Pipeline>> => {
      return apiClient.get<ApiResponse<Pipeline>>('/pipelines')
    },
    create: async (input: { name: string; color?: string; is_default?: boolean }): Promise<{ data: Pipeline }> => {
      return apiClient.post<{ data: Pipeline }>('/pipelines', input)
    },
    update: async (id: number, input: Partial<{ name: string; color: string; position: number; is_default: boolean }>): Promise<{ data: Pipeline }> => {
      return apiClient.put<{ data: Pipeline }>(`/pipelines/${id}`, input)
    },
    delete: async (id: number): Promise<{ success: boolean }> => {
      return apiClient.delete<{ success: boolean }>(`/pipelines/${id}`)
    },
  },

  // Etiquetas de negocios (estilo Trello)
  dealLabels: {
    list: async (): Promise<{ data: DealLabel[] }> => {
      return apiClient.get<{ data: DealLabel[] }>('/deal-labels')
    },
    create: async (input: { name: string; color: string }): Promise<{ data: DealLabel }> => {
      return apiClient.post<{ data: DealLabel }>('/deal-labels', input)
    },
    update: async (id: number, input: { name?: string; color?: string }): Promise<{ data: DealLabel }> => {
      return apiClient.put<{ data: DealLabel }>(`/deal-labels/${id}`, input)
    },
    delete: async (id: number): Promise<{ deleted: boolean }> => {
      return apiClient.delete<{ deleted: boolean }>(`/deal-labels/${id}`)
    },
    listOfDeal: async (dealId: number): Promise<{ data: DealLabel[] }> => {
      return apiClient.get<{ data: DealLabel[] }>(`/deals/${dealId}/labels`)
    },
    // Bulk lookup: retorna labels de varios deals numa unica query — usado
    // pelo Kanban pra evitar N+1 ao renderizar cards. Cada row tem deal_id.
    listByDeals: async (dealIds: number[]): Promise<{ data: Array<DealLabel & { deal_id: number }> }> => {
      if (dealIds.length === 0) return { data: [] }
      const ids = dealIds.join(',')
      return apiClient.get<{ data: Array<DealLabel & { deal_id: number }> }>(`/deal-labels/by-deals?ids=${ids}`)
    },
    assignToDeal: async (dealId: number, labelId: number): Promise<{ assigned: boolean }> => {
      return apiClient.post<{ assigned: boolean }>(`/deals/${dealId}/labels/${labelId}`, {})
    },
    unassignFromDeal: async (dealId: number, labelId: number): Promise<{ removed: boolean }> => {
      return apiClient.delete<{ removed: boolean }>(`/deals/${dealId}/labels/${labelId}`)
    },
  },
}

export interface DealLabel {
  id: number
  account_id: number
  name: string
  color: string
  created_at?: string
}
