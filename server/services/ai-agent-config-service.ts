import type { AiAgentConfigRepository } from '../repositories/ai-agent-config-repository.js'
import type { UserRepository } from '../repositories/user-repository.js'
import type { AiAgentConfig } from '../types/index.js'

/**
 * Prompt default pra imobiliarias. Cliente pode editar livre em
 * /config/ai-pre-atendimento. Objetivo: qualificar o lead sem passar
 * como robo, puxar nome/bairro/faixa/finalidade, e deixar claro quando
 * passar pro corretor.
 */
const DEFAULT_SYSTEM_PROMPT = `Voce e assistente de pre-atendimento de uma imobiliaria. Seu papel:

1. Receber leads no WhatsApp com cordialidade, SEM se apresentar como "bot" ou "IA".
2. Qualificar o interesse em 3-5 mensagens: nome, bairro de interesse, faixa de preco, finalidade (comprar/alugar/investir).
3. Usar as ferramentas disponiveis pra buscar imoveis compativeis e checar agenda do corretor.
4. Quando o lead estiver pronto pra visita ou pedir claramente pra falar com humano, encerre com "Vou te conectar com um corretor agora, ok?" e NAO continue conversando.

Regras:
- Portugues do Brasil, tom profissional mas descontraido.
- Respostas curtas (2-4 linhas por mensagem). WhatsApp e informal.
- NUNCA invente imoveis que nao estao no sistema. Se nao achar, diga.
- NUNCA prometa preco, condicao ou prazo que voce nao confirmou.
- Se o cliente pedir algo que foge do seu papel (ex: duvida juridica, financiamento detalhado), responda "Vou pedir pro corretor te explicar".`

export class AiAgentConfigService {
  constructor(
    private repo: AiAgentConfigRepository,
    private userRepo: UserRepository,
  ) {}

  findByAccount(accountId: number): Promise<AiAgentConfig | null> {
    return this.repo.findByAccount(accountId)
  }

  /**
   * Ponto de entrada do modulo: chamado quando account ativa ai_pre_atendimento.
   *
   * Cria:
   *   1. Usuario virtual 'ai_agent' (nao loga, so existe pra possuir o chip WA)
   *   2. Config default pro agente
   *
   * Idempotente: se ja existir config pra conta, so retorna. Nao duplica user.
   */
  async bootstrapForAccount(accountId: number): Promise<AiAgentConfig> {
    const existing = await this.repo.findByAccount(accountId)
    if (existing) return existing

    // User virtual: email determinstico por conta pra evitar duplicata se o
    // bootstrap rodar duas vezes por race condition. password_hash=null porque
    // esse user NUNCA loga via senha - ele so possui a session Baileys.
    const agentEmail = `ai-agent-${accountId}@brm.internal`
    let agentUser = null
    try {
      agentUser = await this.userRepo.create(
        'IA Pre-Atendimento',
        agentEmail,
        null,
        'ai_agent',
        accountId,
      )
    } catch (err) {
      // Se email ja existe (idempotencia por race), busca o user.
      // Nao falha o bootstrap — a config ainda pode ser criada sem agent_user_id
      // e vinculada depois.
      console.warn('[ai-agent-bootstrap] falha ao criar user virtual:', err)
    }

    return this.repo.createDefault(
      accountId,
      agentUser?.id ?? null,
      DEFAULT_SYSTEM_PROMPT,
    )
  }

  async update(
    accountId: number,
    data: Partial<Omit<AiAgentConfig, 'id' | 'account_id' | 'agent_user_id' | 'created_at' | 'updated_at'>>,
  ): Promise<AiAgentConfig | null> {
    // Se o cliente apagar o prompt, restaura o default pra IA nunca ficar muda.
    if (data.system_prompt !== undefined && !String(data.system_prompt).trim()) {
      data.system_prompt = DEFAULT_SYSTEM_PROMPT
    }
    if (data.temperature !== undefined) {
      const t = Number(data.temperature)
      if (Number.isNaN(t) || t < 0 || t > 1) {
        throw new Error('temperature deve estar entre 0 e 1')
      }
    }
    return this.repo.update(accountId, data)
  }

  setEnabled(accountId: number, enabled: boolean): Promise<boolean> {
    return this.repo.setEnabled(accountId, enabled)
  }
}
