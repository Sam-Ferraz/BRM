import type { Pool } from 'pg'
import Anthropic from '@anthropic-ai/sdk'
import OpenAI from 'openai'

/**
 * ConversationSummaryService — gera resumos automáticos das conversas de
 * WhatsApp e insere na linha do tempo do negócio como atendimento.
 *
 * Como funciona:
 *   1. Cron chama runCycle() a cada N minutos (default 5).
 *   2. Serviço varre conversas cujo last_message_at já passou de 15 minutos
 *      (pausa detectada) E cujo last_summary_at está desatualizado.
 *   3. Para cada conversa, procura o atendimento que o ChatService criou pra
 *      ela naquele dia. NAO achou, nao resume: sem negocio em funil o
 *      ChatService nao cria atendimento (regra de 2026-12-15) e nao ha onde
 *      gravar. Essa checagem vem ANTES da IA, pra nao gastar chamada a toa.
 *   4. Pega as mensagens desde o último resumo (ou o inicio do dia local da
 *      ultima mensagem, se nunca resumido), transcreve áudios inbound via
 *      Whisper e gera um resumo curto com Haiku.
 *   5. GRAVA O RESUMO NO ATENDIMENTO QUE JA EXISTE (UPDATE da description).
 *      Nao cria atendimento novo: a versao anterior inseria uma segunda
 *      linha sem `origin` nem `conversation_id`, que aparecia como registro
 *      manual solto — o corretor abria o atendimento da conversa e nunca via
 *      o resumo. Ver attachSummaryToAppointment.
 *   6. Atualiza conversations.last_summary_at pra evitar duplicata.
 *
 * Configuração via env:
 *   ANTHROPIC_API_KEY  — obrigatória (sem ela o serviço roda em dry-run log)
 *   OPENAI_API_KEY     — opcional (sem ela, áudios são ignorados)
 *   SUMMARY_PAUSE_MIN  — opcional, pausa mínima pra disparar (default 15)
 *   SUMMARY_MODEL      — opcional (default claude-haiku-5-5)
 *   SUMMARY_TIMEZONE   — opcional, pra janela "desde meia-noite" (default America/Sao_Paulo)
 */

interface ConversationRow {
  id: number
  account_id: number
  owner_user_id: number
  client_id: number | null
  contact_phone: string
  contact_name: string | null
  last_message_at: string
  last_summary_at: string | null
  /**
   * last_message_at em TEXTO, com os microssegundos intactos.
   *
   * O driver pg entrega timestamp como Date do JavaScript, que so tem
   * precisao de MILISSEGUNDOS — o Postgres guarda MICROSSEGUNDOS. Mandar
   * esse Date de volta trunca o valor: 19:45:14.843977 vira 19:45:14.843,
   * sempre MENOR que o original. Como a elegibilidade e
   * `last_summary_at < last_message_at`, a conversa nunca saia da fila e era
   * reprocessada a cada ciclo, eternamente (observado em staging em
   * 22/12/2026: as mesmas ~9 conversas, "0/9 resumidas, 0 erros", de 5 em 5
   * minutos). Carregando o valor como texto e devolvendo com cast, ele volta
   * identico e a conversa sai da fila de verdade.
   */
  last_message_at_exato: string
}

interface MessageRow {
  id: number
  direction: 'inbound' | 'outbound'
  content: string
  media_url: string | null
  sent_at: string
}

export class ConversationSummaryService {
  private readonly pool: Pool
  private readonly anthropic: Anthropic | null
  private readonly openai: OpenAI | null
  private readonly pauseMinutes: number
  private readonly model: string
  private readonly timezone: string
  private running = false

  constructor(pool: Pool) {
    this.pool = pool
    const anthropicKey = process.env.ANTHROPIC_API_KEY
    const openaiKey = process.env.OPENAI_API_KEY
    this.anthropic = anthropicKey ? new Anthropic({ apiKey: anthropicKey }) : null
    this.openai = openaiKey ? new OpenAI({ apiKey: openaiKey }) : null
    this.pauseMinutes = Number(process.env.SUMMARY_PAUSE_MIN ?? '15')
    this.model = process.env.SUMMARY_MODEL ?? 'claude-haiku-5-5'
    this.timezone = process.env.SUMMARY_TIMEZONE ?? 'America/Sao_Paulo'
  }

