import { BaseRepository } from './base-repository.js'
import { Conversation, ConversationWithDetails } from '../types/index.js'

/**
 * SQL: telefone em forma comparavel (so digitos; celular BR sem o 9 extra, pra
 * 13 e 12 digitos darem a mesma chave). NULL quando vazio. Comparar chaves
 * prontas deixa o banco casar por hash — par a par levava segundos.
 */
export const phoneKey = (column: string): string => {
  const digits = `REGEXP_REPLACE(${column}, '[^0-9]', '', 'g')`
  return `NULLIF(REGEXP_REPLACE(${digits}, '^(55[0-9]{2})9([0-9]{8})$', '\\1\\2'), '')`
}

/**
 * Cliente cadastrado da conversa "c": vinculo explicito ("cl_link") ou mesmo
 * telefone ("cl_phone"). LEFT: contato sem cadastro tambem aparece.
 * As queries que usam este trecho recebem a account em $1.
 */
const CLIENT_JOIN = `
  LEFT JOIN clients cl_link ON cl_link.id = c.client_id AND cl_link.account_id = $1
  LEFT JOIN (
    SELECT DISTINCT ON (${phoneKey('phone')}) ${phoneKey('phone')} AS phone_key, name
    FROM clients
    WHERE account_id = $1
    ORDER BY ${phoneKey('phone')}, id
  ) cl_phone ON cl_phone.phone_key = ${phoneKey('c.contact_phone')}`

const CLIENT_NAME = 'COALESCE(cl_link.name, cl_phone.name)'

/** O contato da conversa "c" tem negocio criado? (por telefone ou nome do cliente) */
const HAS_DEAL = `COALESCE(
  ${phoneKey('c.contact_phone')} IN (
    SELECT ${phoneKey('client_phone')} FROM deals
    WHERE account_id = $1 AND ${phoneKey('client_phone')} IS NOT NULL
  ), FALSE)
  OR COALESCE(LOWER(TRIM(${CLIENT_NAME})) IN (
    SELECT LOWER(TRIM(client)) FROM deals WHERE account_id = $1 AND client IS NOT NULL
  ), FALSE)`

export interface ConversationScope {
  /** So as conversas deste usuario. Ausente = todas da account. */
  ownerUserId?: number
  /** So conversas cujo contato ja tem negocio criado (visao do gestor). */
  onlyWithDeal?: boolean
}

export class ConversationRepository extends BaseRepository {
  /**
   * Lista conversas com cliente, dono e ultima mensagem, sempre da account do
   * request. O recorte (dono / so com negocio) e decidido pelo ChatService.
   */
  async findAll(accountId: number, scope: ConversationScope = {}): Promise<ConversationWithDetails[]> {
    const client = await this.getClient()
    try {
      const params: any[] = [accountId]
      let where = 'WHERE c.account_id = $1'
      if (scope.ownerUserId !== undefined) {
        params.push(scope.ownerUserId)
        where += ` AND c.owner_user_id = $${params.length}`
      }
      if (scope.onlyWithDeal) where += ` AND (${HAS_DEAL})`

      const result = await client.query(
        `SELECT
          c.*,
          ${CLIENT_NAME} AS client_name,
          u.name            AS owner_user_name,
          lm.content        AS last_message_preview,
          lm.direction      AS last_message_direction
        FROM conversations c
        ${CLIENT_JOIN}
        LEFT JOIN users u ON c.owner_user_id = u.id
        LEFT JOIN LATERAL (
          SELECT content, direction
          FROM messages
          WHERE conversation_id = c.id
          ORDER BY sent_at DESC, id DESC
          LIMIT 1
        ) lm ON TRUE
        ${where}
        ORDER BY c.last_message_at DESC NULLS LAST, c.id DESC`,
        params,
      )
      return result.rows
    } finally {
      this.releaseClient(client)
    }
  }

