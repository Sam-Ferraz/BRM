import { DealRepository } from '../repositories/index.js'
import { Deal, DealFunnelStage, QueryFilters, ApiResponse } from '../types/index.js'

export class DealService {
  private dealRepository: DealRepository

  constructor(dealRepository: DealRepository) {
    this.dealRepository = dealRepository
  }
  async getAllDeals(accountId: number, filters: QueryFilters, userId: number): Promise<ApiResponse<Deal[]>> {
    try {
      const deals = await this.dealRepository.findAll(accountId, filters, userId)
      return {
        data: deals,
        total: deals.length
      }
    } catch (error) {
      console.error('Error fetching deals:', error)
      throw new Error('Internal server error')
    }
  }
  async createDeal(accountId: number, dealData: Omit<Deal, 'id' | 'created_at' | 'updated_at'>): Promise<Deal> {
    try {
      return await this.dealRepository.create(accountId, dealData)
    } catch (error) {
      console.error('Error creating deal:', error)
      throw new Error('Internal server error')
    }
  }
  async updateDeal(accountId: number, id: number, dealData: Omit<Deal, 'id' | 'created_at' | 'updated_at'>): Promise<Deal> {
    try {
      const updatedDeal = await this.dealRepository.update(accountId, id, dealData)
      if (!updatedDeal) {
        throw new Error('Deal not found')
      }
      return updatedDeal
    } catch (error) {
      console.error('Error updating deal:', error)
      if (error instanceof Error && error.message === 'Deal not found') {
        throw error
      }
      throw new Error('Internal server error')
    }
  }
  /**
   * Update parcial de status apenas — usado pelo drag-and-drop do Kanban,
   * onde o front só quer mudar status sem enviar o payload completo.
   */
  async updateDealStatus(accountId: number, id: number, status: Deal['status']): Promise<Deal> {
    try {
      const updated = await this.dealRepository.updateStatus(accountId, id, status)
      if (!updated) throw new Error('Deal not found')
      return updated
    } catch (error) {
      console.error('Error updating deal status:', error)
      if (error instanceof Error && error.message === 'Deal not found') throw error
      throw new Error('Internal server error')
    }
  }

  /**
   * O que some junto se o negócio for apagado. A tela usa pra confirmação
   * dizer o estrago em vez de um "tem certeza?" genérico — ver o comentário
   * de countDeleteImpact no repositório.
   */
  async getDeleteImpact(accountId: number, id: number) {
    const impacto = await this.dealRepository.countDeleteImpact(accountId, id)
    if (!impacto) throw new Error('Deal not found')
    return impacto
  }

  async deleteDeal(accountId: number, id: number): Promise<{ success: boolean }> {
    try {
      const deleted = await this.dealRepository.delete(accountId, id)
      if (!deleted) {
        throw new Error('Deal not found')
      }
      return { success: true }
    } catch (error) {
      console.error('Error deleting deal:', error)
      if (error instanceof Error && error.message === 'Deal not found') {
        throw error
      }
      throw new Error('Internal server error')
    }
  }
  async getDealsWithoutOpenFollowUps(accountId: number, userId: number): Promise<ApiResponse<Deal[]>> {
    try {
      const deals = await this.dealRepository.findWithoutOpenFollowUps(accountId, userId)
      return {
        data: deals,
        total: deals.length
      }
    } catch (error) {
      console.error('Error fetching deals without open follow-ups:', error)
      throw new Error('Internal server error')
    }
  }

  /**
   * Returns deal counts grouped by status across ALL users of the account
   * (company-wide). Used by the deal funnel chart in the Analytics page.
   * Optional date range + dateField narrows the funnel to deals whose
   * chosen date column falls inside the range (inclusive).
   */
  async getFunnel(accountId: number, params?: {
    from?: string
    to?: string
    timezone?: string
    dateField?: 'origin_date' | 'created_at'
    /** Filtro por corretor do BI. Ausente = conta inteira. */
    userId?: number
  }): Promise<{ data: DealFunnelStage[] }> {
    try {
      const stages = await this.dealRepository.getFunnelByStatus(accountId, params)
      return { data: stages }
    } catch (error) {
      console.error('Error fetching deal funnel:', error)
      throw new Error('Internal server error')
    }
  }