  /**
   * Executa um ciclo. Idempotente — se outro ciclo ainda estiver rodando,
   * retorna sem fazer nada (overlap entre crons deixa o banco inconsistente).
   */
  async runCycle(): Promise<{ processed: number; summarized: number; errors: number }> {
    if (this.running) {
      console.log('[summary] ciclo anterior ainda rodando — pulando')
      return { processed: 0, summarized: 0, errors: 0 }
    }
    if (!this.anthropic) {
      console.log('[summary] ANTHROPIC_API_KEY ausente — serviço em modo observação')
      return { processed: 0, summarized: 0, errors: 0 }
    }

    this.running = true
    let processed = 0
    let summarized = 0
    let errors = 0
    let semAtendimento = 0

    try {
      const conversations = await this.findConversationsNeedingSummary()
      console.log(`[summary] ${conversations.length} conversas elegíveis`)

      for (const conv of conversations) {
        processed++
        try {
          // PRIMEIRA COISA: existe atendimento desta conversa no dia? O resumo
          // ENRIQUECE o atendimento que o ChatService criou, nao cria outro.
          // Se o contato nao tem negocio em funil, o ChatService nao cria
          // atendimento nenhum (regra do usuario de 2026-12-15) e aqui nao ha
          // o que resumir. Checar ANTES de chamar a IA economiza a chamada.
          const atendimento = await this.findChatAppointmentForDay(conv)
          if (!atendimento) {
            semAtendimento++
            await this.markSummarized(conv.id, conv.last_message_at_exato)
            continue
          }

          const since = conv.last_summary_at
            ? new Date(conv.last_summary_at)
            : this.startOfLocalDay(conv.last_message_at)
          const messages = await this.getMessagesForSummary(conv.id, conv.account_id, since)
          if (messages.length === 0) {
            await this.markSummarized(conv.id, conv.last_message_at_exato)
            continue
          }

          // Transcreve áudios inbound em paralelo (até 3 por vez)
          const transcripts = this.openai
            ? await this.transcribeAudios(messages)
            : new Map<number, string>()

          const summary = await this.generateSummary(conv, messages, transcripts)
          if (!summary) {
            await this.markSummarized(conv.id, conv.last_message_at_exato)
            continue
          }

          const dealId = await this.findDealForConversation(conv)
          await this.attachSummaryToAppointment(conv, atendimento.id, summary, dealId)
          await this.markSummarized(conv.id, conv.last_message_at_exato)
          summarized++
        } catch (err) {
          errors++
          console.warn(`[summary] erro na conversa ${conv.id}:`, err instanceof Error ? err.message : err)
        }
      }
    } finally {
      this.running = false
    }

    if (processed > 0) {
      console.log(
        `[summary] ciclo concluído: ${summarized}/${processed} resumidas, ` +
          `${semAtendimento} sem atendimento no dia (contato sem negócio em funil), ${errors} erros`,
      )
    }
    return { processed, summarized, errors }
  }

  /**
   * Conversas elegíveis: tiveram mensagem há mais de pauseMinutes atrás,
   * mas ainda recentes (últimas 24h — resumos antigos não têm valor),
   * e o último resumo é anterior à última mensagem.
   */
  private async findConversationsNeedingSummary(): Promise<ConversationRow[]> {
    const res = await this.pool.query<ConversationRow>(
      `SELECT id, account_id, owner_user_id, client_id, contact_phone,
              contact_name, last_message_at, last_summary_at,
              last_message_at::text AS last_message_at_exato
         FROM conversations
        WHERE last_message_at IS NOT NULL
          AND last_message_at < NOW() - make_interval(mins => $1)
          AND last_message_at > NOW() - INTERVAL '24 hours'
          AND (last_summary_at IS NULL OR last_summary_at < last_message_at)
        ORDER BY last_message_at DESC
        LIMIT 50`,
      [this.pauseMinutes]
    )
    return res.rows
  }

  private async getMessagesForSummary(
    conversationId: number,
    accountId: number,
    since: Date
  ): Promise<MessageRow[]> {
    const res = await this.pool.query<MessageRow>(
      `SELECT id, direction, content, media_url, sent_at
         FROM messages
        WHERE conversation_id = $1
          AND account_id = $2
          AND sent_at > $3
        ORDER BY sent_at ASC
        LIMIT 500`,
      [conversationId, accountId, since.toISOString()]
    )
    return res.rows
  }

  /**
   * Transcreve áudios inbound da janela (OpenAI Whisper). Só áudios de
   * clientes — áudios outbound já têm o texto que o corretor digitou.
   */
  private async transcribeAudios(messages: MessageRow[]): Promise<Map<number, string>> {
    const result = new Map<number, string>()
    if (!this.openai) return result

    const audios = messages.filter(
      (m) => m.direction === 'inbound' && m.media_url && this.looksLikeAudio(m.media_url)
    )
    // Concorrência limitada — Whisper aceita ~50 RPM na tier default
    for (const msg of audios) {
      try {
        const url = this.absoluteMediaUrl(msg.media_url!)
        const audioRes = await fetch(url)
        if (!audioRes.ok) continue
        const blob = await audioRes.blob()
        const file = new File([blob], `audio-${msg.id}.ogg`, { type: blob.type || 'audio/ogg' })
        const transcript = await this.openai.audio.transcriptions.create({
          file,
          model: 'whisper-1',
          language: 'pt',
        })
        if (transcript.text?.trim()) {
          result.set(msg.id, transcript.text.trim())
        }
      } catch (err) {
        console.warn(`[summary] falha ao transcrever msg ${msg.id}:`, err instanceof Error ? err.message : err)
      }
    }
    return result
  }

