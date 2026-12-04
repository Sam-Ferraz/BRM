import { BaseRepository } from './base-repository.js'
import type { AiAgentConfig } from '../types/index.js'

/**
 * Configuracao do agente de IA de pre-atendimento por account.
 *
 * Uma config por conta (UNIQUE em account_id). Se a conta ainda nao tem,
 * findByAccount retorna null e o caller cria com upsert ao abrir
 * /config/ai-pre-atendimento ou ao ativar o modulo.
 */
export class AiAgentConfigRepository extends BaseRepository {
  async findByAccount(accountId: number): Promise<AiAgentConfig | null> {
    const client = await this.getClient()
    try {
      const res = await client.query(
        'SELECT * FROM ai_agent_configs WHERE account_id = $1 LIMIT 1',
        [accountId]
      )
      return res.rows[0] ?? null
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Cria com defaults sensatos. Chamado pela primeira vez em que a conta
   * ativa o modulo ai_pre_atendimento.
   */
  async createDefault(
    accountId: number,
    agentUserId: number | null,
    systemPrompt: string
  ): Promise<AiAgentConfig> {
    const client = await this.getClient()
    try {
      const res = await client.query(
        `INSERT INTO ai_agent_configs (account_id, agent_user_id, system_prompt)
         VALUES ($1, $2, $3)
         RETURNING *`,
        [accountId, agentUserId, systemPrompt]
      )
      return res.rows[0]
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Patch dinamico: so atualiza colunas presentes em data. Preserva account_id
   * e agent_user_id (esses so sao setados na criacao).
   */
  async update(
    accountId: number,
    data: Partial<Omit<AiAgentConfig, 'id' | 'account_id' | 'agent_user_id' | 'created_at' | 'updated_at'>>
  ): Promise<AiAgentConfig | null> {
    const client = await this.getClient()
    try {
      const fields: string[] = []
      const values: unknown[] = []
      let idx = 1
      const editable = [
        'enabled',
        'agent_name',
        'system_prompt',
        'business_context',
        'handoff_rules',
        'business_hours',
        'model',
        'temperature',
      ] as const
      for (const key of editable) {
        if (data[key] !== undefined) {
          fields.push(`${key} = $${idx++}`)
          values.push(data[key])
        }
      }
      if (fields.length === 0) {
        return this.findByAccount(accountId)
      }
      values.push(accountId)
      const res = await client.query(
        `UPDATE ai_agent_configs SET ${fields.join(', ')} WHERE account_id = $${idx} RETURNING *`,
        values
      )
      return res.rows[0] ?? null
    } finally {
      this.releaseClient(client)
    }
  }

  async setEnabled(accountId: number, enabled: boolean): Promise<boolean> {
    const client = await this.getClient()
    try {
      const res = await client.query(
        'UPDATE ai_agent_configs SET enabled = $1 WHERE account_id = $2',
        [enabled, accountId]
      )
      return (res.rowCount ?? 0) > 0
    } finally {
      this.releaseClient(client)
    }
  }
}
