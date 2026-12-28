import { BaseRepository } from './base-repository.js'
import { phoneKey } from './conversation-repository.js'
import type {
  BiAgendaItemRow,
  BiCallTotals,
  BiFirstContactRow,
  BiFunnelCounts,
  BiJourneyRow,
  BiOriginRow,
  BiRecentProposalRow,
  BiRecentVisitRow,
  BiSecretaryRow,
  BiWorkTotals,
} from '../types/index.js'

/**
 * Consultas agregadas do Painel de Gestão (BI).
 *
 * Convenções (as mesmas do resto do BRM):
 *   - Timestamps são TIMESTAMP sem fuso gravados em UTC. Para achar o DIA
 *     local usamos `timezone($tz, coluna AT TIME ZONE 'UTC')::date`.
 *   - `origin_date` (deals), `proposal_date` e `sale_date` já são DATE.
 *   - Tudo é escopado por account_id. `userId` (opcional) restringe ao
 *     corretor — quem chama já passou pelo resolveUserScope.
 */

export interface BiPeriodParams {
  from: string
  to: string
  timezone: string
  userId?: number
  /**
   * Origem do cliente ('online_lead', 'referral', …, ou 'unknown' para quem
   * foi cadastrado sem origem). Já validada contra lista fechada na rota.
   */
  origin?: string
}

/**
 * Monta a cláusula de origem para uma tabela que tenha a coluna.
 *
 * A origem mora em dois lugares: `deals.client_origin` (congelada quando o
 * negócio nasce) e `clients.origin` (a atual). Os blocos de negócio usam a
 * primeira, os de conversa a segunda — é a origem que valia para aquele
 * registro, que é o que o gestor espera ver.
 *
 * 'unknown' cobre nulo e string vazia, espelhando o COALESCE do getOrigins:
 * sem isso, filtrar por "sem origem" não traria nada.
 *
 * Empurra o valor para `values` e devolve o SQL (ou string vazia).
 */
function clausulaOrigem(origem: string | undefined, coluna: string, values: any[]): string {
  if (!origem) return ''
  if (origem === 'unknown') return ` AND COALESCE(NULLIF(${coluna}, ''), 'unknown') = 'unknown'`
  values.push(origem)
  return ` AND ${coluna} = $${values.length}`
}

/**
 * Cláusula de origem para tabelas que só chegam ao cliente por uma referência
 * (compromissos, propostas, vendas → `deals`; conversas → `clients`).
 *
 * O registro SEM referência conta como "sem origem": um compromisso solto,
 * sem negócio, é exatamente o caso que o filtro 'unknown' procura. Tratá-lo
 * como não-correspondente faria o total de "sem origem" mentir para menos.
 */
function clausulaOrigemPorReferencia(
  origem: string | undefined,
  params: { fk: string; tabela: string; coluna: string; alias: string },
  values: any[]
): string {
  if (!origem) return ''
  const { fk, tabela, coluna, alias } = params
  const existe = (cond: string) => `EXISTS (SELECT 1 FROM ${tabela} ${alias} WHERE ${alias}.id = ${fk}${cond})`
  if (origem === 'unknown') {
    const semOrigem = ` AND COALESCE(NULLIF(${alias}.${coluna}, ''), 'unknown') = 'unknown'`
    return ` AND (${fk} IS NULL OR ${existe(semOrigem)})`
  }
  values.push(origem)
  return ` AND ${existe(` AND ${alias}.${coluna} = $${values.length}`)}`
}

/** Origem a partir do negócio ligado ao registro (compromisso, proposta, venda). */
function origemViaDeal(origem: string | undefined, fk: string, values: any[]): string {
  return clausulaOrigemPorReferencia(origem, { fk, tabela: 'deals', coluna: 'client_origin', alias: 'dor' }, values)
}

/** Origem a partir do cliente ligado à conversa. */
function origemViaCliente(origem: string | undefined, fk: string, values: any[]): string {
  return clausulaOrigemPorReferencia(origem, { fk, tabela: 'clients', coluna: 'origin', alias: 'cor' }, values)
}

/**
 * Etapa máxima que o negócio alcançou, a partir do status atual E das
 * evidências gravadas (atendimento respondido, agendamento, visita feita,
 * proposta, venda). Assim um negócio descartado depois da visita continua
 * contando como "chegou à visita" no funil.
 *   0 = lead · 1 = atendido · 2 = agendou · 3 = visitou · 4 = proposta · 5 = venda
 */
