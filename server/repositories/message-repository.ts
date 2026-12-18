import { BaseRepository } from './base-repository.js'
import { Message, MessageDirection, MessageStatus } from '../types/index.js'

export class MessageRepository extends BaseRepository {
  /**
   * Lista mensagens de uma conversa. Filtra por account_id na própria linha
   * de messages (redundante com conversation_id → conversations.account_id
   * mas evita JOIN e blinda a tenancy no nível da tabela).
   */
  async findByConversation(accountId: number, conversationId: number, limit = 200): Promise<Message[]> {
    const client = await this.getClient()
    try {
      // O LIMIT precisa cair sobre as mensagens MAIS RECENTES, não as mais
      // antigas. Com `ORDER BY sent_at ASC LIMIT 200` direto, uma conversa com
      // mais de 200 mensagens mostrava só o começo do histórico e TUDO que
      // chegou depois sumia da tela — inclusive as ligações registradas.
      //
      // Daí a subquery: DESC pra escolher as últimas, ASC por fora pra
      // entregar em ordem cronológica, que é como a conversa é desenhada.
      const result = await client.query(
        `SELECT * FROM (
           SELECT * FROM messages
            WHERE conversation_id = $1
              AND account_id = $2
            ORDER BY sent_at DESC, id DESC
            LIMIT $3
         ) ultimas
         ORDER BY sent_at ASC, id ASC`,
        [conversationId, accountId, limit]
      )
      return result.rows
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Ligações por dia no período — alimenta a série "Ligações" do gráfico de
   * atendimento.
   *
   * Separa FEITAS (outbound) de RECEBIDAS (inbound) porque medem coisas
   * diferentes: ligação feita é esforço do corretor, ligação recebida é
   * demanda do cliente. Somar as duas num número só esconderia as duas.
   *
   * `atendidas` conta só as que foram atendidas de fato — a mesma régua que o
   * produto já usa pra decidir se a ligação virou atendimento (>2s). Uma
   * ligação não atendida é tentativa, não conversa.
   *
   * O filtro por corretor passa por conversations.owner_user_id: messages não
   * guarda dono, quem tem é a conversa.
   */
  async getCallsByDay(
    accountId: number,
    params: { from: string; to: string; timezone?: string; userId?: number }
  ): Promise<Array<{ date: string; feitas: number; recebidas: number; atendidas: number }>> {
    const client = await this.getClient()
    try {
      await client.query("SET TIMEZONE = 'UTC'")
      const timezone = params.timezone || 'UTC'

      const values: any[] = [accountId, params.from, params.to, timezone]
      let filtroUsuario = ''
      if (params.userId) {
        values.push(params.userId)
        filtroUsuario = `AND c.owner_user_id = $${values.length}`
      }

      const result = await client.query(
        `SELECT
            timezone($4, m.sent_at AT TIME ZONE 'UTC')::date AS date,
            COUNT(*) FILTER (WHERE m.direction = 'outbound')::int AS feitas,
            COUNT(*) FILTER (WHERE m.direction = 'inbound')::int  AS recebidas,
            COUNT(*) FILTER (WHERE m.media_type = 'call_answered')::int AS atendidas
           FROM messages m
           JOIN conversations c ON c.id = m.conversation_id
          WHERE m.account_id = $1
            AND m.media_type IN ('call_missed', 'call_short', 'call_answered')
            AND timezone($4, m.sent_at AT TIME ZONE 'UTC')::date
                BETWEEN $2::date AND $3::date
            ${filtroUsuario}
          GROUP BY 1
          ORDER BY 1`,
        values
      )
      return result.rows.map((r: any) => ({
        // ::date vem como Date do pg; a UI trabalha com 'YYYY-MM-DD'.
        date: r.date instanceof Date ? r.date.toISOString().slice(0, 10) : String(r.date),
        feitas: r.feitas,
        recebidas: r.recebidas,
        atendidas: r.atendidas,
      }))
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Retorna true se a conversa teve PELO MENOS uma mensagem inbound E uma
   * outbound nas últimas `windowHours` horas. Usado pelo ChatService para
   * detectar "interação bilateral" (= 1 atendimento).
   */
  async hasBothDirectionsInWindow(accountId: number, conversationId: number, windowHours = 24): Promise<boolean> {
    const c = await this.getClient()
    try {
      const result = await c.query(
        `SELECT
            BOOL_OR(direction = 'inbound')  AS has_inbound,
            BOOL_OR(direction = 'outbound') AS has_outbound
           FROM messages
          WHERE conversation_id = $1
            AND account_id = $2
            AND sent_at >= NOW() - ($3 || ' hours')::INTERVAL`,
        [conversationId, accountId, String(windowHours)]
      )
      const row = result.rows[0]
      return Boolean(row?.has_inbound) && Boolean(row?.has_outbound)
    } finally {
      this.releaseClient(c)
    }
  }

  /**
   * Variante dia-calendario (00:00-23:59 na timezone informada, default
   * America/Sao_Paulo). Usada pra regra de 1 atendimento por conversa por
   * dia: so conta se houve inbound E outbound DENTRO do mesmo dia local.
   * Diferente de hasBothDirectionsInWindow que usa janela deslizante de N
   * horas pra tras — essa aqui respeita a virada do dia (23:59 do dia 1 +
   * 00:01 do dia 2 NAO fecham o par).
   */
  async hasBothDirectionsToday(
    accountId: number,
    conversationId: number,
    timezone = 'America/Sao_Paulo',
  ): Promise<boolean> {
    const c = await this.getClient()
    try {
      const result = await c.query(
        `SELECT
            BOOL_OR(direction = 'inbound')  AS has_inbound,
            BOOL_OR(direction = 'outbound') AS has_outbound
           FROM messages
          WHERE conversation_id = $1
            AND account_id = $2
            AND (sent_at AT TIME ZONE 'UTC' AT TIME ZONE $3)::date
                = (NOW() AT TIME ZONE 'UTC' AT TIME ZONE $3)::date`,
        [conversationId, accountId, timezone],
      )
      const row = result.rows[0]
      return Boolean(row?.has_inbound) && Boolean(row?.has_outbound)
    } finally {
      this.releaseClient(c)
    }
  }

  async findById(accountId: number, id: number): Promise<Message | null> {
    const client = await this.getClient()
    try {
      const result = await client.query(
        'SELECT * FROM messages WHERE id = $1 AND account_id = $2 LIMIT 1',
        [id, accountId],
      )
      return result.rows[0] ?? null
    } finally {
      this.releaseClient(client)
    }
  }

  async deleteById(accountId: number, id: number): Promise<boolean> {
    const client = await this.getClient()
    try {
      const result = await client.query(
        'DELETE FROM messages WHERE id = $1 AND account_id = $2 RETURNING id',
        [id, accountId],
      )
      return result.rows.length > 0
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Busca msg pelo provider_message_id (dedup do Baileys emitOwnEvents:
   * quando BRM envia via sendMessage, o Baileys reflete a msg de volta
   * como fromMe=true — sem esse lookup, duplicaria).
   */
  async findByProviderMessageId(accountId: number, providerMessageId: string): Promise<Message | null> {
    const client = await this.getClient()
    try {
      const result = await client.query(
        'SELECT * FROM messages WHERE account_id = $1 AND provider_message_id = $2 LIMIT 1',
        [accountId, providerMessageId],
      )
      return result.rows[0] ?? null
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Atualiza status de uma msg outbound pelo provider_message_id.
   * Usado quando o Baileys emite messages.update (delivered=2 ticks, read=azul).
   * Nao restringe por account porque o provider_message_id e do WhatsApp
   * (unico global) — o provider nao conhece accountId em memoria.
   */
  async updateStatusByProviderMessageId(providerMessageId: string, status: MessageStatus): Promise<boolean> {
    const client = await this.getClient()
    try {
      const result = await client.query(
        `UPDATE messages SET status = $1
         WHERE provider_message_id = $2
           AND direction = 'outbound'
           AND (
             -- so avanca o status (sent -> delivered -> read), nunca regride
             (status = 'sent' AND $1 IN ('delivered','read','failed'))
             OR (status = 'delivered' AND $1 IN ('read','failed'))
           )
         RETURNING id`,
        [status, providerMessageId],
      )
      return result.rows.length > 0
    } finally {
      this.releaseClient(client)
    }
  }

  async create(
    accountId: number,
    input: {
      conversation_id: number
      direction: MessageDirection
      content: string
      media_url?: string | null
      status?: MessageStatus
      provider_message_id?: string | null
      /**
       * Tipo semântico da mensagem. Para ligações é o que permite desenhar o
       * card de chamada e contá-las — antes isso se perdia e a ligação virava
       * texto comum.
       */
      media_type?: string | null
      /** Duração da ligação atendida, em segundos. */
      call_duration_sec?: number | null
    }
  ): Promise<Message> {
    const client = await this.getClient()
    try {
      const result = await client.query(
        `INSERT INTO messages (
           account_id, conversation_id, direction, content, media_url, status,
           provider_message_id, media_type, call_duration_sec
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
        [
          accountId,
          input.conversation_id,
          input.direction,
          input.content,
          input.media_url ?? null,
          input.status ?? (input.direction === 'inbound' ? 'received' : 'sent'),
          input.provider_message_id ?? null,
          input.media_type ?? null,
          input.call_duration_sec ?? null,
        ]
      )
      return result.rows[0]
    } finally {
      this.releaseClient(client)
    }
  }
}