  private looksLikeAudio(mediaUrl: string): boolean {
    const u = mediaUrl.toLowerCase()
    return u.endsWith('.ogg') || u.endsWith('.opus') || u.endsWith('.mp3') || u.endsWith('.m4a') || u.endsWith('.wav') || u.includes('audio')
  }

  private absoluteMediaUrl(mediaUrl: string): string {
    if (mediaUrl.startsWith('http://') || mediaUrl.startsWith('https://')) return mediaUrl
    const base = process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 3001}`
    return `${base}${mediaUrl.startsWith('/') ? '' : '/'}${mediaUrl}`
  }

  /**
   * Chama Claude Haiku pra gerar resumo curto (2-3 frases) focado em:
   * o que foi tratado, próximo passo esperado, sinais de interesse.
   */
  private async generateSummary(
    conv: ConversationRow,
    messages: MessageRow[],
    transcripts: Map<number, string>
  ): Promise<string | null> {
    if (!this.anthropic) return null

    const contactLabel = conv.contact_name || conv.contact_phone
    const lines = messages.map((m) => {
      const who = m.direction === 'inbound' ? contactLabel : 'Corretor'
      let body = m.content?.trim() || ''
      const transcript = transcripts.get(m.id)
      if (transcript) {
        body = body ? `${body} [áudio: ${transcript}]` : `[áudio: ${transcript}]`
      } else if (m.media_url && !body) {
        body = `[mídia: ${m.media_url}]`
      }
      return `${who}: ${body}`
    }).join('\n')

    const prompt = `Você é um assistente que resume conversas de WhatsApp entre corretor imobiliário e cliente.

Leia a conversa abaixo e produza um RESUMO CURTO (máximo 3 frases, no máximo 350 caracteres) em português do Brasil, focando em:
- O que foi tratado nesta conversa
- Interesse demonstrado pelo cliente (se houver)
- Próximo passo esperado (se houver)

Se a conversa for só saudação ou irrelevante (ex: "oi", "obrigado"), responda apenas: SKIP

Conversa:
${lines}

Resumo:`

    try {
      const response = await this.anthropic.messages.create({
        model: this.model,
        max_tokens: 400,
        messages: [{ role: 'user', content: prompt }],
      })
      const textBlock = response.content.find((b) => b.type === 'text')
      const text = textBlock && 'text' in textBlock ? textBlock.text.trim() : ''
      if (!text || text.toUpperCase().startsWith('SKIP')) return null
      return text
    } catch (err) {
      console.warn('[summary] falha na chamada Anthropic:', err instanceof Error ? err.message : err)
      return null
    }
  }

  /**
   * Procura o deal mais recente do mesmo client_phone. Nome do cliente
   * pode variar; telefone é a chave mais estável. Qualquer status conta
   * (conforme decisão do produto).
   */
  private async findDealForConversation(conv: ConversationRow): Promise<number | null> {
    if (!conv.contact_phone) return null
    const res = await this.pool.query<{ id: number }>(
      `SELECT id FROM deals
        WHERE account_id = $1
          AND client_phone = $2
        ORDER BY created_at DESC
        LIMIT 1`,
      [conv.account_id, conv.contact_phone]
    )
    return res.rows[0]?.id ?? null
  }

  /**
   * Atendimento (type='chat', origin='whatsapp') desta conversa no DIA
   * CALENDARIO da ultima mensagem — criado pelo ChatService.
   *
   * Por que o dia da ULTIMA MENSAGEM e nao o dia de hoje: a conversa que
   * termina as 22h e processada depois da meia-noite (a pausa de 15min cai
   * no dia seguinte). Ancorar em NOW(), como faz o
   * findChatOfConversationOnDay do repositorio, nao acharia o atendimento
   * de ontem e o resumo se perderia justamente nessa virada.
   */
  private async findChatAppointmentForDay(
    conv: ConversationRow,
  ): Promise<{ id: number; deal_id: number | null } | null> {
    // A data de referencia sai do proprio banco (JOIN em conversations) em vez
    // de ser enviada daqui. Mandar um Date do Node e cast pra ::timestamp
    // dependeria do fuso do processo Node na serializacao: num servidor que
    // nao estivesse em UTC o valor chegaria deslocado e, perto da meia-noite,
    // comparado contra o dia errado. Resolvendo no SQL, o risco some.
    const res = await this.pool.query<{ id: number; deal_id: number | null }>(
      `SELECT a.id, a.deal_id
         FROM appointments a
         JOIN conversations c ON c.id = a.conversation_id
        WHERE a.account_id = $1
          AND a.conversation_id = $2
          AND a.origin = 'whatsapp'
          AND a.type = 'chat'
          AND (a.created_at       AT TIME ZONE 'UTC' AT TIME ZONE $3)::date
            = (c.last_message_at  AT TIME ZONE 'UTC' AT TIME ZONE $3)::date
        ORDER BY a.created_at DESC
        LIMIT 1`,
      [conv.account_id, conv.id, this.timezone],
    )
    return res.rows[0] ?? null
  }

  /**
   * Grava o resumo NO atendimento que ja existe, em vez de inserir uma linha
   * nova.
   *
   * O INSERT anterior criava um segundo atendimento pro mesmo acontecimento,
   * e pior: sem preencher `origin` (caindo no default 'manual') nem
   * `conversation_id`. O resumo aparecia como registro manual do corretor,
   * desvinculado da conversa — o corretor abria o atendimento da conversa e
   * lia o texto fixo do ChatService, nunca o resumo. Essas linhas tambem
   * escapavam do indice uniq_atendimento_chat_conversa_dia, que e parcial em
   * origin='whatsapp' AND conversation_id IS NOT NULL, entao inflavam a
   * contagem do grafico Atendimentos & Visitas.
   *
   * deal_id so e preenchido se ainda estiver vazio: o vinculo que o corretor
   * fez a mao vale mais que o palpite por telefone do findDealForConversation.
   */
  private async attachSummaryToAppointment(
    conv: ConversationRow,
    appointmentId: number,
    summary: string,
    dealId: number | null,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE appointments
          SET description = $1,
              scheduled_datetime = $2::timestamp,
              answered = true,
              deal_id = COALESCE(deal_id, $3),
              updated_at = CURRENT_TIMESTAMP
        WHERE id = $4 AND account_id = $5`,
      [
        `[Resumo automático] ${summary}`,
        // Texto exato + cast, pelo mesmo motivo do markSummarized: nao deixar
        // o valor passar por Date do JavaScript e perder microssegundo.
        conv.last_message_at_exato,
        dealId,
        appointmentId,
        conv.account_id,
      ],
    )
  }

  /**
   * Marca ate onde a conversa ja foi resumida.
   *
   * Recebe o valor em TEXTO (last_message_at_exato) e devolve com cast
   * explicito pra ::timestamp, sem passar por Date do JavaScript. Assim o
   * microssegundo sobrevive, last_summary_at fica EXATAMENTE igual a
   * last_message_at, e a conversa deixa de ser elegivel — que e o ponto.
   * Ver o comentario em ConversationRow.last_message_at_exato.
   */
  private async markSummarized(conversationId: number, lastMessageAtExato: string): Promise<void> {
    await this.pool.query(
      `UPDATE conversations SET last_summary_at = $1::timestamp WHERE id = $2`,
      [lastMessageAtExato, conversationId]
    )
  }

  /**
   * Meia-noite local do DIA DE UMA DATA, na timezone configurada.
   * Usado como ancora quando a conversa nunca foi resumida ainda.
   *
   * Antes isso era midnightLocal(), ancorado em `new Date()` — a meia-noite de
   * HOJE. A conversa que terminava as 22h so fica elegivel 15 minutos depois;
   * se o ciclo a pegasse ja depois da meia-noite, a janela de mensagens
   * comecava hoje de madrugada, nenhuma mensagem de ontem entrava, o
   * getMessagesForSummary voltava vazio e a conversa era marcada como
   * resumida sem NUNCA ter gerado resumo — em silencio. Ancorando no dia da
   * referencia (a ultima mensagem), a virada do dia deixa de engolir resumo.
   */
  private startOfLocalDay(reference: string | Date): Date {
    const now = reference instanceof Date ? reference : new Date(reference)
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: this.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(now)
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00'
    // ISO sem timezone — assumir hora local da timezone; convertido pra
    // UTC via truque: calcular offset olhando pra now
    const localIso = `${get('year')}-${get('month')}-${get('day')}T00:00:00`
    const asIfUtc = new Date(`${localIso}Z`)
    // Descobre offset da timezone agora
    const tzAgora = new Date(`${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}Z`)
    const offsetMs = tzAgora.getTime() - now.getTime()
    return new Date(asIfUtc.getTime() - offsetMs)
  }
}