const REACHED_STAGE_SQL = (alias: string) => `
  GREATEST(
    CASE ${alias}.status
      WHEN 'visit_foreseen' THEN 2
      WHEN 'visit_done'     THEN 3
      WHEN 'proposal'       THEN 4
      WHEN 'contract'       THEN 4
      WHEN 'sold'           THEN 5
      ELSE 0
    END,
    COALESCE((
      SELECT MAX(CASE
               WHEN ra.type = 'visit' AND ra.answered THEN 3
               WHEN ra.type = 'schedule'              THEN 2
               WHEN ra.answered                       THEN 1
               ELSE 0
             END)
        FROM appointments ra
       WHERE ra.deal_id = ${alias}.id
    ), 0),
    CASE WHEN EXISTS (SELECT 1 FROM proposals rp WHERE rp.deal_id = ${alias}.id) THEN 4 ELSE 0 END,
    CASE WHEN EXISTS (
      SELECT 1 FROM sales rs
       WHERE rs.deal_id = ${alias}.id
         AND COALESCE(rs.status, '') NOT IN ('rejected', 'cancelled')
    ) THEN 5 ELSE 0 END
  )`

/** Negócio ainda em aberto (nem vendido, nem descartado). */
const OPEN_DEAL_SQL = (alias: string) =>
  `(${alias}.status IS DISTINCT FROM 'sold' AND COALESCE(${alias}.status, '') NOT LIKE 'discarded%')`

/** Existe alguma próxima ação marcada para o negócio (follow-up, agendamento ou evento futuro). */
const HAS_NEXT_ACTION_SQL = (alias: string) => `(
  EXISTS (
    SELECT 1 FROM follow_ups f
      JOIN appointments fa ON fa.id = f.appointment_id
     WHERE fa.deal_id = ${alias}.id AND NOT COALESCE(f.completed, false)
  )
  OR EXISTS (
    SELECT 1 FROM appointments sa
     WHERE sa.deal_id = ${alias}.id AND sa.type = 'schedule'
       AND sa.scheduled_datetime > (now() AT TIME ZONE 'UTC')
  )
  OR EXISTS (
    SELECT 1 FROM calendar_events ce
     WHERE ce.deal_id = ${alias}.id AND COALESCE(ce.status, 'scheduled') = 'scheduled'
       AND ce.start_at > (now() AT TIME ZONE 'UTC')
  )
)`

