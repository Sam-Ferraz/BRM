import { BaseRepository } from './base-repository.js'
import { ManagedUser, ManagedUserRole } from '../types/index.js'

/**
 * Repository ISOLADO pro módulo de gestão de usuários.
 *
 * NÃO substituir o UserRepository — este só é usado pelos serviços novos
 * (/api/users e /api/permissions). Assim os endpoints existentes (auth,
 * outros modules) continuam usando UserRepository sem risco de regressão.
 *
 * ATENÇÃO (multi-tenancy): findAll, findById, findByEmail, create e
 * countActiveAdmins NÃO filtram por `account_id` — varrem a tabela `users`
 * inteira. Num SaaS multi-conta isso mistura dados de clientes diferentes.
 * É um problema anterior a esta alteração e precisa ser corrigido; o
 * sumMonthlyGoal abaixo já nasce escopado pra não piorar o quadro.
 */
export class ManagedUserRepository extends BaseRepository {
  async findAll(): Promise<ManagedUser[]> {
    const client = await this.getClient()
    try {
      const result = await client.query<ManagedUser>(
        `SELECT id, name, email, role, active,
                monthly_goal, monthly_goal_schedules, monthly_goal_visits,
                last_login_at, created_at, updated_at
         FROM users ORDER BY active DESC, name ASC`
      )
      return result.rows
    } finally {
      this.releaseClient(client)
    }
  }

  async findById(id: number): Promise<ManagedUser | null> {
    const client = await this.getClient()
    try {
      const result = await client.query<ManagedUser>(
        `SELECT id, name, email, role, active,
                monthly_goal, monthly_goal_schedules, monthly_goal_visits,
                last_login_at, created_at, updated_at
         FROM users WHERE id = $1`,
        [id]
      )
      return result.rows[0] || null
    } finally {
      this.releaseClient(client)
    }
  }

  async findByEmail(email: string): Promise<ManagedUser | null> {
    const client = await this.getClient()
    try {
      const result = await client.query<ManagedUser>(
        `SELECT id, name, email, role, active,
                monthly_goal, monthly_goal_schedules, monthly_goal_visits,
                last_login_at, created_at, updated_at
         FROM users WHERE email = $1`,
        [email]
      )
      return result.rows[0] || null
    } finally {
      this.releaseClient(client)
    }
  }

  async create(input: {
    name: string
    email: string
    passwordHash: string
    role: ManagedUserRole
  }): Promise<ManagedUser> {
    const client = await this.getClient()
    try {
      const result = await client.query<ManagedUser>(
        `INSERT INTO users (name, email, password_hash, role, active)
         VALUES ($1, $2, $3, $4, TRUE)
         RETURNING id, name, email, role, active,
                monthly_goal, monthly_goal_schedules, monthly_goal_visits,
                last_login_at, created_at, updated_at`,
        [input.name, input.email, input.passwordHash, input.role]
      )
      return result.rows[0]
    } finally {
      this.releaseClient(client)
    }
  }

  async update(
    id: number,
    input: Partial<{
      name: string
      email: string
      role: ManagedUserRole
      active: boolean
      /** null limpa a meta ("sem meta"), que é diferente de 0. */
      monthly_goal: number | null
      monthly_goal_schedules: number | null
      monthly_goal_visits: number | null
    }>
  ): Promise<ManagedUser | null> {
    const fields: string[] = []
    const values: any[] = []
    let idx = 1
    if (input.name !== undefined)   { fields.push(`name = $${idx++}`);   values.push(input.name) }
    if (input.email !== undefined)  { fields.push(`email = $${idx++}`);  values.push(input.email) }
    if (input.role !== undefined)   { fields.push(`role = $${idx++}`);   values.push(input.role) }
    if (input.active !== undefined) { fields.push(`active = $${idx++}`); values.push(input.active) }
    if (input.monthly_goal !== undefined) {
      fields.push(`monthly_goal = $${idx++}`)
      values.push(input.monthly_goal)
    }
    if (input.monthly_goal_schedules !== undefined) {
      fields.push(`monthly_goal_schedules = $${idx++}`)
      values.push(input.monthly_goal_schedules)
    }
    if (input.monthly_goal_visits !== undefined) {
      fields.push(`monthly_goal_visits = $${idx++}`)
      values.push(input.monthly_goal_visits)
    }
    if (fields.length === 0) return this.findById(id)

    values.push(id)
    const client = await this.getClient()
    try {
      const result = await client.query<ManagedUser>(
        `UPDATE users SET ${fields.join(', ')}, updated_at = NOW()
         WHERE id = $${idx}
         RETURNING id, name, email, role, active,
                monthly_goal, monthly_goal_schedules, monthly_goal_visits,
                last_login_at, created_at, updated_at`,
        values
      )
      return result.rows[0] || null
    } finally {
      this.releaseClient(client)
    }
  }

  async updatePassword(id: number, passwordHash: string): Promise<boolean> {
    const client = await this.getClient()
    try {
      const result = await client.query(
        `UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2`,
        [passwordHash, id]
      )
      return (result.rowCount ?? 0) > 0
    } finally {
      this.releaseClient(client)
    }
  }

  /**
   * Soma das metas mensais — alimenta o card "Meta" do BI.
   *
   * Sem `userId`, soma a equipe (só usuários ATIVOS: a meta de quem saiu da
   * imobiliária não deve inflar o alvo). Com `userId`, devolve a meta daquele
   * corretor, ativo ou não — se o BI está mostrando os números dele, a meta
   * dele tem que aparecer junto.
   *
   * Diferente do resto deste repositório, esta query é escopada por
   * account_id. Ver a nota de multi-tenancy no topo da classe.
   */
  async sumMonthlyGoal(
    accountId: number,
    userId?: number
  ): Promise<{ appointments: number; schedules: number; visits: number }> {
    const client = await this.getClient()
    try {
      const values: any[] = [accountId]
      let where = 'account_id = $1 AND active = TRUE'
      if (userId) {
        values.push(userId)
        where = `account_id = $1 AND id = $2`
      }
      const result = await client.query<{
        appointments: number
        schedules: number
        visits: number
      }>(
        `SELECT
           COALESCE(SUM(monthly_goal), 0)::int           AS appointments,
           COALESCE(SUM(monthly_goal_schedules), 0)::int AS schedules,
           COALESCE(SUM(monthly_goal_visits), 0)::int    AS visits
         FROM users WHERE ${where}`,
        values
      )
      const row = result.rows[0]
      return {
        appointments: row?.appointments ?? 0,
        schedules: row?.schedules ?? 0,
        visits: row?.visits ?? 0,
      }
    } finally {
      this.releaseClient(client)
    }
  }

  async countActiveAdmins(): Promise<number> {
    const client = await this.getClient()
    try {
      const result = await client.query<{ n: number }>(
        `SELECT COUNT(*)::int AS n FROM users WHERE role = 'admin' AND active = TRUE`
      )
      return result.rows[0]?.n ?? 0
    } finally {
      this.releaseClient(client)
    }
  }
}
