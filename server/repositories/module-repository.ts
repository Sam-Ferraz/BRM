import { BaseRepository } from './base-repository.js'
import type { Module, AccountModule } from '../types/index.js'

/**
 * Repositorio do catalogo de modulos + vínculo com accounts.
 *
 * - `modules`: catalogo global (sem account_id). Super-admin edita via
 *   /api/modules; LP consulta via /api/public/modules (so os active).
 * - `account_modules`: associacao. Metodos enable/disable sao idempotentes
 *   e preservam historico (soft disable via disabled_at).
 */
export class ModuleRepository extends BaseRepository {
  // --- Catalogo ---

  async listAll(): Promise<Module[]> {
    const client = await this.getClient()
    try {
      const res = await client.query(
        `SELECT * FROM modules ORDER BY display_order ASC, id ASC`
      )
      return res.rows
    } finally {
      this.releaseClient(client)
    }
  }

  async listActive(): Promise<Module[]> {
    const client = await this.getClient()
    try {
      const res = await client.query(
        `SELECT * FROM modules WHERE active = TRUE ORDER BY display_order ASC, id ASC`
      )
      return res.rows
    } finally {
      this.releaseClient(client)
    }
  }

  async findById(id: number): Promise<Module | null> {
    const client = await this.getClient()
    try {
      const res = await client.query(`SELECT * FROM modules WHERE id = $1 LIMIT 1`, [id])
      return res.rows[0] ?? null
    } finally {
      this.releaseClient(client)
    }
  }

  async findBySlug(slug: string): Promise<Module | null> {
    const client = await this.getClient()
    try {
      const res = await client.query(`SELECT * FROM modules WHERE slug = $1 LIMIT 1`, [slug])
      return res.rows[0] ?? null
    } finally {
      this.releaseClient(client)
    }
  }

  async create(data: Omit<Module, 'id' | 'created_at' | 'updated_at'>): Promise<Module> {
    const client = await this.getClient()
    try {
      const res = await client.query(
        `INSERT INTO modules (slug, name, description, price_cents, is_base, active, display_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [
          data.slug,
          data.name,
          data.description ?? null,
          data.price_cents ?? 0,
          data.is_base ?? false,
          data.active ?? true,
          data.display_order ?? 0,
        ]
      )
      return res.rows[0]
    } finally {
      this.releaseClient(client)
    }
  }

  async update(id: number, data: Partial<Omit<Module, 'id' | 'created_at' | 'updated_at' | 'slug'>>): Promise<Module | null> {
    const client = await this.getClient()
    try {
      // Patch dinamico: so atualiza colunas presentes em data.
      const fields: string[] = []
      const values: any[] = []
      let idx = 1
      for (const key of ['name', 'description', 'price_cents', 'is_base', 'active', 'display_order'] as const) {
        if (data[key] !== undefined) {
          fields.push(`${key} = $${idx++}`)
          values.push(data[key])
        }
      }
      if (fields.length === 0) {
        return this.findById(id)
      }
      values.push(id)
      const res = await client.query(
        `UPDATE modules SET ${fields.join(', ')} WHERE id = $${idx} RETURNING *`,
        values
      )
      return res.rows[0] ?? null
    } finally {
      this.releaseClient(client)
    }
  }

  async delete(id: number): Promise<boolean> {
    const client = await this.getClient()
    try {
      const res = await client.query(`DELETE FROM modules WHERE id = $1`, [id])
      return (res.rowCount ?? 0) > 0
    } finally {
      this.releaseClient(client)
    }
  }

  // --- Association ---

  /**
   * Lista modulos ativos de uma conta. Inclui campos do catalogo (nome,
   * preco) alem de account_modules.
   */
  async listByAccount(accountId: number): Promise<Module[]> {
    const client = await this.getClient()
    try {
      const res = await client.query(
        `SELECT m.*
           FROM modules m
           JOIN account_modules am ON am.module_id = m.id
          WHERE am.account_id = $1
            AND am.disabled_at IS NULL
          ORDER BY m.display_order ASC`,
        [accountId]
      )
      return res.rows
    } finally {
      this.releaseClient(client)
    }
  }

  async enableForAccount(accountId: number, moduleId: number): Promise<AccountModule> {
    const client = await this.getClient()
    try {
      // Reativa se ja existia (disabled_at IS NOT NULL) ou cria do zero.
      const res = await client.query(
        `INSERT INTO account_modules (account_id, module_id)
           VALUES ($1, $2)
           ON CONFLICT (account_id, module_id)
           DO UPDATE SET disabled_at = NULL, enabled_at = CURRENT_TIMESTAMP
         RETURNING *`,
        [accountId, moduleId]
      )
      return res.rows[0]
    } finally {
      this.releaseClient(client)
    }
  }

  async disableForAccount(accountId: number, moduleId: number): Promise<boolean> {
    const client = await this.getClient()
    try {
      const res = await client.query(
        `UPDATE account_modules
            SET disabled_at = CURRENT_TIMESTAMP
          WHERE account_id = $1
            AND module_id = $2
            AND disabled_at IS NULL`,
        [accountId, moduleId]
      )
      return (res.rowCount ?? 0) > 0
    } finally {
      this.releaseClient(client)
    }
  }
}
