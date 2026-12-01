import { ModuleRepository } from '../repositories/module-repository.js'
import type { Module } from '../types/index.js'

export class ModuleService {
  constructor(private repo: ModuleRepository) {}

  // --- Catalogo ---

  listAll(): Promise<Module[]> {
    return this.repo.listAll()
  }

  /** Publico — usado pela LP pra renderizar "monte seu plano". */
  listPublic(): Promise<Module[]> {
    return this.repo.listActive()
  }

  async create(data: any): Promise<Module> {
    this.validate(data, true)
    const existing = await this.repo.findBySlug(data.slug)
    if (existing) {
      throw new Error(`Slug ja existe: ${data.slug}`)
    }
    return this.repo.create({
      slug: String(data.slug).trim(),
      name: String(data.name).trim(),
      description: data.description ?? null,
      price_cents: Number(data.price_cents ?? 0),
      is_base: Boolean(data.is_base),
      active: data.active !== false,
      display_order: Number(data.display_order ?? 0),
    })
  }

  async update(id: number, data: any): Promise<Module | null> {
    this.validate(data, false)
    return this.repo.update(id, {
      name: data.name !== undefined ? String(data.name).trim() : undefined,
      description: data.description !== undefined ? data.description : undefined,
      price_cents: data.price_cents !== undefined ? Number(data.price_cents) : undefined,
      is_base: data.is_base !== undefined ? Boolean(data.is_base) : undefined,
      active: data.active !== undefined ? Boolean(data.active) : undefined,
      display_order: data.display_order !== undefined ? Number(data.display_order) : undefined,
    })
  }

  delete(id: number): Promise<boolean> {
    return this.repo.delete(id)
  }

  /**
   * Ativa modulos pra uma conta a partir de uma lista de slugs (vem da LP).
   * Sempre garante que o modulo base esta incluso.
   */
  async activateForAccount(accountId: number, slugs: string[]): Promise<Module[]> {
    const all = await this.repo.listActive()
    // Garante que o base vem junto
    const base = all.find((m) => m.is_base)
    const wanted = new Set(slugs)
    if (base) wanted.add(base.slug)

    const picked = all.filter((m) => wanted.has(m.slug))
    for (const m of picked) {
      await this.repo.enableForAccount(accountId, m.id)
    }
    return this.repo.listByAccount(accountId)
  }

  listByAccount(accountId: number): Promise<Module[]> {
    return this.repo.listByAccount(accountId)
  }

  private validate(data: any, isCreate: boolean): void {
    if (isCreate) {
      if (!data.slug || typeof data.slug !== 'string') {
        throw new Error('slug e obrigatorio')
      }
      if (!/^[a-z0-9_]+$/.test(data.slug)) {
        throw new Error('slug deve conter apenas letras minusculas, numeros e underscore')
      }
      if (!data.name || typeof data.name !== 'string') {
        throw new Error('name e obrigatorio')
      }
    }
    if (data.price_cents !== undefined && (Number.isNaN(Number(data.price_cents)) || Number(data.price_cents) < 0)) {
      throw new Error('price_cents deve ser inteiro >= 0')
    }
  }
}