export class BiRepository extends BaseRepository {
  /** Funil por coorte: negócios que ENTRARAM no período e até onde chegaram. */
  async getFunnel(accountId: number, params: BiPeriodParams): Promise<BiFunnelCounts> {
    const client = await this.getClient()
    try {
      await client.query("SET TIMEZONE = 'UTC'")
      const values: any[] = [accountId, params.from, params.to]
      let userClause = ''
      if (params.userId) {
        values.push(params.userId)
        userClause = ` AND d.user_id = $${values.length}`
      }
      userClause += clausulaOrigem(params.origin, 'd.client_origin', values)
      const result = await client.query(
        `WITH reached AS (
           SELECT ${REACHED_STAGE_SQL('d')} AS stage
             FROM deals d
            WHERE d.account_id = $1
              AND d.origin_date BETWEEN $2::date AND $3::date${userClause}
         )
         SELECT
           COUNT(*)::int                               AS leads,
           COUNT(*) FILTER (WHERE stage >= 1)::int     AS attended,
           COUNT(*) FILTER (WHERE stage >= 2)::int     AS scheduled,
           COUNT(*) FILTER (WHERE stage >= 3)::int     AS visited,
           COUNT(*) FILTER (WHERE stage >= 4)::int     AS proposals,
           COUNT(*) FILTER (WHERE stage >= 5)::int     AS sold
           FROM reached`,
        values
      )
      return result.rows[0]
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Trabalhos FEITOS no período, com a mesma regra do gráfico de atendimentos:
   *   - atendimentos = todo atendimento respondido (inclui visita e agendamento)
   *   - agendamentos = type 'schedule'
   *   - visitas      = type 'visit' respondida
   *   - propostas    = proposals pela proposal_date
   *   - vendas       = sales não recusadas + negócios marcados como vendidos
   */
  async getWorkTotals(accountId: number, params: BiPeriodParams): Promise<BiWorkTotals> {
    const client = await this.getClient()
    try {
      await client.query("SET TIMEZONE = 'UTC'")
      const values: any[] = [accountId, params.from, params.to, params.timezone]
      const uid = params.userId ? `$${values.push(params.userId)}` : null
      // Compromissos, propostas e vendas chegam à origem pelo negócio; o
      // último ramo das vendas já parte de `deals`, então filtra direto.
      const origemAppt = origemViaDeal(params.origin, 'a.deal_id', values)
      const origemProp = origemViaDeal(params.origin, 'p.deal_id', values)
      const origemSale = origemViaDeal(params.origin, 's.deal_id', values)
      const origemDeal = clausulaOrigem(params.origin, 'd.client_origin', values)

      const result = await client.query(
        `SELECT
           (SELECT COUNT(*) FILTER (WHERE a.answered)
              FROM appointments a
             WHERE a.account_id = $1${uid ? ` AND a.user_id = ${uid}` : ''}
               ${origemAppt}
               AND timezone($4, a.scheduled_datetime AT TIME ZONE 'UTC')::date BETWEEN $2::date AND $3::date
           )::int AS appointments,
           (SELECT COUNT(*)
              FROM appointments a
             WHERE a.account_id = $1${uid ? ` AND a.user_id = ${uid}` : ''}
               ${origemAppt}
               AND a.type = 'schedule'
               AND timezone($4, a.scheduled_datetime AT TIME ZONE 'UTC')::date BETWEEN $2::date AND $3::date
           )::int AS schedules,
           (SELECT COUNT(*)
              FROM appointments a
             WHERE a.account_id = $1${uid ? ` AND a.user_id = ${uid}` : ''}
               ${origemAppt}
               AND a.type = 'visit' AND a.answered
               AND timezone($4, a.scheduled_datetime AT TIME ZONE 'UTC')::date BETWEEN $2::date AND $3::date
           )::int AS visits,
           (SELECT COUNT(*)
              FROM proposals p
             WHERE p.account_id = $1${uid ? ` AND p.user_id = ${uid}` : ''}
               ${origemProp}
               AND COALESCE(p.proposal_date, timezone($4, p.created_at AT TIME ZONE 'UTC')::date)
                   BETWEEN $2::date AND $3::date
           )::int AS proposals,
           (SELECT COUNT(*) FROM (
              SELECT COALESCE(s.deal_id, -s.id) AS k
                FROM sales s
               WHERE s.account_id = $1${uid ? ` AND s.seller_user_id = ${uid}` : ''}
                 ${origemSale}
                 AND COALESCE(s.status, '') NOT IN ('rejected', 'cancelled')
                 AND COALESCE(s.sale_date, timezone($4, s.created_at AT TIME ZONE 'UTC')::date)
                     BETWEEN $2::date AND $3::date
              UNION
              SELECT d.id AS k
                FROM deals d
               WHERE d.account_id = $1${uid ? ` AND d.user_id = ${uid}` : ''}
                 ${origemDeal}
                 AND d.status = 'sold'
                 AND timezone($4, COALESCE(d.status_changed_at, d.updated_at) AT TIME ZONE 'UTC')::date
                     BETWEEN $2::date AND $3::date
            ) v)::int AS sales`,
        values
      )
      return result.rows[0]
    } finally {
      this.releaseClient(client)
    }
  }

  /** Novos negócios do período agrupados pela origem do cliente. */
  async getOrigins(accountId: number, params: BiPeriodParams): Promise<BiOriginRow[]> {
    const client = await this.getClient()
    try {
      const values: any[] = [accountId, params.from, params.to]
      let userClause = ''
      if (params.userId) {
        values.push(params.userId)
        userClause = ` AND d.user_id = $${values.length}`
      }
      userClause += clausulaOrigem(params.origin, 'd.client_origin', values)
      const result = await client.query(
        `SELECT COALESCE(NULLIF(d.client_origin, ''), 'unknown') AS origin,
                COUNT(*)::int                                    AS leads,
                COUNT(*) FILTER (WHERE d.status = 'sold')::int   AS sold
           FROM deals d
          WHERE d.account_id = $1
            AND d.origin_date BETWEEN $2::date AND $3::date${userClause}
          GROUP BY 1
          ORDER BY leads DESC, origin`,
        values
      )
      return result.rows
    } finally {
      this.releaseClient(client)
    }
  }

  /** Total de novos negócios num intervalo (usado para comparar com o período anterior). */
  async countNewDeals(accountId: number, params: BiPeriodParams): Promise<number> {
    const client = await this.getClient()
    try {
      const values: any[] = [accountId, params.from, params.to]
      let userClause = ''
      if (params.userId) {
        values.push(params.userId)
        userClause = ` AND user_id = $${values.length}`
      }
      userClause += clausulaOrigem(params.origin, 'client_origin', values)
      const result = await client.query(
        `SELECT COUNT(*)::int AS n FROM deals
          WHERE account_id = $1 AND origin_date BETWEEN $2::date AND $3::date${userClause}`,
        values
      )
      return result.rows[0]?.n ?? 0
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Primeiro atendimento: da chegada do lead de marketing ate o primeiro
   * contato de alguem da equipe, em tempo corrido (24h), por usuario.
   *
   * Chegada = o mais antigo entre: lead recebido (modulo Leads), negocio
   * criado e primeira mensagem do cliente (ate 7 dias antes do cadastro).
   * Contato = mensagem ou ligacao enviada pelo WhatsApp do BRM, ou atendimento
   * registrado a mao no negocio. Conta para quem fez o contato, que pode nao
   * ser o dono atual do negocio (SDR que transferiu, por exemplo).
   *
   * Ficam de fora, por nao terem hora de chegada confiavel: negocio cadastrado
   * em dia diferente da origin_date e cliente que a equipe ja tinha chamado
   * antes da chegada.
   */
  async getFirstContact(accountId: number, params: BiPeriodParams): Promise<BiFirstContactRow[]> {
    const client = await this.getClient()
    try {
      await client.query("SET TIMEZONE = 'UTC'")
      const values: any[] = [accountId, params.from, params.to, params.timezone]
      const origem = clausulaOrigem(params.origin, 'd.client_origin', values)
      const usuario = params.userId ? ` AND f.user_id = $${values.push(params.userId)}` : ''

      const result = await client.query(
        `WITH base AS (
           SELECT d.id, ${phoneKey('d.client_phone')} AS phone_key,
                  LEAST(d.created_at, l.received_at) AS registered_at
             FROM deals d
             LEFT JOIN (
               SELECT deal_id, MIN(received_at) AS received_at
                 FROM leads WHERE deal_id IS NOT NULL GROUP BY deal_id
             ) l ON l.deal_id = d.id
            WHERE d.account_id = $1
              AND d.client_origin = 'online_lead'
              AND d.origin_date BETWEEN $2::date AND $3::date
              AND (l.received_at IS NOT NULL
                   OR timezone($4, d.created_at AT TIME ZONE 'UTC')::date = d.origin_date)${origem}
         ),
         convs AS (
           SELECT c.id, c.owner_user_id, ${phoneKey('c.contact_phone')} AS phone_key
             FROM conversations c
            WHERE c.account_id = $1
         ),
         msgs AS (
           SELECT b.id AS deal_id, c.owner_user_id AS user_id, m.direction, m.sent_at
             FROM base b
             JOIN convs c ON c.phone_key = b.phone_key
             JOIN messages m ON m.conversation_id = c.id
            WHERE m.status <> 'failed'
              AND m.sent_at >= b.registered_at - INTERVAL '7 days'
         ),
         arrival AS (
           SELECT b.id AS deal_id,
                  LEAST(b.registered_at,
                        (SELECT MIN(sent_at) FROM msgs
                          WHERE deal_id = b.id AND direction = 'inbound')) AS arrived_at
             FROM base b
         ),
         contacts AS (
           SELECT deal_id, user_id, sent_at AS at FROM msgs WHERE direction = 'outbound'
           UNION ALL
           SELECT a.deal_id, a.user_id, a.scheduled_datetime
             FROM appointments a
             JOIN base b ON b.id = a.deal_id
            WHERE a.type IN ('chat', 'call', 'in_person', 'visit')
              AND COALESCE(a.origin, 'manual') <> 'whatsapp'
              AND a.scheduled_datetime <= CURRENT_TIMESTAMP
              AND a.scheduled_datetime >= b.registered_at - INTERVAL '7 days'
         ),
         first_contact AS (
           SELECT DISTINCT ON (deal_id) deal_id, user_id, at
             FROM contacts
            ORDER BY deal_id, at
         ),
         f AS (
           -- 1 min de folga: atendimento manual e gravado sem os segundos
           SELECT fc.user_id,
                  GREATEST(EXTRACT(EPOCH FROM (fc.at - ar.arrived_at)), 0) AS seconds
             FROM first_contact fc
             JOIN arrival ar ON ar.deal_id = fc.deal_id
            WHERE fc.at >= ar.arrived_at - INTERVAL '1 minute'
         )
         SELECT u.id AS user_id, u.name AS user_name,
                COUNT(*)::int           AS attended,
                SUM(f.seconds)::float8  AS total_seconds,
                MIN(f.seconds)::float8  AS min_seconds,
                MAX(f.seconds)::float8  AS max_seconds
           FROM f
           JOIN users u ON u.id = f.user_id
          WHERE TRUE${usuario}
          GROUP BY u.id, u.name`,
        values
      )
      return result.rows
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Secretaria: IA de pré-atendimento (usuário virtual do agente) e SDRs
   * (role 'sdr'). Sempre na visão da conta inteira.
   */
  /**
   * Ligações do WhatsApp no período.
   *
   * O filtro por corretor passa por conversations.owner_user_id: `messages`
   * não guarda dono, quem tem é a conversa.
   *
   * `call_short` (atendida e desligada em até 2s) conta como atendida — foi
   * atendida de fato, só durou pouco. E a soma de minutos ignora as ligações
   * sem duração conhecida, em vez de tratá-las como zero.
   */
  async getCalls(accountId: number, params: BiPeriodParams): Promise<BiCallTotals> {
    const client = await this.getClient()
    try {
      await client.query("SET TIMEZONE = 'UTC'")
      const values: any[] = [accountId, params.from, params.to, params.timezone]
      const uid = params.userId ? `$${values.push(params.userId)}` : null
      // A conversa chega à origem pelo cliente vinculado a ela.
      const origemConversa = origemViaCliente(params.origin, 'c.client_id', values)

      const result = await client.query(
        `SELECT
           COUNT(*)::int                                                      AS total,
           COUNT(*) FILTER (WHERE m.direction = 'outbound')::int              AS made,
           COUNT(*) FILTER (WHERE m.direction = 'inbound')::int               AS received,
           COUNT(*) FILTER (WHERE m.media_type IN ('call_answered','call_short'))::int AS answered,
           COUNT(*) FILTER (WHERE m.media_type = 'call_missed')::int          AS missed,
           COALESCE(ROUND(SUM(m.call_duration_sec) / 60.0), 0)::int           AS answered_minutes
          FROM messages m
          JOIN conversations c ON c.id = m.conversation_id
         WHERE m.account_id = $1${uid ? ` AND c.owner_user_id = ${uid}` : ''}${origemConversa}
           AND m.media_type IN ('call_missed', 'call_short', 'call_answered')
           AND timezone($4, m.sent_at AT TIME ZONE 'UTC')::date BETWEEN $2::date AND $3::date`,
        values
      )
      const row = result.rows[0]
      return {
        total: row?.total ?? 0,
        made: row?.made ?? 0,
        received: row?.received ?? 0,
        answered: row?.answered ?? 0,
        missed: row?.missed ?? 0,
        answered_minutes: row?.answered_minutes ?? 0,
      }
    } finally {
      this.releaseClient(client)
    }
  }

  async getSecretary(accountId: number, params: BiPeriodParams): Promise<BiSecretaryRow> {
    const client = await this.getClient()
    try {
      await client.query("SET TIMEZONE = 'UTC'")
      const values: any[] = [accountId, params.from, params.to, params.timezone]
      // A conversa chega à origem pelo cliente vinculado a ela. Note que o
      // bloco não tem filtro de corretor de propósito (é a visão do setor),
      // mas a origem faz sentido aqui: é característica do cliente.
      const origemConversa = origemViaCliente(params.origin, 'c.client_id', values)
      const origemAgendamento = origemViaDeal(params.origin, 'a.deal_id', values)
      const result = await client.query(
        `WITH cfg AS (
           SELECT enabled, agent_user_id, agent_name
             FROM ai_agent_configs WHERE account_id = $1
         ),
         sdr AS (
           SELECT id FROM users
            WHERE account_id = $1 AND role = 'sdr' AND COALESCE(active, true)
         ),
         convs AS (
           SELECT c.id, c.owner_user_id, c.ai_managed, c.ai_handoff_at,
                  (c.ai_managed OR c.ai_handoff_at IS NOT NULL
                     OR c.owner_user_id = (SELECT agent_user_id FROM cfg)) AS by_ai,
                  (c.owner_user_id IN (SELECT id FROM sdr)) AS by_sdr
             FROM conversations c
            WHERE c.account_id = $1${origemConversa}
              AND timezone($4, c.created_at AT TIME ZONE 'UTC')::date BETWEEN $2::date AND $3::date
         ),
         first_reply AS (
           SELECT cv.id, cv.by_ai, cv.by_sdr,
                  EXTRACT(EPOCH FROM (
                    (SELECT MIN(mo.sent_at) FROM messages mo
                      WHERE mo.conversation_id = cv.id AND mo.direction = 'outbound'
                        AND mo.sent_at >= fi.first_in)
                    - fi.first_in
                  )) AS seconds
             FROM convs cv
             CROSS JOIN LATERAL (
               SELECT MIN(mi.sent_at) AS first_in FROM messages mi
                WHERE mi.conversation_id = cv.id AND mi.direction = 'inbound'
             ) fi
            WHERE fi.first_in IS NOT NULL
         ),
         sched AS (
           SELECT a.user_id
             FROM appointments a
            WHERE a.account_id = $1${origemAgendamento} AND a.type = 'schedule'
              AND timezone($4, a.scheduled_datetime AT TIME ZONE 'UTC')::date BETWEEN $2::date AND $3::date
         )
         SELECT
           COALESCE((SELECT enabled FROM cfg), false)                                   AS ai_enabled,
           (SELECT agent_name FROM cfg)                                                  AS ai_name,
           (SELECT COUNT(*) FROM convs WHERE by_ai)::int                                 AS ai_conversations,
           (SELECT COUNT(*) FROM convs
             WHERE by_ai AND ai_handoff_at IS NOT NULL)::int                             AS ai_handoffs,
           (SELECT ROUND(AVG(seconds)) FROM first_reply WHERE by_ai AND seconds IS NOT NULL)::int
                                                                                         AS ai_first_reply_sec,
           (SELECT COUNT(*) FROM sched
             WHERE user_id = (SELECT agent_user_id FROM cfg))::int                       AS ai_schedules,
           (SELECT COUNT(*) FROM sdr)::int                                               AS sdr_users,
           (SELECT COUNT(*) FROM convs WHERE by_sdr)::int                                AS sdr_conversations,
           (SELECT COUNT(*) FROM appointments a
             WHERE a.account_id = $1${origemAgendamento} AND a.answered AND a.user_id IN (SELECT id FROM sdr)
               AND timezone($4, a.scheduled_datetime AT TIME ZONE 'UTC')::date BETWEEN $2::date AND $3::date
           )::int                                                                        AS sdr_appointments,
           (SELECT ROUND(AVG(seconds)) FROM first_reply WHERE by_sdr AND seconds IS NOT NULL)::int
                                                                                         AS sdr_first_reply_sec,
           (SELECT COUNT(*) FROM sched WHERE user_id IN (SELECT id FROM sdr))::int       AS sdr_schedules,
           (SELECT COUNT(*) FROM deal_transfers t
             WHERE t.account_id = $1 AND t.from_user_id IN (SELECT id FROM sdr)
               AND timezone($4, t.created_at AT TIME ZONE 'UTC')::date BETWEEN $2::date AND $3::date
           )::int                                                                        AS sdr_transfers,
           (SELECT COUNT(*) FROM sched)::int                                             AS schedules_total`,
        values
      )
      return result.rows[0]
    } finally {
      this.releaseClient(client)
    }
  }

  /** Agenda dos próximos dias: agendamentos com clientes + eventos do calendário. */
  async getAgenda(
    accountId: number,
    params: { start: string; end: string; timezone: string; userId?: number; origin?: string }
  ): Promise<BiAgendaItemRow[]> {
    const client = await this.getClient()
    try {
      await client.query("SET TIMEZONE = 'UTC'")
      const values: any[] = [accountId, params.start, params.end, params.timezone]
      let apptUser = ''
      let eventUser = ''
      if (params.userId) {
        values.push(params.userId)
        apptUser = ` AND a.user_id = $${values.length}`
        eventUser = ` AND e.user_id = $${values.length}`
      }
      // Agendamentos são de cliente e seguem o filtro de origem. Os eventos de
      // calendário (convenções, premiações, aniversários da equipe) não têm
      // cliente nem origem — somem da agenda se filtrarmos, e some justamente
      // o compromisso da casa, que vale para qualquer recorte.
      apptUser += origemViaDeal(params.origin, 'a.deal_id', values)
      const result = await client.query(
        `SELECT * FROM (
           SELECT 'schedule'::text                                             AS kind,
                  a.id,
                  COALESCE(NULLIF(a.client, ''), 'Cliente')                    AS title,
                  a.schedule_action                                            AS detail,
                  a.property_name                                              AS place,
                  u.name                                                       AS user_name,
                  to_char(timezone($4, a.scheduled_datetime AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI') AS local_at,
                  false                                                        AS all_day
             FROM appointments a
             LEFT JOIN users u ON u.id = a.user_id
            WHERE a.account_id = $1 AND a.type = 'schedule'${apptUser}
              AND timezone($4, a.scheduled_datetime AT TIME ZONE 'UTC')::date BETWEEN $2::date AND $3::date
           UNION ALL
           SELECT 'event'::text,
                  e.id,
                  CASE WHEN e.hide_title THEN 'Ocupado' ELSE e.title END,
                  CASE WHEN e.hide_title THEN NULL ELSE e.description END,
                  CASE WHEN e.hide_title THEN NULL ELSE e.location END,
                  u.name,
                  CASE WHEN e.all_day THEN to_char(e.start_at, 'YYYY-MM-DD"T"00:00')
                       ELSE to_char(timezone($4, e.start_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI') END,
                  COALESCE(e.all_day, false)
             FROM calendar_events e
             LEFT JOIN users u ON u.id = e.user_id
            WHERE e.account_id = $1${eventUser}
              AND COALESCE(e.status, 'scheduled') <> 'cancelled'
              AND (CASE WHEN e.all_day THEN e.start_at::date
                        ELSE timezone($4, e.start_at AT TIME ZONE 'UTC')::date END)
                  BETWEEN $2::date AND $3::date
         ) x
         ORDER BY local_at, kind
         LIMIT 80`,
        values
      )
      return result.rows
    } finally {
      this.releaseClient(client)
    }
  }

  /** Propostas mais recentes do período. */
  async getRecentProposals(accountId: number, params: BiPeriodParams, limit = 5): Promise<BiRecentProposalRow[]> {
    const client = await this.getClient()
    try {
      await client.query("SET TIMEZONE = 'UTC'")
      const values: any[] = [accountId, params.from, params.to, params.timezone, limit]
      let userClause = ''
      if (params.userId) {
        values.push(params.userId)
        userClause = ` AND p.user_id = $${values.length}`
      }
      userClause += origemViaDeal(params.origin, 'p.deal_id', values)
      const result = await client.query(
        `SELECT p.id, p.deal_id, p.status,
                p.proposal_value::float8                     AS value,
                to_char(COALESCE(p.proposal_date, timezone($4, p.created_at AT TIME ZONE 'UTC')::date), 'YYYY-MM-DD') AS date,
                d.client, d.property_name,
                u.name                                       AS user_name
           FROM proposals p
           LEFT JOIN deals d ON d.id = p.deal_id
           LEFT JOIN users u ON u.id = p.user_id
          WHERE p.account_id = $1${userClause}
            AND COALESCE(p.proposal_date, timezone($4, p.created_at AT TIME ZONE 'UTC')::date)
                BETWEEN $2::date AND $3::date
          ORDER BY COALESCE(p.proposal_date, p.created_at::date) DESC, p.created_at DESC
          LIMIT $5`,
        values
      )
      return result.rows
    } finally {
      this.releaseClient(client)
    }
  }

  /** Visitas realizadas mais recentes do período e a situação atual do negócio. */
  async getRecentVisits(accountId: number, params: BiPeriodParams, limit = 5): Promise<BiRecentVisitRow[]> {
    const client = await this.getClient()
    try {
      await client.query("SET TIMEZONE = 'UTC'")
      const values: any[] = [accountId, params.from, params.to, params.timezone, limit]
      let userClause = ''
      if (params.userId) {
        values.push(params.userId)
        userClause = ` AND a.user_id = $${values.length}`
      }
      userClause += origemViaDeal(params.origin, 'a.deal_id', values)
      const result = await client.query(
        `SELECT a.id, a.deal_id,
                COALESCE(NULLIF(a.client, ''), d.client)         AS client,
                COALESCE(NULLIF(a.property_name, ''), d.property_name) AS property_name,
                to_char(timezone($4, a.scheduled_datetime AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI') AS local_at,
                u.name                                           AS user_name,
                d.status                                         AS deal_status
           FROM appointments a
           LEFT JOIN deals d ON d.id = a.deal_id
           LEFT JOIN users u ON u.id = a.user_id
          WHERE a.account_id = $1 AND a.type = 'visit' AND a.answered${userClause}
            AND timezone($4, a.scheduled_datetime AT TIME ZONE 'UTC')::date BETWEEN $2::date AND $3::date
          ORDER BY a.scheduled_datetime DESC
          LIMIT $5`,
        values
      )
      return result.rows
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Jornada dos clientes que CHEGARAM no período (negócios pela origin_date):
   * quem atende, até onde foi, o último contato e a próxima ação marcada.
   * Conta tudo do período primeiro e só "enriquece" a página pedida.
   */
  async getJourney(
    accountId: number,
    params: BiPeriodParams & {
      onlyWithoutAction: boolean
      search?: string
      limit: number
      offset: number
    }
  ): Promise<{ total: number; without_action: number; rows: BiJourneyRow[] }> {
    const client = await this.getClient()
    try {
      await client.query("SET TIMEZONE = 'UTC'")
      const values: any[] = [accountId, params.from, params.to, params.timezone]
      const filters: string[] = []
      if (params.userId) {
        values.push(params.userId)
        filters.push(`d.user_id = $${values.length}`)
      }
      if (params.search) {
        const escaped = params.search.replace(/[\\%_]/g, (c) => `\\${c}`)
        values.push(`%${escaped}%`)
        filters.push(`(d.client ILIKE $${values.length} OR u.name ILIKE $${values.length})`)
      }
      let extra = filters.length ? ` AND ${filters.join(' AND ')}` : ''
      extra += clausulaOrigem(params.origin, 'd.client_origin', values)
      values.push(params.onlyWithoutAction)
      const onlyIdx = values.length
      values.push(params.limit)
      const limitIdx = values.length
      values.push(params.offset)
      const offsetIdx = values.length

      const result = await client.query(
        `WITH base AS (
           SELECT d.id, d.client, d.client_origin, d.origin_date, d.status, d.property_name,
                  u.name AS owner_name,
                  ${OPEN_DEAL_SQL('d')} AS is_open,
                  ${HAS_NEXT_ACTION_SQL('d')} AS has_action
             FROM deals d
             LEFT JOIN users u ON u.id = d.user_id
            WHERE d.account_id = $1
              AND d.origin_date BETWEEN $2::date AND $3::date${extra}
         ),
         counts AS (
           SELECT COUNT(*)::int AS total,
                  COUNT(*) FILTER (WHERE is_open AND NOT has_action)::int AS without_action
             FROM base
         ),
         page AS (
           SELECT * FROM base
            WHERE NOT $${onlyIdx}::boolean OR (is_open AND NOT has_action)
            ORDER BY origin_date DESC, id DESC
            LIMIT $${limitIdx} OFFSET $${offsetIdx}
         ),
         enriched AS (
           SELECT p.id, p.client, p.client_origin, p.status, p.property_name, p.owner_name, p.is_open,
                  to_char(p.origin_date, 'YYYY-MM-DD') AS arrived_on,
                  ${REACHED_STAGE_SQL('p')} AS reached,
                  (SELECT json_build_object(
                            'type', a.type,
                            'answered', a.answered,
                            'at', to_char(timezone($4, a.scheduled_datetime AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI'),
                            'description', LEFT(a.description, 160))
                     FROM appointments a
                    WHERE a.deal_id = p.id
                      AND a.scheduled_datetime <= (now() AT TIME ZONE 'UTC')
                    ORDER BY a.scheduled_datetime DESC
                    LIMIT 1) AS last_activity,
                  (SELECT json_build_object('name', fu.name, 'role', fu.role)
                     FROM deal_transfers t
                     LEFT JOIN users fu ON fu.id = t.from_user_id
                    WHERE t.deal_id = p.id
                    ORDER BY t.created_at ASC
                    LIMIT 1) AS first_transfer,
                  (SELECT json_build_object('kind', x.kind, 'label', x.label, 'at', to_char(x.at, 'YYYY-MM-DD"T"HH24:MI'), 'all_day', x.all_day)
                     FROM (
                       SELECT 'followup'::text AS kind, f.next_action AS label,
                              f.next_action_date::timestamp AS at, true AS all_day
                         FROM follow_ups f
                         JOIN appointments fa ON fa.id = f.appointment_id
                        WHERE fa.deal_id = p.id AND NOT COALESCE(f.completed, false)
                       UNION ALL
                       SELECT 'schedule', COALESCE(sa.schedule_action, 'schedule'),
                              timezone($4, sa.scheduled_datetime AT TIME ZONE 'UTC'), false
                         FROM appointments sa
                        WHERE sa.deal_id = p.id AND sa.type = 'schedule'
                          AND sa.scheduled_datetime > (now() AT TIME ZONE 'UTC')
                       UNION ALL
                       SELECT 'event', CASE WHEN ce.hide_title THEN 'Ocupado' ELSE ce.title END,
                              CASE WHEN ce.all_day THEN ce.start_at
                                   ELSE timezone($4, ce.start_at AT TIME ZONE 'UTC') END,
                              COALESCE(ce.all_day, false)
                         FROM calendar_events ce
                        WHERE ce.deal_id = p.id AND COALESCE(ce.status, 'scheduled') = 'scheduled'
                          AND ce.start_at > (now() AT TIME ZONE 'UTC')
                     ) x
                    WHERE x.at IS NOT NULL
                    ORDER BY x.at ASC
                    LIMIT 1) AS next_action
             FROM page p
         )
         SELECT c.total, c.without_action,
                COALESCE((SELECT json_agg(e ORDER BY e.arrived_on DESC, e.id DESC) FROM enriched e), '[]'::json) AS rows
           FROM counts c`,
        values
      )
      const row = result.rows[0]
      return {
        total: row?.total ?? 0,
        without_action: row?.without_action ?? 0,
        rows: row?.rows ?? [],
      }
    } finally {
      this.releaseClient(client)
    }
  }
}
