import { BaseRepository } from './base-repository.js'
import { Deal, DealFunnelStage, QueryFilters } from '../types/index.js'

export class DealRepository extends BaseRepository {
  /**
   * Checa se existe ao menos 1 Deal na account cujo cliente bate com o
   * telefone OU nome do contato de uma conversa. Match considera variantes
   * BR 12/13 (com/sem 9) no telefone e LOWER+TRIM no nome.
   *
   * Usado pela regra de atendimento auto: so conta atendimento se o
   * contato ja esta no funil (tem negocio criado).
   */
  /**
   * True se o contato tem pelo menos um negócio DENTRO DE UM FUNIL.
   *
   * Regra do usuário (2026-12-15): o indicador de atendimento só vale para
   * conversas cujo negócio esteja cadastrado em algum funil. `pipeline_id` é
   * nullable (ver V2026_11_20_03), então negócio solto existe de verdade na
   * base — antes ele contava atendimento, e não deveria.
   *
   * O match do contato é por telefone normalizado (com as variantes BR de 12
   * e 13 dígitos, por causa do 9 depois do DDD) OU por nome exato.
   */
  async hasDealInPipelineForContact(accountId: number, contactPhone: string, contactName?: string | null): Promise<boolean> {
    const client = await this.getClient()
    try {
      const digits = (contactPhone || '').replace(/\D/g, '')
      // Variantes BR: 13 dig <-> 12 dig (com/sem 9 apos DDD)
      const variants: string[] = [digits]
      if (digits.length === 13 && digits.startsWith('55')) {
        variants.push(digits.slice(0, 4) + digits.slice(5))
      } else if (digits.length === 12 && digits.startsWith('55')) {
        variants.push(digits.slice(0, 4) + '9' + digits.slice(4))
      }
      const nameNormalized = (contactName || '').trim().toLowerCase()
      const result = await client.query(
        `SELECT 1 FROM deals d
         WHERE d.account_id = $1
           -- Negócio precisa estar em algum funil pra contar atendimento
           AND d.pipeline_id IS NOT NULL
           AND (
             -- (A) match por telefone normalizado (variantes BR)
             (d.client_phone IS NOT NULL AND d.client_phone <> ''
              AND REGEXP_REPLACE(d.client_phone, '[^0-9]', '', 'g') = ANY($2::text[]))
             -- (B) OU match por nome exato (case-insensitive, trim)
             OR ($3 <> '' AND LOWER(TRIM(d.client)) = $3)
           )
         LIMIT 1`,
        [accountId, variants, nameNormalized],
      )
      return result.rows.length > 0
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Os negocios em funil daquele contato — mesma regra de match do
   * hasDealInPipelineForContact, so que devolvendo quem sao em vez de um
   * booleano. Existe pra tela de conversa poder AGIR sobre o negocio
   * (hoje: excluir), e nao so mostrar o selo.
   *
   * Devolve lista porque o match por telefone/nome pode pegar mais de um:
   * nada impede o mesmo cliente ter dois negocios em funis diferentes.
   * Quem chama decide o que fazer com isso — a UI pergunta qual.
   */
  async findDealsInPipelineForContact(
    accountId: number,
    contactPhone: string,
    contactName?: string | null,
  ): Promise<Array<{ id: number; client: string; status: string; gsv: string | null }>> {
    const client = await this.getClient()
    try {
      const digits = (contactPhone || '').replace(/\D/g, '')
      const variants: string[] = [digits]
      if (digits.length === 13 && digits.startsWith('55')) {
        variants.push(digits.slice(0, 4) + digits.slice(5))
      } else if (digits.length === 12 && digits.startsWith('55')) {
        variants.push(digits.slice(0, 4) + '9' + digits.slice(4))
      }
      const nameNormalized = (contactName || '').trim().toLowerCase()
      const result = await client.query(
        `SELECT d.id, d.client, d.status, d.gsv FROM deals d
         WHERE d.account_id = $1
           AND d.pipeline_id IS NOT NULL
           AND (
             (d.client_phone IS NOT NULL AND d.client_phone <> ''
              AND REGEXP_REPLACE(d.client_phone, '[^0-9]', '', 'g') = ANY($2::text[]))
             OR ($3 <> '' AND LOWER(TRIM(d.client)) = $3)
           )
         ORDER BY d.created_at DESC`,
        [accountId, variants, nameNormalized],
      )
      return result.rows
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * O que SOME junto se este negocio for apagado.
   *
   * Existe porque o DELETE em deals cascateia: propostas, VENDAS, contratos,
   * etiquetas e historico de transferencia vao embora com ele, sem aviso do
   * banco. Atendimentos, eventos de agenda e leads so perdem o vinculo
   * (ON DELETE SET NULL) e continuam existindo.
   *
   * A UI usa isso pra confirmacao dizer o que vai ser destruido em vez de um
   * "tem certeza?" generico. Apagar um negocio fechado sem avisar que a venda
   * vai junto seria apagar historico financeiro em silencio.
   */
  async countDeleteImpact(
    accountId: number,
    id: number,
  ): Promise<{
    propostas: number
    vendas: number
    contratos: number
    etiquetas: number
    atendimentos: number
    eventosAgenda: number
  } | null> {
    const client = await this.getClient()
    try {
      // Confere tenancy ANTES de contar: negocio de outra conta nao existe
      // pra quem perguntou, e nao pode nem vazar contagem.
      const dono = await client.query(
        'SELECT 1 FROM deals WHERE id = $1 AND account_id = $2',
        [id, accountId],
      )
      if (dono.rows.length === 0) return null

      const r = await client.query(
        `SELECT
           (SELECT COUNT(*) FROM proposals       WHERE deal_id = $1) AS propostas,
           (SELECT COUNT(*) FROM sales           WHERE deal_id = $1) AS vendas,
           (SELECT COUNT(*) FROM contracts       WHERE deal_id = $1) AS contratos,
           -- deal_labels e o CATALOGO de etiquetas da conta; o vinculo com o
           -- negocio vive em deal_label_assignments. Contar no catalogo daria
           -- erro de coluna inexistente.
           (SELECT COUNT(*) FROM deal_label_assignments WHERE deal_id = $1) AS etiquetas,
           (SELECT COUNT(*) FROM appointments    WHERE deal_id = $1) AS atendimentos,
           (SELECT COUNT(*) FROM calendar_events WHERE deal_id = $1) AS eventos_agenda`,
        [id],
      )
      const row = r.rows[0]
      return {
        propostas: Number(row.propostas),
        vendas: Number(row.vendas),
        contratos: Number(row.contratos),
        etiquetas: Number(row.etiquetas),
        atendimentos: Number(row.atendimentos),
        eventosAgenda: Number(row.eventos_agenda),
      }
    } finally {
      this.releaseClient(client)
    }
  }

  async findAll(accountId: number, filters: QueryFilters = {}, userId?: number): Promise<Deal[]> {
    const client = await this.getClient()
    try {
      const { search, status, sortBy, sortOrder, pipelineId } = filters as any
      let query = 'SELECT * FROM deals WHERE account_id = $1'
      const params: any[] = [accountId]
      let paramCount = 2

      // Filter by user_id if provided
      if (userId) {
        query += ` AND user_id = $${paramCount}`
        params.push(userId)
        paramCount++
      }

      if (search) {
        // Search by client name or gsv (cast to text for partial match)
        query += ` AND (client ILIKE $${paramCount} OR gsv::text ILIKE $${paramCount})`
        params.push(`%${search}%`)
        paramCount++
      }

      if (status && status !== 'Todos') {
        query += ` AND status = $${paramCount}`
        params.push(status)
        paramCount++
      }

      // Filtro por funil (pipeline). Multi-pipeline: kanban carrega so
      // os deals do funil ativo. Se nao passar pipelineId, retorna todos
      // (comportamento legado pra queries que nao foram atualizadas).
      if (pipelineId != null) {
        query += ` AND pipeline_id = $${paramCount}`
        params.push(pipelineId)
        paramCount++
      }

      if (sortBy) {
        const validColumns = ['client', 'gsv', 'status', 'origin_date', 'updated_at', 'created_at']
        if (validColumns.includes(sortBy)) {
          const order = sortOrder === 'desc' ? 'DESC' : 'ASC'
          query += ` ORDER BY ${sortBy} ${order} NULLS LAST`
        }
      } else {
        // Default: mais recentemente editado no topo (updated_at DESC).
        // Fallback pra origin_date quando updated_at é NULL (deals antigos).
        query += ' ORDER BY COALESCE(updated_at, origin_date::timestamp) DESC NULLS LAST'
      }

      const result = await client.query(query, params)
      return result.rows
    } finally {
      this.releaseClient(client)
    }
  }

  async create(accountId: number, deal: Omit<Deal, 'id' | 'created_at' | 'updated_at'>): Promise<Deal> {
    const client = await this.getClient()
    try {
      // Se nao veio pipeline_id, cai no funil default (is_default=true) da
      // conta — mantem compat com codigo antigo que ainda nao passa pipeline.
      let resolvedPipelineId: number | null = deal.pipeline_id ?? null
      if (resolvedPipelineId == null) {
        const def = await client.query(
          'SELECT id FROM pipelines WHERE account_id = $1 AND is_default = TRUE LIMIT 1',
          [accountId]
        )
        resolvedPipelineId = def.rows[0]?.id ?? null
      }
      const result = await client.query(
        `INSERT INTO deals (
          account_id,
          client,
          origin_date,
          description,
          lead_data,
          client_phone,
          client_origin,
          purpose,
          deal_type,
          gsv,
          property_name,
          status,
          user_id,
          pipeline_id
        ) VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING *`,
        [
          accountId,
          deal.client,
          deal.origin_date || null,
          deal.description || null,
          deal.lead_data || null,
          deal.client_phone || null,
          deal.client_origin || null,
          deal.purpose || null,
          deal.deal_type || null,
          deal.gsv,
          deal.property_name || null,
          deal.status,
          deal.user_id,
          resolvedPipelineId,
        ]
      )
      return result.rows[0]
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Update parcial de status apenas — usado pelo ContractService pra mover
   * o deal pra 'contract' ou 'sold' sem precisar do payload completo.
   */
  async updateStatus(accountId: number, id: number, status: string): Promise<Deal | null> {
    const client = await this.getClient()
    try {
      // status_changed_at só avança quando o status REALMENTE muda. O lado
      // direito do SET enxerga os valores ANTIGOS da linha, então comparar
      // `status` com $1 aqui compara o que estava gravado com o que chega.
      const result = await client.query(
        `UPDATE deals SET
           status = $1,
           status_changed_at = CASE
             WHEN status IS DISTINCT FROM $1 THEN NOW()
             ELSE status_changed_at
           END,
           updated_at = NOW()
         WHERE id = $2 AND account_id = $3 RETURNING *`,
        [status, id, accountId]
      )
      return result.rows[0] || null
    } finally {
      this.releaseClient(client)
    }
  }

  async update(accountId: number, id: number, deal: Omit<Deal, 'id' | 'created_at' | 'updated_at'>): Promise<Deal | null> {
    const client = await this.getClient()
    try {
      // Se pipeline_id nao foi passado, preserva o valor atual (COALESCE).
      // Se foi passado (inclusive null explicito pra "sem funil"), atualiza.
      const result = await client.query(
        `UPDATE deals SET
          client = $1,
          origin_date = $2::date,
          description = $3,
          client_phone = $4,
          client_origin = $5,
          purpose = $6,
          deal_type = $7,
          gsv = $8,
          property_name = $9,
          status = $10,
          -- Mesma regra do updateStatus: editar o negócio sem mudar de etapa
          -- NÃO pode zerar o contador de dias na etapa.
          status_changed_at = CASE
            WHEN status IS DISTINCT FROM $10 THEN CURRENT_TIMESTAMP
            ELSE status_changed_at
          END,
          pipeline_id = COALESCE($11, pipeline_id),
          updated_at = CURRENT_TIMESTAMP
        WHERE id = $12 AND account_id = $13 RETURNING *`,
        [
          deal.client,
          deal.origin_date || null,
          deal.description || null,
          deal.client_phone || null,
          deal.client_origin || null,
          deal.purpose || null,
          deal.deal_type || null,
          deal.gsv,
          deal.property_name || null,
          deal.status,
          deal.pipeline_id ?? null,
          id,
          accountId,
        ]
      )
      // Nota: lead_data NAO e sobrescrito no UPDATE — e read-only pelo
      // corretor. So o webhook/importacao inicial popula esse campo.
      return result.rows.length > 0 ? result.rows[0] : null
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Sincroniza o telefone de todos os deals de um cliente quando o
   * ClientService atualiza o cadastro. Como o vinculo hoje e por nome
   * (deal.client = client.name), fazemos UPDATE em cascata escopado por
   * account + nome. Se o nome mudou tambem, o caller deve passar o nome
   * ANTIGO em oldClientName.
   */
  async syncPhoneByClientName(
    accountId: number,
    clientName: string,
    newPhone: string | null
  ): Promise<number> {
    const client = await this.getClient()
    try {
      const result = await client.query(
        `UPDATE deals
            SET client_phone = $1,
                updated_at = CURRENT_TIMESTAMP
          WHERE account_id = $2 AND client = $3`,
        [newPhone, accountId, clientName]
      )
      return result.rowCount ?? 0
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Transfere o Negócio pra outra pessoa da equipe (fluxo SDR → corretor).
   *
   * Troca o dono e grava o histórico na MESMA transação: se o insert do
   * histórico falhar, a troca de dono volta atrás. Transferência sem rastro
   * é pior do que transferência nenhuma — numa imobiliária isso decide
   * comissão.
   *
   * Devolve null se o negócio não existe nessa conta.
   */
  async transfer(
    accountId: number,
    dealId: number,
    toUserId: number,
    performedBy: number,
    note?: string | null
  ): Promise<Deal | null> {
    return this.withTransaction(async (client) => {
      // FOR UPDATE: duas transferências simultâneas do mesmo negócio
      // gravariam dois históricos com a mesma origem, mentindo sobre a
      // cadeia. O lock serializa e a segunda enxerga o dono novo.
      const atual = await client.query<{ user_id: number | null }>(
        'SELECT user_id FROM deals WHERE id = $1 AND account_id = $2 FOR UPDATE',
        [dealId, accountId]
      )
      if (atual.rows.length === 0) return null
      const fromUserId = atual.rows[0].user_id

      // Transferir pra quem já é dono não é erro, mas também não é evento:
      // devolve o negócio sem sujar o histórico com uma linha inócua.
      if (fromUserId === toUserId) {
        const inalterado = await client.query<Deal>(
          'SELECT * FROM deals WHERE id = $1 AND account_id = $2',
          [dealId, accountId]
        )
        return inalterado.rows[0] ?? null
      }

      const atualizado = await client.query<Deal>(
        `UPDATE deals SET user_id = $1, updated_at = CURRENT_TIMESTAMP
          WHERE id = $2 AND account_id = $3 RETURNING *`,
        [toUserId, dealId, accountId]
      )

      await client.query(
        `INSERT INTO deal_transfers
           (account_id, deal_id, from_user_id, to_user_id, performed_by, note)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [accountId, dealId, fromUserId, toUserId, performedBy, note ?? null]
      )

      return atualizado.rows[0] ?? null
    })
  }

  /** Um Negócio pelo id, escopado na conta. */
  async findById(accountId: number, id: number): Promise<Deal | null> {
    const client = await this.getClient()
    try {
      const result = await client.query<Deal>(
        'SELECT * FROM deals WHERE id = $1 AND account_id = $2',
        [id, accountId]
      )
      return result.rows[0] ?? null
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * O destinatário existe, está ATIVO e é da mesma conta?
   *
   * Sem essa checagem dava pra transferir um cliente pra um id qualquer —
   * inclusive de outra imobiliária — e o negócio sumiria do sistema, já que
   * a listagem filtra por dono.
   */
  async isActiveUserOfAccount(accountId: number, userId: number): Promise<boolean> {
    const client = await this.getClient()
    try {
      const result = await client.query(
        'SELECT 1 FROM users WHERE id = $1 AND account_id = $2 AND active = TRUE LIMIT 1',
        [userId, accountId]
      )
      return result.rows.length > 0
    } finally {
      this.releaseClient(client)
    }
  }

  /** Histórico de transferências de um Negócio, mais recente primeiro. */
  async listTransfers(accountId: number, dealId: number): Promise<Array<{
    id: number
    from_user_name: string | null
    to_user_name: string | null
    performed_by_name: string | null
    note: string | null
    created_at: string
  }>> {
    const client = await this.getClient()
    try {
      const result = await client.query(
        `SELECT t.id,
                uf.name AS from_user_name,
                ut.name AS to_user_name,
                up.name AS performed_by_name,
                t.note,
                t.created_at
           FROM deal_transfers t
           LEFT JOIN users uf ON uf.id = t.from_user_id
           LEFT JOIN users ut ON ut.id = t.to_user_id
           LEFT JOIN users up ON up.id = t.performed_by
          WHERE t.account_id = $1 AND t.deal_id = $2
          ORDER BY t.created_at DESC`,
        [accountId, dealId]
      )
      return result.rows
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Contagem de REPASSES (transferências) no período — o número da operação
   * do SDR no BI.
   *
   * Conta pelo FLUXO DO CLIENTE, não por quem clicou: "repassou" é
   * `from_user_id` (o cliente saiu da mão dele) e "recebeu" é `to_user_id`.
   * Quando um gerente remaneja entre dois corretores, o repasse é creditado
   * aos dois corretores, não ao gerente — senão a produtividade do SDR ficaria
   * errada toda vez que a gerência mexesse na carteira. Quem apertou o botão
   * fica em `performed_by`, para auditoria, e não entra nesta conta.
   *
   * `sent` e `received` só existem quando há um corretor filtrado — sem
   * filtro eles não significam nada (todo repasse tem origem e destino), por
   * isso voltam null em vez de repetir o total.
   */
  async getTransferStats(accountId: number, params?: {
    from?: string
    to?: string
    timezone?: string
    /** Filtro "por corretor" do BI. Ausente = conta inteira. */
    userId?: number
  }): Promise<{ total: number; sent: number | null; received: number | null }> {
    const client = await this.getClient()
    try {
      await client.query("SET TIMEZONE = 'UTC'")

      const conditions: string[] = ['account_id = $1']
      const values: any[] = [accountId]
      let p = 2

      if (params?.from && params?.to) {
        // created_at é o instante do repasse. Sem converter pro fuso da conta,
        // um repasse das 22h entraria no dia seguinte.
        const timezone = params.timezone || 'UTC'
        conditions.push(
          `timezone($${p + 2}, created_at AT TIME ZONE 'UTC')::date BETWEEN $${p}::date AND $${p + 1}::date`
        )
        values.push(params.from, params.to, timezone)
        p += 3
      }

      if (params?.userId) {
        conditions.push(`(from_user_id = $${p} OR to_user_id = $${p})`)
        values.push(params.userId)
      }

      const alvo = params?.userId ? `$${p}` : 'NULL::int'
      const result = await client.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE from_user_id = ${alvo})::int AS sent,
                COUNT(*) FILTER (WHERE to_user_id   = ${alvo})::int AS received
           FROM deal_transfers
          WHERE ${conditions.join(' AND ')}`,
        values
      )

      const row = result.rows[0] ?? { total: 0, sent: 0, received: 0 }
      return {
        total: row.total ?? 0,
        sent: params?.userId ? (row.sent ?? 0) : null,
        received: params?.userId ? (row.received ?? 0) : null,
      }
    } finally {
      this.releaseClient(client)
    }
  }

  async delete(accountId: number, id: number): Promise<boolean> {
    const client = await this.getClient()
    try {
      const result = await client.query(
        'DELETE FROM deals WHERE id = $1 AND account_id = $2 RETURNING *',
        [id, accountId]
      )
      return result.rows.length > 0
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Focused setter used when an accepted proposal needs to push its value
   * into the deal's VGV (gsv). Returns true if a row was updated.
   */
  async updateGsv(accountId: number, id: number, gsv: string | number): Promise<boolean> {
    const client = await this.getClient()
    try {
      const result = await client.query(
        'UPDATE deals SET gsv = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 AND account_id = $3 RETURNING id',
        [gsv, id, accountId]
      )
      return result.rows.length > 0
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Focused setter used when a proposal carries a different property than the
   * deal currently has — the latest write from the proposal form wins.
   */
  async updatePropertyName(accountId: number, id: number, propertyName: string | null): Promise<boolean> {
    const client = await this.getClient()
    try {
      const result = await client.query(
        'UPDATE deals SET property_name = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 AND account_id = $3 RETURNING id',
        [propertyName ?? null, id, accountId]
      )
      return result.rows.length > 0
    } finally {
      this.releaseClient(client)
    }
  }

  async getCount(accountId: number, userId?: number): Promise<number> {
    const client = await this.getClient()
    try {
      let query = 'SELECT COUNT(*) as count FROM deals WHERE account_id = $1'
      const params: any[] = [accountId]

      if (userId) {
        query += ' AND user_id = $2'
        params.push(userId)
      }

      const result = await client.query(query, params)
      return parseInt(result.rows[0].count)
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Conta deals ATIVOS — todos exceto os descartados (4 variantes de discarded_*).
   * Vendidos entram (o negócio existe, tá finalizado com sucesso), só descartes
   * saem por serem terminal-negativo.
   */
  async getActiveCount(accountId: number, userId?: number): Promise<number> {
    const client = await this.getClient()
    try {
      let query = `SELECT COUNT(*) as count FROM deals WHERE account_id = $1 AND status NOT LIKE 'discarded_%'`
      const params: any[] = [accountId]

      if (userId) {
        query += ' AND user_id = $2'
        params.push(userId)
      }

      const result = await client.query(query, params)
      return parseInt(result.rows[0].count)
    } finally {
      this.releaseClient(client)
    }
  }

  async findWithoutOpenFollowUps(accountId: number, userId?: number): Promise<Deal[]> {
    const client = await this.getClient()
    try {
      // Find deals that are active (not sold/discarded) and have no appointments with open follow-ups for the same client
      const query = `
        SELECT DISTINCT d.*
        FROM deals d
        WHERE d.account_id = $1
          AND d.status NOT IN ('sold', 'discarded')
          ${userId ? 'AND d.user_id = $2' : ''}
          AND NOT EXISTS (
            SELECT 1
            FROM appointments a
            INNER JOIN follow_ups f ON a.id = f.appointment_id
            WHERE a.client = d.client
              AND a.account_id = $1
              AND f.completed = false
              ${userId ? 'AND a.user_id = $2' : ''}
          )
        ORDER BY d.origin_date DESC NULLS LAST
      `
      const params: any[] = userId ? [accountId, userId] : [accountId]
      const result = await client.query(query, params)
      return result.rows
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Counts deals grouped by status across ALL users of the account (company-wide).
   * Returns one row per status that exists in the table — including
   * the discarded_* statuses. Frontend decides which go in the funnel
   * and which go in the "discarded" section.
   *
   * If `from` / `to` are provided, the count is restricted to deals
   * whose chosen `dateField` falls inside that inclusive range. `origin_date`
   * is a DATE column and is compared directly; `created_at` is a TIMESTAMP
   * and is interpreted in the requested timezone before comparison.
   */
  async getFunnelByStatus(accountId: number, params?: {
    from?: string
    to?: string
    timezone?: string
    dateField?: 'origin_date' | 'created_at'
    /** Filtro "por corretor" do BI. Ausente = conta inteira (padrão histórico). */
    userId?: number
  }): Promise<DealFunnelStage[]> {
    const client = await this.getClient()
    try {
      await client.query("SET TIMEZONE = 'UTC'")

      const conditions: string[] = ['status IS NOT NULL', 'account_id = $1']
      const values: any[] = [accountId]
      let p = 2

      if (params?.userId) {
        conditions.push(`user_id = $${p}`)
        values.push(params.userId)
        p++
      }

      if (params?.from && params?.to) {
        const dateField = params.dateField === 'created_at' ? 'created_at' : 'origin_date'
        if (dateField === 'origin_date') {
          conditions.push(`origin_date BETWEEN $${p}::date AND $${p + 1}::date`)
          values.push(params.from, params.to)
          p += 2
        } else {
          const timezone = params.timezone || 'UTC'
          conditions.push(
            `timezone($${p + 2}, created_at AT TIME ZONE 'UTC')::date BETWEEN $${p}::date AND $${p + 1}::date`
          )
          values.push(params.from, params.to, timezone)
          p += 3
        }
      }

      const query = `
        SELECT status, COUNT(*)::int AS count
        FROM deals
        WHERE ${conditions.join(' AND ')}
        GROUP BY status
      `
      const result = await client.query(query, values)
      return result.rows.map(row => ({
        status: row.status,
        count: row.count
      }))
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Performance dos Negócios agregados por origem do cliente (client_origin).
   *
   * Para cada origem devolve contagens em 4 estágios do funil:
   *   - service_count  → status = 'service' (Atendimento)
   *   - visit_count    → status = 'visit_done' (Visita realizada)
   *   - proposal_count → proposal
   *   - sale_count     → sold
   *
   * O front usa isso pra montar um radar (eixos = origens, séries = estágios
   * selecionados). Sem filtro de período por enquanto — vai ler tudo do
   * account atual, o front só precisa dessa foto agregada.
   */
  async getPerformanceByOrigin(accountId: number, userId?: number): Promise<Array<{
    origin: string
    service_count: number
    visit_count: number
    proposal_count: number
    sale_count: number
  }>> {
    const client = await this.getClient()
    try {
      const values: any[] = [accountId]
      let userClause = ''
      if (userId) {
        values.push(userId)
        userClause = ` AND user_id = $${values.length}`
      }

      const query = `
        SELECT
          COALESCE(client_origin::text, 'unknown') AS origin,
          COUNT(*) FILTER (WHERE status = 'service')::int AS service_count,
          COUNT(*) FILTER (WHERE status = 'visit_done')::int AS visit_count,
          COUNT(*) FILTER (WHERE status = 'proposal')::int AS proposal_count,
          COUNT(*) FILTER (WHERE status = 'sold')::int AS sale_count
        FROM deals
        WHERE account_id = $1${userClause}
        GROUP BY 1
        ORDER BY 1
      `
      const result = await client.query(query, values)
      return result.rows
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Retorna os IDs dos Negócios que estão em "atraso de cadência".
   *
   * Regra (definida pelo produto):
   *   - Só se aplica a leads (client_origin='online_lead')
   *   - Só nos primeiros 8 dias desde origin_date (aceite na carteira)
   *   - Só se ainda não há nenhum atendimento RESPONDIDO (bilateral) — ou seja,
   *     o cliente ainda não retornou; ele continua "frio"
   *   - E se a quantidade de tentativas (atendimentos NÃO realizados) for
   *     MENOR que a quantidade de dias em carteira. Ex: 4 dias na carteira,
   *     só 2 tentativas → precisa de cadência (deveria haver ≥4).
   *
   * Retorna array de deal_ids junto de attempts e days_in_wallet — útil pra
   * tooltip futura. Query única, agregação no banco, sem N+1.
   */
  async getDealsNeedingCadence(accountId: number, userId?: number): Promise<Array<{
    deal_id: number
    attempts: number
    days_in_wallet: number
  }>> {
    const client = await this.getClient()
    try {
      const conditions: string[] = [
        'd.account_id = $1',
        "d.client_origin = 'online_lead'",
        "d.origin_date IS NOT NULL",
        "(CURRENT_DATE - d.origin_date) BETWEEN 0 AND 8",
      ]
      const values: any[] = [accountId]
      let p = 2
      if (userId) {
        conditions.push(`d.user_id = $${p}`)
        values.push(userId)
        p++
      }

      const query = `
        SELECT
          d.id AS deal_id,
          (CURRENT_DATE - d.origin_date)::int AS days_in_wallet,
          COALESCE(SUM(CASE WHEN a.answered = false THEN 1 ELSE 0 END), 0)::int AS attempts,
          COALESCE(SUM(CASE WHEN a.answered = true  THEN 1 ELSE 0 END), 0)::int AS answered_count
        FROM deals d
        LEFT JOIN appointments a ON a.deal_id = d.id
        WHERE ${conditions.join(' AND ')}
        GROUP BY d.id, d.origin_date
        HAVING COALESCE(SUM(CASE WHEN a.answered = true  THEN 1 ELSE 0 END), 0) = 0
           AND COALESCE(SUM(CASE WHEN a.answered = false THEN 1 ELSE 0 END), 0)
               < (CURRENT_DATE - d.origin_date)::int
      `
      const result = await client.query(query, values)
      return result.rows.map(row => ({
        deal_id: row.deal_id,
        attempts: row.attempts,
        days_in_wallet: row.days_in_wallet,
      }))
    } finally {
      this.releaseClient(client)
    }
  }
}