  /**
   * Agregação por origem do cliente pra o gráfico radar no BI.
   */
  async getPerformanceByOrigin(accountId: number, userId?: number): Promise<{
    data: Array<{
      origin: string
      service_count: number
      visit_count: number
      proposal_count: number
      sale_count: number
    }>
  }> {
    try {
      const rows = await this.dealRepository.getPerformanceByOrigin(accountId, userId)
      return { data: rows }
    } catch (error) {
      console.error('Error fetching performance by origin:', error)
      throw new Error('Internal server error')
    }
  }

  /**
   * Retorna os Negócios que estão em atraso de cadência — usados pra render
   * do badge "Cadência" no Kanban de Negócios.
   *
   * userId opcional: filtra pra ver só os deals do usuário logado (o corretor
   * vê seus próprios cards; gerência vê tudo).
   */
  async getDealsNeedingCadence(accountId: number, userId?: number): Promise<{
    data: Array<{ deal_id: number; attempts: number; days_in_wallet: number }>
  }> {
    try {
      const rows = await this.dealRepository.getDealsNeedingCadence(accountId, userId)
      return { data: rows }
    } catch (error) {
      console.error('Error fetching deals needing cadence:', error)
      throw new Error('Internal server error')
    }
  }

  /**
   * Transferência de Negócio (fluxo SDR → corretor).
   *
   * Quem pode transferir:
   *   • admin e gerente — qualquer negócio da conta (precisam remanejar)
   *   • SDR            — qualquer negócio, porque é exatamente o trabalho
   *                      dele: qualificar e entregar pro corretor
   *   • demais papéis  — só o próprio negócio ("passar meu cliente adiante")
   *
   * A regra impede o caso que importa: um corretor PUXAR pra si o cliente de
   * outro corretor sem ninguém ver.
   */
  async transferDeal(
    accountId: number,
    dealId: number,
    input: { toUserId: number; note?: string | null },
    requester: { userId: number; role: string }
  ): Promise<Deal> {
    const toUserId = Number(input.toUserId)
    if (!Number.isInteger(toUserId) || toUserId <= 0) {
      throw new Error('destinatário inválido')
    }

    const destinoValido = await this.dealRepository.isActiveUserOfAccount(accountId, toUserId)
    if (!destinoValido) {
      throw new Error('destinatário não encontrado ou inativo')
    }

    const deal = await this.dealRepository.findById(accountId, dealId)
    if (!deal) throw new Error('Negócio não encontrado')

    const podeQualquerNegocio = ['admin', 'manager', 'sdr'].includes(requester.role)
    if (!podeQualquerNegocio && deal.user_id !== requester.userId) {
      throw new Error('sem permissão para transferir este negócio')
    }

    const atualizado = await this.dealRepository.transfer(
      accountId,
      dealId,
      toUserId,
      requester.userId,
      input.note ?? null
    )
    if (!atualizado) throw new Error('Negócio não encontrado')
    return atualizado
  }

  async getDealTransfers(accountId: number, dealId: number) {
    return { data: await this.dealRepository.listTransfers(accountId, dealId) }
  }

  /**
   * Dados de Repasse para o BI — quantos clientes mudaram de mão no período.
   */
  async getTransferStats(accountId: number, params?: {
    from?: string
    to?: string
    timezone?: string
    userId?: number
  }): Promise<{ total: number; sent: number | null; received: number | null }> {
    try {
      return await this.dealRepository.getTransferStats(accountId, params)
    } catch (error) {
      console.error('Error fetching transfer stats:', error)
      throw new Error('Internal server error')
    }
  }
}