  async findById(accountId: number, id: number): Promise<ConversationWithDetails | null> {
    const client = await this.getClient()
    try {
      const result = await client.query(
        `SELECT
          c.*,
          -- so o cliente vinculado: este nome alimenta a regra do atendimento
          cl_link.name AS client_name,
          u.name  AS owner_user_name,
          (${HAS_DEAL}) AS deal_exists
        FROM conversations c
        ${CLIENT_JOIN}
        LEFT JOIN users u ON c.owner_user_id = u.id
        WHERE c.account_id = $1 AND c.id = $2`,
        [accountId, id]
      )
      return result.rows.length > 0 ? result.rows[0] : null
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Garante uma conversa única por (account, dono, contato). Se já existir,
   * retorna. Senão, cria — fazendo lookup de cliente pelo telefone do contato
   * dentro da mesma account (match frouxo: normaliza dígitos antes de comparar).
   */
  async findOrCreate(
    accountId: number,
    ownerUserId: number,
    contactPhone: string,
    contactName?: string | null
  ): Promise<Conversation> {
    const client = await this.getClient()
    try {
      // Gera variantes BR com/sem o 9 pra evitar criar conversa duplicada
      // quando o Baileys entrega msg com formato diferente do cadastrado.
      // Baileys as vezes envia wa_id sem o 9 (12 dig), outras com o 9 (13 dig).
      const normalized = contactPhone.replace(/\D/g, '')
      const variants: string[] = [normalized]
      if (normalized.length === 13 && normalized.startsWith('55')) {
        variants.push(normalized.slice(0, 4) + normalized.slice(5))
      } else if (normalized.length === 12 && normalized.startsWith('55')) {
        variants.push(normalized.slice(0, 4) + '9' + normalized.slice(4))
      }

      // Tenta achar conversa existente comparando SOMENTE OS DIGITOS do
      // contact_phone contra as variantes (antes era match literal — gap
      // que causava duplicatas: id 140 com '+5547997500009' + id 144 com
      // '+554797500009' pra mesma pessoa).
      const existing = await client.query(
        `SELECT * FROM conversations
          WHERE account_id = $1
            AND owner_user_id = $2
            AND regexp_replace(contact_phone, '\\D', '', 'g') = ANY($3::text[])
          LIMIT 1`,
        [accountId, ownerUserId, variants]
      )
      if (existing.rows.length > 0) {
        return existing.rows[0]
      }

      // Match com Cliente do CRM por telefone — compara só dígitos ignorando
      // formatacao. Mesmas variantes.
      const clientLookup = await client.query(
        `SELECT id, name FROM clients
         WHERE account_id = $1
           AND regexp_replace(COALESCE(phone, ''), '\\D', '', 'g') = ANY($2)
         LIMIT 1`,
        [accountId, variants]
      )
      const clientId = clientLookup.rows[0]?.id ?? null
      const clientName = clientLookup.rows[0]?.name ?? null

      const result = await client.query(
        `INSERT INTO conversations (account_id, owner_user_id, contact_phone, contact_name, client_id)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [accountId, ownerUserId, contactPhone, contactName ?? clientName ?? null, clientId]
      )
      return result.rows[0]
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Atualiza o ponteiro last_message_at após inserir uma mensagem. Se a
   * mensagem foi inbound, incrementa unread_count.
   */
  async touchLastMessage(
    accountId: number,
    conversationId: number,
    direction: 'inbound' | 'outbound'
  ): Promise<void> {
    const client = await this.getClient()
    try {
      if (direction === 'inbound') {
        await client.query(
          `UPDATE conversations
             SET last_message_at = CURRENT_TIMESTAMP,
                 unread_count = unread_count + 1,
                 updated_at = CURRENT_TIMESTAMP
           WHERE id = $1 AND account_id = $2`,
          [conversationId, accountId]
        )
      } else {
        await client.query(
          `UPDATE conversations
             SET last_message_at = CURRENT_TIMESTAMP,
                 updated_at = CURRENT_TIMESTAMP
           WHERE id = $1 AND account_id = $2`,
          [conversationId, accountId]
        )
      }
    } finally {
      this.releaseClient(client)
    }
  }

  async markAsRead(accountId: number, conversationId: number): Promise<void> {
    const client = await this.getClient()
    try {
      await client.query(
        'UPDATE conversations SET unread_count = 0, updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND account_id = $2',
        [conversationId, accountId]
      )
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Conta CONVERSAS com mensagem nao lida (badge do Chat): 20 mensagens do
   * mesmo cliente contam como 1. Usa o mesmo recorte do findAll, pra o numero
   * bater com a lista que a pessoa ve.
   */
  async countConversationsWithUnread(accountId: number, scope: ConversationScope = {}): Promise<number> {
    const client = await this.getClient()
    try {
      const params: any[] = [accountId]
      let where = 'WHERE c.account_id = $1 AND c.unread_count > 0'
      if (scope.ownerUserId !== undefined) {
        params.push(scope.ownerUserId)
        where += ` AND c.owner_user_id = $${params.length}`
      }
      if (scope.onlyWithDeal) where += ` AND (${HAS_DEAL})`
      const result = await client.query(
        `SELECT COUNT(*) AS total
        FROM conversations c
        ${scope.onlyWithDeal ? CLIENT_JOIN : ''}
        ${where}`,
        params,
      )
      return parseInt(result.rows[0].total)
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Apaga a conversa e (via ON DELETE CASCADE no schema de messages) todas
   * as mensagens associadas. Retorna true se apagou, false se nao existia
   * naquela account.
   */
  async deleteById(accountId: number, id: number): Promise<boolean> {
    const client = await this.getClient()
    try {
      const result = await client.query(
        'DELETE FROM conversations WHERE id = $1 AND account_id = $2',
        [id, accountId],
      )
      return (result.rowCount ?? 0) > 0
    } finally {
      this.releaseClient(client)
    }
  }
}
