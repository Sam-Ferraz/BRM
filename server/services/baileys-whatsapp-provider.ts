import path from 'path'
import fs from 'fs/promises'
import QRCode from 'qrcode'
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  DEFAULT_CONNECTION_CONFIG,
  ALL_WA_PATCH_NAMES,
  fetchLatestBaileysVersion,
  downloadMediaMessage,
} from '@whiskeysockets/baileys'
import type { WASocket, WAMessage } from '@whiskeysockets/baileys'
import { Boom } from '@hapi/boom'
import {
  WhatsAppProvider,
  SendMessageResult,
  SessionState,
  SessionStatus,
} from './whatsapp-provider.js'
import { WhatsAppSessionRepository } from '../repositories/index.js'

/**
 * Callback chamado pelo provider quando uma mensagem entrante é recebida.
 * O server/index.ts conecta isso ao ChatService.receiveMessage.
 */
/**
 * Callback pra atualizacoes de status de mensagens outbound.
 * Baileys emite via messages.update quando a msg vira 2 ticks (delivered)
 * ou 2 azuis (read). Sem isso, o BRM fica preso no 1 tick pra sempre.
 */
export type MessageStatusHandler = (input: {
  providerMessageId: string
  status: 'delivered' | 'read' | 'failed'
}) => Promise<unknown>

export type IncomingMessageHandler = (input: {
  ownerUserId: number
  fromPhone: string
  fromName?: string | null
  content: string
  providerMessageId?: string | null
  /**
   * URL relativa ao servidor onde a midia baixada foi salva
   * (ex: /uploads/whatsapp/12/msg-abc.jpg). Undefined pra mensagens
   * de texto puro.
   */
  mediaUrl?: string | null
  /**
   * Tipo semantico da mensagem — usado pelo frontend pra decidir
   * como renderizar (image tag, audio player, badge de ligacao).
   */
  mediaType?: 'image' | 'audio' | 'video' | 'document' | 'call_missed' | 'call_answered' | 'call_short' | null
  /**
   * Metadata adicional da ligacao (quando mediaType e call_*):
   * duracao em segundos. Usado pela regra de atendimento auto — so
   * ligacao >2s conta.
   */
  callDurationSec?: number | null
  /**
   * 'inbound' (default) = mensagem do cliente pro corretor
   * 'outbound' = corretor mandou do proprio celular (fromMe=true)
   */
  direction?: 'inbound' | 'outbound'
}) => Promise<unknown>

/**
 * Implementação do WhatsAppProvider usando a biblioteca Baileys
 * (https://github.com/WhiskeySockets/Baileys), que conversa diretamente
 * com a infraestrutura do WhatsApp Web. Sem custo monetário.
 *
 * Cada usuário do BRM tem o próprio número e, portanto, o próprio socket.
 * Mantemos um Map<userId, BaileysSession> em memória; o auth state de cada
 * usuário é persistido em disco (./auth/whatsapp/<userId>) para que o
 * pareamento via QR só precise acontecer uma vez por dispositivo.
 *
 * Limitações conhecidas:
 *  • Baileys viola o ToS da Meta — ok para teste/uso interno, evitar spam.
 *  • Mídia (imagem/áudio/doc) não é tratada nesta versão; apenas texto.
 *  • Grupos (jids @g.us) são ignorados.
 */
export class BaileysWhatsAppProvider implements WhatsAppProvider {
  private sessions = new Map<number, BaileysSession>()
  private incoming: IncomingMessageHandler
  private statusHandler: MessageStatusHandler | null
  private sessionRepository: WhatsAppSessionRepository
  private authDir: string
  // Metricas em memoria pra endpoint de debug
  public debugLog: Array<{ at: string; userId: number; event: string; detail?: string }> = []
  // Cache de presenca em memoria por userId+phone-normalized.
  //   state: available=online, unavailable=offline, composing=digitando,
  //          recording=gravando audio, paused=parou de digitar
  //   lastSeen: timestamp Unix em segundos (opcional, so quando o WhatsApp
  //             do contato permite — depende das configuracoes de privacidade)
  public presences = new Map<string, { state: string; lastSeen?: number; at: number }>()

  constructor(opts: {
    incoming: IncomingMessageHandler
    statusUpdate?: MessageStatusHandler
    sessionRepository: WhatsAppSessionRepository
    authDir?: string
  }) {
    this.incoming = opts.incoming
    this.statusHandler = opts.statusUpdate ?? null
    this.sessionRepository = opts.sessionRepository
    // WHATSAPP_AUTH_DIR existe pra tirar as credenciais de dentro da pasta do
    // deploy. O padrão é relativo ao cwd — em produção isso cai em
    // /opt/brm/<ambiente>/auth/whatsapp, que o deploy reescreve: já derrubou a
    // sessão em produção, com o processo morrendo ao tentar gravar numa pasta
    // que tinha acabado de sumir. Apontando a variável pra fora da árvore do
    // deploy, o pareamento sobrevive às atualizações.
    this.authDir = opts.authDir ?? process.env.WHATSAPP_AUTH_DIR ?? path.resolve('./auth/whatsapp')
    // Registra a instancia globalmente pra o handleMessages da BaileysSession
    // conseguir loggar eventos no debugLog do provider
    ;(BaileysWhatsAppProvider as any).__lastInstance = this
  }

  onStatusUpdate(providerMessageId: string, status: 'delivered' | 'read' | 'failed'): Promise<unknown> | undefined {
    if (!this.statusHandler) return undefined
    return this.statusHandler({ providerMessageId, status })
  }

  logEvent(userId: number, event: string, detail?: string): void {
    this.debugLog.unshift({ at: new Date().toISOString(), userId, event, detail })
    if (this.debugLog.length > 50) this.debugLog.pop()

    // Eventos de ligação vão TAMBÉM pro log do processo (pm2). O debugLog
    // acima guarda só 50 entradas na memória e é exposto apenas pelo endpoint
    // /whatsapp/baileys-debug, que nenhuma tela consome — numa conversa
    // movimentada a ligação some antes de alguém conseguir olhar.
    //
    // Sem isso não dá pra responder a pergunta que importa quando uma ligação
    // não aparece no BRM: o WhatsApp chegou a entregar o evento? Só os
    // eventos de chamada são logados; `msg_shape` sai pra toda mensagem e
    // entope o log, então entra apenas quando traz um callLog dentro.
    const ehLigacao =
      event.startsWith('call') ||
      (event === 'msg_shape' && /call/i.test(detail ?? ''))
    if (ehLigacao) {
      console.log(`[Baileys][call] user=${userId} ${event} ${detail ?? ''}`)
    }
  }

  getDebug(userId: number): {
    session_in_memory: boolean
    status: string
    socket_alive: boolean
    events: Array<{ at: string; userId: number; event: string; detail?: string }>
  } {
    const s = this.sessions.get(userId)
    return {
      session_in_memory: !!s,
      status: s?.state?.status ?? 'idle',
      socket_alive: !!s?.sock,
      events: this.debugLog.filter((e) => e.userId === userId).slice(0, 20),
    }
  }

  /**
   * Pergunta ao servidor WhatsApp se o numero esta registrado (tem conta ativa).
   * Retorna { exists, jid } — jid pode diferir do input (WA pode responder com
   * ou sem o 9 do celular BR, dependendo de como o dono cadastrou).
   * Uso: diagnostico de "mandei msg e nao chegou" — se exists=false, o problema
   * e o destino nao existir; se exists=true e nao chegou, e o WA nao entregou
   * (destino offline / bloqueou).
   */
  async checkNumberExists(userId: number, phone: string): Promise<{ exists: boolean; jid: string | null }> {
    const session = this.sessions.get(userId)
    if (!session?.sock) return { exists: false, jid: null }
    const digits = phone.replace(/\D/g, '')
    try {
      const result = await session.sock.onWhatsApp(digits)
      const hit = Array.isArray(result) ? result[0] : null
      if (hit?.exists) return { exists: true, jid: hit.jid ?? null }
      return { exists: false, jid: null }
    } catch {
      return { exists: false, jid: null }
    }
  }

  /**
   * Assina presenca do contato e devolve o estado atual conhecido.
   * Chamado pelo endpoint GET /api/whatsapp/presence quando o corretor
   * abre uma conversa — Baileys so emite presence.update apos subscribe.
   */
  async getPresence(userId: number, phone: string): Promise<{ state: string; lastSeen?: number } | null> {
    const session = this.sessions.get(userId)
    if (!session?.sock) return null
    await session.subscribePresenceInternal(phone)
    const digits = (phone || '').replace(/\D/g, '')
    if (!digits) return null
    const cached = this.presences.get(`${userId}:${digits}`)
    if (!cached) return { state: 'unknown' }
    // Nao devolve dados muito velhos (>10min indica que Baileys parou de
    // emitir — contato pode ter apagado o BRM dos aparelhos vinculados).
    if (Date.now() - cached.at > 10 * 60 * 1000) return { state: 'unknown' }
    return { state: cached.state, lastSeen: cached.lastSeen }
  }

  async getContactPhoto(userId: number, phone: string): Promise<string | null> {
    const session = this.sessions.get(userId)
    if (!session?.sock) return null
    try {
      const digits = phone.replace(/\D/g, '')
      const jid = `${digits}@s.whatsapp.net`
      // 'image' pra foto grande; 'preview' seria thumbnail
      const url = await session.sock.profilePictureUrl(jid, 'image').catch(() => null)
      return url ?? null
    } catch {
      return null
    }
  }

  // -------------------------------------------------------------------------
  // API do WhatsAppProvider
  // -------------------------------------------------------------------------

  async startSession(ownerUserId: number): Promise<SessionState> {
    let session = this.sessions.get(ownerUserId)
    if (session && (session.state.status === 'connecting' || session.state.status === 'pending_qr' || session.state.status === 'connected')) {
      // Já temos uma sessão ativa/em andamento; só devolve o estado atual.
      return session.state
    }
    session = new BaileysSession(ownerUserId, this.authDir, this.incoming, this.sessionRepository, this.statusHandler)
    this.sessions.set(ownerUserId, session)
    await session.connect()
    return session.state
  }

  getSessionState(ownerUserId: number): SessionState {
    const session = this.sessions.get(ownerUserId)
    return session?.state ?? { status: 'idle' }
  }

  /**
   * Existe pareamento gravado em disco pra este usuario?
   *
   * Usado pelo auto-resume do boot pra decidir se vale tentar reconectar
   * sem incomodar o corretor com QR. O disco e a fonte da verdade, e nao o
   * status no banco: quando o WhatsApp responde loggedOut, o handler de
   * connection.close apaga this.authDir inteiro. Logo, creds.json existindo
   * significa que o pareamento pode valer; nao existindo, QR e inevitavel.
   *
   * creds.json e o arquivo que o useMultiFileAuthState do Baileys grava —
   * checamos ele, e nao a pasta, porque a pasta e recriada vazia em varios
   * caminhos (mkdir recursive no connect) e existir vazia nao significa nada.
   */
  async hasStoredAuth(ownerUserId: number): Promise<boolean> {
    try {
      await fs.access(path.join(this.authDir, String(ownerUserId), 'creds.json'))
      return true
    } catch {
      return false
    }
  }

  /** Caminho raiz das credenciais, pra logar no boot em que pasta estamos. */
  getAuthDir(): string {
    return this.authDir
  }

  async stopSession(ownerUserId: number): Promise<void> {
    const session = this.sessions.get(ownerUserId)
    if (session) {
      await session.disconnect()
      this.sessions.delete(ownerUserId)
    }
    // Apaga auth state do disco para forçar QR de novo na próxima conexão
    const dir = path.join(this.authDir, String(ownerUserId))
    try {
      await fs.rm(dir, { recursive: true, force: true })
    } catch (error) {
      console.error('[Baileys] Erro removendo auth dir:', error)
    }
  }

  async sendMessage(input: {
    ownerUserId: number
    from: string
    to: string
    content: string
  }): Promise<SendMessageResult> {
    const session = await this.ensureConnected(input.ownerUserId)
    const jid = await this.resolveJid(session, input.to)
    const sent = await session.sock!.sendMessage(jid, { text: input.content })
    return { providerMessageId: sent?.key?.id ?? `baileys-${Date.now()}` }
  }

  /**
   * Descobre o JID real do destino perguntando ao servidor WhatsApp via
   * sock.onWhatsApp(). Motivo: celular BR tem duas formas (55 47 9 9617 0103
   * com 9 ou 55 47 9617 0103 sem 9) — o dono registra apenas UMA delas no
   * WhatsApp. Se o BRM manda pra variante errada, o WA aceita (1 tick) mas
   * a msg vai pro vazio — o destino real nunca recebe.
   *
   * Estrategia: gera todas as variantes plausiveis, pergunta ao WA qual
   * existe, usa o JID retornado. Se nenhuma variante existir, usa a original
   * como fallback (falha silenciosa — msg fica em 1 tick, mas msg estava
   * fadada mesmo).
   */
  private async resolveJid(session: BaileysSession, phone: string): Promise<string> {
    const digits = phone.replace(/\D/g, '')
    const variants = new Set<string>([digits])
    if (digits.startsWith('55') && digits.length === 13) {
      // Com 9 -> tenta tambem sem 9
      variants.add(digits.slice(0, 4) + digits.slice(5))
    } else if (digits.startsWith('55') && digits.length === 12) {
      // Sem 9 -> tenta tambem com 9
      variants.add(digits.slice(0, 4) + '9' + digits.slice(4))
    }
    try {
      const results = await session.sock!.onWhatsApp(...Array.from(variants))
      const hit = Array.isArray(results) ? results.find((r: any) => r?.exists) : null
      if (hit?.jid) return hit.jid
    } catch {
      // ignora — fallback abaixo
    }
    return `${digits}@s.whatsapp.net`
  }

  async sendMedia(input: {
    ownerUserId: number
    to: string
    buffer: Buffer
    mimetype: string
    filename?: string | null
    caption?: string | null
    kind: 'image' | 'audio' | 'video' | 'document'
  }): Promise<SendMessageResult> {
    const session = await this.ensureConnected(input.ownerUserId)
    const jid = await this.resolveJid(session, input.to)
    let payload: any
    if (input.kind === 'image') {
      payload = { image: input.buffer, mimetype: input.mimetype, caption: input.caption ?? undefined }
    } else if (input.kind === 'audio') {
      payload = { audio: input.buffer, mimetype: input.mimetype, ptt: true }
    } else if (input.kind === 'video') {
      payload = { video: input.buffer, mimetype: input.mimetype, caption: input.caption ?? undefined }
    } else {
      payload = {
        document: input.buffer,
        mimetype: input.mimetype,
        fileName: input.filename ?? 'arquivo',
        caption: input.caption ?? undefined,
      }
    }
    const sent = await session.sock!.sendMessage(jid, payload)
    return { providerMessageId: sent?.key?.id ?? `baileys-${Date.now()}` }
  }

  private async ensureConnected(ownerUserId: number): Promise<BaileysSession> {
    let session = this.sessions.get(ownerUserId)
    if (!session || session.state.status !== 'connected') {
      session = new BaileysSession(ownerUserId, this.authDir, this.incoming, this.sessionRepository, this.statusHandler)
      this.sessions.set(ownerUserId, session)
      await session.connect()
    }
    if (!session.sock || session.state.status !== 'connected') {
      throw new Error('whatsapp_not_connected')
    }
    return session
  }
}

// ===========================================================================
// BaileysSession — uma sessão (socket) por usuário do BRM
// ===========================================================================

/**
 * Desfecho da ligação, como o WhatsApp o classifica (proto CallLogRecord).
 * Os números são os valores do enum CallResult.
 *
 * Fora desta tabela ficam, de propósito: INVALID (5), UPCOMING (7) e
 * ONGOING (10) — chamada inválida, agendada ou ainda em curso não é
 * registro de ligação acontecida.
 */
const RESULTADO_LIGACAO: Record<number, { atendida: boolean; rotulo: string }> = {
  0: { atendida: true, rotulo: 'Atendida' },        // CONNECTED
  3: { atendida: true, rotulo: 'Atendida' },        // ACCEPTEDELSEWHERE — atendida em outro aparelho
  1: { atendida: false, rotulo: 'Recusada' },       // REJECTED
  2: { atendida: false, rotulo: 'Cancelada' },      // CANCELLED
  9: { atendida: false, rotulo: 'Cancelada' },      // ABANDONED
  4: { atendida: false, rotulo: 'Nao atendida' },   // MISSED
  6: { atendida: false, rotulo: 'Indisponivel' },   // UNAVAILABLE
  8: { atendida: false, rotulo: 'Falhou' },         // FAILED
}

/** Converte number | Long | string do protobuf num número comum. */
function numeroDoProto(valor: unknown): number {
  if (valor == null) return 0
  if (typeof valor === 'number') return valor
  const texto = typeof valor === 'string' ? valor : String((valor as any)?.toString?.() ?? '')
  const n = Number(texto)
  return Number.isFinite(n) ? n : 0
}

/** Rastreio de uma ligação do momento do toque até a gravação. */
type CallInFlight = {
  offerAt: number
  /** Horário do 'accept' (campo `date` do evento), em ms. */
  acceptAt?: number
  /** Horário do primeiro evento de encerramento, em ms. */
  endAt?: number
  endStatus?: string
  remoteJid: string
  /**
   * Telefone real do chamador (campo `callerPn` do evento). O WhatsApp só
   * manda no 'offer'; no 'terminate', que é quando gravamos, ele não vem.
   * Por isso fica guardado aqui desde o começo da chamada.
   */
  callerPn?: string
  isVideo: boolean
  persisted: boolean
  flushTimer?: ReturnType<typeof setTimeout>
}

class BaileysSession {
  state: SessionState = { status: 'idle' }
  sock: WASocket | null = null
  private ownerUserId: number
  private authDir: string
  private incoming: IncomingMessageHandler
  private statusHandler: MessageStatusHandler | null
  private sessionRepository: WhatsAppSessionRepository
  private reconnectAttempt = 0
  /**
   * State de ligacoes em andamento. Baileys emite varios eventos por call
   * (offer, accept, timeout, reject, terminate) com o mesmo call.id —
   * precisamos rastrear ate o fim pra calcular duracao e decidir se virou
   * atendimento. Limpamos entradas antigas (>5min) pra nao vazar.
   *
   * A entrada NÃO é apagada quando a ligação termina: ela fica com
   * `persisted: true` até a limpeza por idade. É isso que impede a mesma
   * ligação de ser gravada duas vezes quando o WhatsApp manda 'reject' e
   * 'terminate' para o mesmo call.id (acontecia, e duplicava na conversa).
   */
  private callsInFlight = new Map<string, CallInFlight>()

  /** Teto de linhas de instrumentação de sincronização, pra não inundar o log. */
  private contadorSyncLog = 0

  /** Já confirmamos no log que a busca funciona? Evita repetir toda volta. */
  private buscaJaConfirmada = false

  /** Timer da busca periódica de atualizações. Ver iniciarBuscaDeAtualizacoes(). */
  private timerBuscaAtualizacoes?: ReturnType<typeof setInterval>

  /**
   * De quanto em quanto tempo buscamos atualizações do WhatsApp.
   *
   * 60s é o compromisso: a ligação aparece na conversa em no máximo um
   * minuto, e a consulta é barata quando não há nada novo (o servidor
   * responde "nenhuma mudança desde a versão X").
   */
  private static readonly INTERVALO_BUSCA_MS = 60_000

  /**
   * Quanto esperamos, depois do fim da ligação, antes de gravá-la.
   *
   * O WhatsApp entrega os eventos FORA DE ORDEM: o 'accept' (atendeu) chega
   * DEPOIS do 'terminate' (desligou) — observado no log de produção, tanto
   * no mesmo segundo quanto 16s depois. Gravando na hora do 'terminate',
   * toda ligação virava "Não atendida", inclusive as atendidas.
   *
   * Então o encerramento só agenda a gravação; se o 'accept' aparecer dentro
   * dessa janela, ele entra na conta. O preço é o registro surgir na conversa
   * alguns segundos depois da ligação — invisível na prática.
   */
  private static readonly CALL_FLUSH_GRACE_MS = 20_000

  constructor(
    ownerUserId: number,
    authDirRoot: string,
    incoming: IncomingMessageHandler,
    sessionRepository: WhatsAppSessionRepository,
    statusHandler: MessageStatusHandler | null = null,
  ) {
    this.ownerUserId = ownerUserId
    this.authDir = path.join(authDirRoot, String(ownerUserId))
    this.incoming = incoming
    this.statusHandler = statusHandler
    this.sessionRepository = sessionRepository
  }

  /**
   * Grava as credenciais da sessão, tolerando a pasta ter sumido embaixo.
   *
   * O `saveCreds` do Baileys era ligado direto no evento 'creds.update'. Se a
   * gravação falhasse, a promessa rejeitada não tinha quem a tratasse e o
   * Node **derrubava o processo inteiro** — foi o que aconteceu: o deploy
   * levou /opt/brm/staging/auth junto, o WhatsApp pareou, tentou salvar,
   * ENOENT, e o BRM saiu do ar. Um sistema inteiro fora por causa da pasta de
   * credenciais de uma sessão de WhatsApp.
   *
   * Agora a pasta é recriada e a gravação tentada outra vez. Persistindo o
   * erro, ele é registrado e o serviço continua de pé: sessão de WhatsApp
   * quebrada é problema de um módulo, não motivo pra derrubar o resto.
   */
  private async persistCreds(saveCreds: () => Promise<void>): Promise<void> {
    try {
      await saveCreds()
    } catch (err) {
      try {
        await fs.mkdir(this.authDir, { recursive: true })
        await saveCreds()
        console.warn(`[Baileys] pasta de credenciais recriada user=${this.ownerUserId} (${this.authDir})`)
      } catch (erroFinal) {
        console.error(`[Baileys] falha ao salvar credenciais user=${this.ownerUserId}:`, erroFinal)
      }
    }
  }

  /**
   * Busca periodicamente as atualizações de estado do WhatsApp.
   *
   * O WhatsApp deveria AVISAR quando algo muda (notificação `server_sync`), e
   * só então o Baileys busca. Medido no servidor: esse aviso nunca chega a
   * esta sessão — zero notificações e zero buscas desde a conexão. Resultado:
   * o canal por onde viaja o registro das ligações FEITAS fica mudo, e nada
   * do que foi implementado pra lê-lo tem chance de rodar.
   *
   * Então deixamos de esperar o aviso e perguntamos nós mesmos. É a mesma
   * função que o Baileys usa na conexão inicial, só que repetida — a consulta
   * é incremental: pede o que mudou desde a última versão conhecida, e volta
   * vazia quando não há nada.
   */
  private iniciarBuscaDeAtualizacoes(): void {
    if (this.timerBuscaAtualizacoes) return
    this.timerBuscaAtualizacoes = setInterval(() => {
      const sock = this.sock as any
      if (!sock?.resyncAppState) return
      // `resyncAppState` desiste em silêncio quando o canal de estado não
      // está ativo — ela só age se `ws.isOpen` for verdadeiro. Sem registrar
      // isso, "não aconteceu nada" e "nem tentou" ficam indistinguíveis, que
      // foi o que me travou por horas aqui.
      const wsAberto = !!sock?.ws?.isOpen
      // Só a primeira volta é registrada em caso de sucesso: a busca roda a
      // cada minuto e logar sempre encheria o log do servidor pra sempre.
      // Erro continua saindo todas as vezes — esse interessa.
      const primeiraVolta = !this.buscaJaConfirmada
      this.buscaJaConfirmada = true
      // Uma coleção por vez: se uma falhar, as outras seguem.
      for (const colecao of ALL_WA_PATCH_NAMES) {
        Promise.resolve(sock.resyncAppState([colecao], false))
          .then(() => {
            if (primeiraVolta) console.log(`[Baileys][busca] colecao=${colecao} wsAberto=${wsAberto} ok`)
          })
          .catch((err: unknown) =>
            console.warn(`[Baileys][busca] colecao=${colecao} wsAberto=${wsAberto} erro=${(err as Error)?.message ?? err}`)
          )
      }
    }, BaileysSession.INTERVALO_BUSCA_MS)
    console.log(`[Baileys] busca periodica de atualizacoes ativa user=${this.ownerUserId}`)
  }

  private pararBuscaDeAtualizacoes(): void {
    if (!this.timerBuscaAtualizacoes) return
    clearInterval(this.timerBuscaAtualizacoes)
    this.timerBuscaAtualizacoes = undefined
  }

  /**
   * Envolve o logger do Baileys para capturar o registro de chamadas.
   *
   * As ligações FEITAS pelo celular não chegam pelo evento 'call' (que só
   * emite entrada). Elas chegam pela sincronização de estado, como uma ação
   * `callLogAction` — e o Baileys não trata esse tipo: cai no ramo final de
   * `processSyncAction`, que apenas escreve "unprocessable update" em nível
   * debug e descarta.
   *
   * O logger é o único ponto de entrada que a biblioteca oferece para esse
   * dado sem alterar o pacote (patch em node_modules se perderia no próximo
   * `npm install`). Interceptamos a chamada de log, pescamos o registro e
   * seguimos repassando tudo ao logger original — nada de saída muda.
   *
   * Vale notar que a interceptação independe do nível de log configurado: o
   * Baileys CHAMA logger.debug de qualquer forma; é o logger quem decide se
   * escreve. Nós vemos a chamada antes dessa decisão.
   */
  private envolverLogger(base: any): any {
    const envolvido: any = {
      trace: (obj: any, msg?: string) => {
        // 'processing sync action' é emitido pelo Baileys para TODA ação de
        // sincronização, tratada ou não. É o único lugar onde dá pra ver o
        // que o WhatsApp realmente manda — e foi assim que descobrimos que
        // ligação feita não vinha por aqui. Logamos só o NOME do campo, nunca
        // o conteúdo: não é lugar de despejar dado de cliente no log.
        try {
          if (msg === 'processing sync action') {
            const valor = obj?.syncAction?.syncAction?.value
            const tipos = valor ? Object.keys(valor).join(',') : 'vazio'
            const indice = obj?.syncAction?.index?.[0] ?? '?'
            this.contadorSyncLog++
            if (this.contadorSyncLog <= 300) {
              console.log(`[Baileys][syncaction] user=${this.ownerUserId} index=${indice} campos=${tipos}`)
            }
          }
        } catch { /* instrumentação nunca derruba o socket */ }
        return base.trace?.(obj, msg)
      },
      info: (...args: any[]) => base.info?.(...args),
      warn: (...args: any[]) => base.warn?.(...args),
      error: (...args: any[]) => base.error?.(...args),
      fatal: (...args: any[]) => base.fatal?.(...args),
      child: (bindings: any) => this.envolverLogger(base.child?.(bindings) ?? base),
      debug: (obj: any, msg?: string) => {
        try {
          if (msg === 'unprocessable update') {
            const registro = obj?.syncAction?.syncAction?.value?.callLogAction?.callLogRecord
            // index = [tipo, id, msgId, fromMe] — o id é o JID da conversa.
            const jidConversa = obj?.syncAction?.index?.[1] ?? obj?.id
            if (registro) void this.handleCallLogRecord(registro, jidConversa)
          }
        } catch (err) {
          // Falha aqui nunca pode derrubar o socket: isto é um logger.
          console.error('[Baileys] erro lendo registro de chamada:', err)
        }
        return base.debug?.(obj, msg)
      },
    }
    // `level` é propriedade viva no pino: o Baileys lê e às vezes escreve.
    Object.defineProperty(envolvido, 'level', {
      get: () => base.level,
      set: (v) => { base.level = v },
      enumerable: true,
    })
    return envolvido
  }

  /** O JID é de uma das nossas próprias identidades (número ou LID)? */
  private ehMeuJid(jid?: string | null): boolean {
    if (!jid) return false
    const base = (j: unknown) => String(j ?? '').split('@')[0].split(':')[0]
    const meus = [this.sock?.user?.id, (this.sock?.user as any)?.lid].map(base).filter(Boolean)
    return meus.includes(base(jid))
  }

  /**
   * Descobre com quem foi a ligação, a partir do registro do WhatsApp.
   *
   * Em ligação de saída, tanto `callCreatorJid` quanto a chave da conversa
   * apontam para nós mesmos. O outro lado está em `participants` — e pode vir
   * como LID, o identificador opaco que não é telefone. A biblioteca mantém a
   * tradução de LID para número; usamos ela antes de desistir.
   */
  private async resolverDestinatario(record: any, jidConversa?: string): Promise<string | undefined> {
    const candidatos: Array<string | undefined> = [
      ...((record.participants ?? []) as any[]).map((p) => p?.userJid as string | undefined),
      jidConversa,
      record.callCreatorJid as string | undefined,
    ]
    const doOutroLado = candidatos.filter((j): j is string => !!j && !this.ehMeuJid(j))
    const comTelefone = doOutroLado.find((j) => !j.endsWith('@lid'))
    if (comTelefone) return comTelefone

    for (const lid of doOutroLado) {
      try {
        const pn = await (this.sock as any)?.signalRepository?.lidMapping?.getPNForLID?.(lid)
        if (pn) return pn
      } catch {
        /* tradução indisponível: seguimos pro próximo candidato */
      }
    }
    return doOutroLado[0]
  }

  /**
   * Grava uma ligação a partir do registro que o WhatsApp sincroniza.
   *
   * Só trata ligações de SAÍDA. As de entrada já vêm pelo evento 'call',
   * caminho que funciona e traz o telefone real do chamador; aceitar as duas
   * fontes para o mesmo sentido só criaria registro duplicado.
   */
  private async handleCallLogRecord(record: any, jidConversa?: string): Promise<void> {
    const parent = (BaileysWhatsAppProvider as any).__lastInstance as BaileysWhatsAppProvider | undefined
    if (record.isIncoming) return

    const resultado = RESULTADO_LIGACAO[numeroDoProto(record.callResult)]
    if (!resultado) return // agendada, em curso ou inválida: não é ligação acontecida

    // A sincronização entrega o histórico antigo junto quando a sessão é
    // pareada de novo. Sem esta guarda, meses de ligações entrariam todas
    // de uma vez, carimbadas com a data de hoje, no meio das conversas.
    const inicioMs = numeroDoProto(record.startTime) * 1000
    if (inicioMs && Date.now() - inicioMs > 10 * 60_000) {
      if (parent) parent.logEvent(this.ownerUserId, 'call_log_antigo',
        `callId=${record.callId} inicio=${new Date(inicioMs).toISOString()}`)
      return
    }

    const duracaoSec = numeroDoProto(record.duration)
    let mediaType: 'call_missed' | 'call_short' | 'call_answered'
    let label: string
    if (!resultado.atendida) {
      mediaType = 'call_missed'
      label = resultado.rotulo
    } else if (duracaoSec > 2) {
      mediaType = 'call_answered'
      const min = Math.floor(duracaoSec / 60)
      const sec = duracaoSec % 60
      label = min > 0 ? `${min}min ${sec}s` : `${sec}s`
    } else if (duracaoSec > 0) {
      mediaType = 'call_short'
      label = `Atendida ${duracaoSec}s`
    } else {
      mediaType = 'call_answered'
      label = 'Atendida'
    }

    // Numa ligação FEITA, o criador da chamada e a chave da conversa são NÓS
    // MESMOS — usá-los arquivaria a ligação numa conversa com o nosso próprio
    // número. Quem interessa é o outro lado, e ele está em `participants`.
    const jidAlvo = await this.resolverDestinatario(record, jidConversa)
    const telefone = extractPhoneFromJid(jidAlvo)
    const kind = record.isVideo ? 'Videochamada' : 'Ligacao de voz'
    if (parent) parent.logEvent(this.ownerUserId, 'call_log_saida',
      `phone=${telefone} jid=${jidAlvo ?? 'nao resolvido'} resultado=${resultado.rotulo} duracao=${duracaoSec}s callId=${record.callId}`)

    // Sem o telefone de verdade não gravamos: a ligação abriria uma conversa
    // órfã, com um número que não existe. Já aconteceu com as recebidas e
    // custou caro pra descobrir.
    if (!telefone || !jidAlvo || jidAlvo.endsWith('@lid')) return
    try {
      await this.incoming({
        ownerUserId: this.ownerUserId,
        fromPhone: telefone,
        fromName: null,
        content: `📞 ${kind} — ${label}`,
        // Mesmo id da chamada: se o registro chegar duas vezes, o
        // chat-service deduplica por provider_message_id.
        providerMessageId: record.callId ?? null,
        mediaUrl: null,
        mediaType,
        callDurationSec: resultado.atendida && duracaoSec > 0 ? duracaoSec : null,
        direction: 'outbound',
      })
    } catch (err) {
      console.error('[Baileys] Erro persistindo registro de chamada:', err)
      if (parent) parent.logEvent(this.ownerUserId, 'call_log_error', String((err as Error)?.message || err))
    }
  }

  async connect(): Promise<void> {
    console.log(`[Baileys] connect() start user=${this.ownerUserId}`)
    await fs.mkdir(this.authDir, { recursive: true })
    const { state, saveCreds } = await useMultiFileAuthState(this.authDir)

    // fetchLatestBaileysVersion faz HTTP pro GitHub pra pegar a versao mais
    // recente do WhatsApp Web. Em servidores sem net externa (ou lentos),
    // isso trava o start do QR indefinidamente. Damos 3s de timeout e caimos
    // pra uma versao hardcoded conhecida-boa. Baileys tolera versoes minor
    // desatualizadas por semanas sem problema.
    let version: [number, number, number] = [2, 3000, 1015901307]
    try {
      const result = await Promise.race([
        fetchLatestBaileysVersion(),
        new Promise<{ version: [number, number, number] }>((_, reject) =>
          setTimeout(() => reject(new Error('fetchLatestBaileysVersion timeout')), 3000),
        ),
      ])
      version = result.version as [number, number, number]
      console.log(`[Baileys] versao atual: ${version.join('.')}`)
    } catch (err) {
      console.warn(`[Baileys] fallback pra versao hardcoded ${version.join('.')}:`, err)
    }

    this.setStatus('connecting')

    const sock = makeWASocket({
      version,
      auth: state,
      printQRInTerminal: false,
      // Logger envolvido — é por ele que o registro de ligações FEITAS
      // chega até nós. Ver envolverLogger().
      logger: this.envolverLogger(DEFAULT_CONNECTION_CONFIG.logger),
      // Browser 'Desktop' com nome fixo — o WhatsApp Web trata sockets
      // Desktop com priorizacao mais alta e menos frequencia de kick por
      // idle, comportamento mais estavel pra longo prazo (comparado a
      // 'Chrome' generico).
      browser: ['BRM Desktop', 'Desktop', '1.0.0'],
      // KeepAlive agressivo (25s) — evita que o WhatsApp derrube o socket
      // por idle. Default do Baileys e 30s. Reduzimos pra dar margem.
      keepAliveIntervalMs: 25_000,
      // Timeout maior pra conectar em redes lentas ou com jitter
      connectTimeoutMs: 60_000,
      // Query timeout maior — algumas operacoes (list chats iniciais)
      // demoram em contas com muitas conversas
      defaultQueryTimeoutMs: 60_000,
      // Marca online ao conectar — WhatsApp entrega mensagens pendentes
      // imediatamente (msgs que ficaram esperando enquanto o socket
      // estava offline)
      markOnlineOnConnect: true,
      // Nao pega historico completo (so mensagens novas apos conectar).
      // Mensagens que chegaram enquanto o socket estava offline sao
      // enviadas pelo WhatsApp assim que reconectar (comportamento
      // padrao do WhatsApp Web).
      syncFullHistory: false,
      // Emite eventos das mensagens que o proprio user mandou pelo celular —
      // corretor envia direto do WhatsApp do celular e a mensagem aparece
      // no BRM automaticamente. Duplicacao de msgs enviadas pelo BRM e
      // filtrada por providerMessageId no handleMessages.
      emitOwnEvents: true,
    })
    console.log(`[Baileys] socket criado user=${this.ownerUserId}`)
    this.sock = sock

    sock.ev.on('creds.update', () => { void this.persistCreds(saveCreds) })
    sock.ev.on('connection.update', (update) => this.handleConnectionUpdate(update))
    sock.ev.on('messages.upsert', (m) => this.handleMessages(m))
    // messages.update = eventos de mudanca de status (delivered=2 ticks,
    // read=2 azuis). Sem esse listener, msgs outbound ficam pra sempre
    // com 1 tick no BRM mesmo tendo sido entregues.
    sock.ev.on('messages.update', (updates) => this.handleMessageUpdates(updates))
    // Eventos de chamada (voz/video). Baileys nao permite atender — so
    // notifica quando alguem liga. Persistimos como 'call_missed' pro
    // corretor ver que teve uma tentativa de ligacao.
    sock.ev.on('call', (calls) => this.handleCalls(calls))
    // Presenca (online/digitando/visto por ultimo). Baileys so emite se
    // o contato nao tiver bloqueado "Status" nas configuracoes de privacidade.
    sock.ev.on('presence.update', (upd: any) => this.handlePresenceUpdate(upd))
  }

  /**
   * Processa evento de presenca do WhatsApp. Guarda em memoria no provider
   * singleton (via (BaileysWhatsAppProvider as any).__lastInstance) pra o
   * endpoint HTTP consultar sem round-trip ao WhatsApp.
   */
  private handlePresenceUpdate(upd: any): void {
    const parent = (BaileysWhatsAppProvider as any).__lastInstance as BaileysWhatsAppProvider | undefined
    if (!parent) return
    const id = upd?.id as string | undefined
    const presences = upd?.presences as Record<string, { lastKnownPresence?: string; lastSeen?: number }> | undefined
    if (!id || !presences) return
    for (const [participantJid, p] of Object.entries(presences)) {
      const digits = (participantJid.split('@')[0] || '').replace(/\D/g, '')
      if (!digits) continue
      const key = `${this.ownerUserId}:${digits}`
      parent.presences.set(key, {
        state: p.lastKnownPresence || 'unavailable',
        lastSeen: p.lastSeen,
        at: Date.now(),
      })
    }
  }

  /**
   * Assina presenca de um contato (precisa pra Baileys comecar a receber
   * presence.update desse JID). Chamado pelo endpoint HTTP sempre que o
   * frontend abrir uma conversa.
   */
  async subscribePresenceInternal(phone: string): Promise<void> {
    if (!this.sock) return
    const digits = (phone || '').replace(/\D/g, '')
    if (!digits) return
    const jid = `${digits}@s.whatsapp.net`
    try { await this.sock.presenceSubscribe(jid) } catch { /* ignore */ }
  }

  async disconnect(): Promise<void> {
    this.pararBuscaDeAtualizacoes()
    if (this.sock) {
      try {
        await this.sock.logout()
      } catch {
        try { this.sock.end(undefined) } catch { /* ignore */ }
      }
      this.sock = null
    }
    this.setStatus('disconnected')
    // Provider não conhece accountId — usa variante interna (rule 9).
    await this.sessionRepository.updateStatusInternal(this.ownerUserId, 'disconnected').catch(() => undefined)
  }

  // ----- internos -----

  private setStatus(status: SessionStatus, extra?: Partial<SessionState>): void {
    this.state = {
      ...this.state,
      ...extra,
      status,
      // limpa o QR uma vez conectado (não precisa mais)
      qrCode: status === 'connected' ? null : extra?.qrCode ?? this.state.qrCode,
    }
  }

  private async handleConnectionUpdate(update: any): Promise<void> {
    const { connection, lastDisconnect, qr } = update

    if (qr) {
      // Converte QR cru em data URL PNG para o frontend exibir
      try {
        const qrDataUrl = await QRCode.toDataURL(qr, { width: 240, margin: 1 })
        this.setStatus('pending_qr', { qrCode: qrDataUrl })
      } catch (error) {
        console.error('[Baileys] Erro gerando QR data URL:', error)
      }
    }

    if (connection === 'open') {
      this.reconnectAttempt = 0
      const phoneNumber = extractPhoneFromJid(this.sock?.user?.id)
      const displayName = this.sock?.user?.name ?? null
      this.setStatus('connected', { phoneNumber, displayName, qrCode: null })

      // Registra a sessão na tabela do banco — daqui pra frente o resto do
      // BRM enxerga esse usuário como "WhatsApp conectado".
      if (phoneNumber) {
        // Provider não conhece accountId em memória — usa variante interna
        // que deriva account_id via subquery em users (rule 9).
        await this.sessionRepository
          .upsertInternal(this.ownerUserId, phoneNumber, displayName)
          .catch((error) => console.error('[Baileys] Erro upserting session:', error))
      }

      this.iniciarBuscaDeAtualizacoes()
    }

    if (connection === 'close') {
      // O socket morreu; o timer apontaria pra um socket que não existe mais.
      // A reconexão chama iniciarBuscaDeAtualizacoes() de novo ao abrir.
      this.pararBuscaDeAtualizacoes()
      const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut
      console.log(
        `[Baileys] connection closed for user=${this.ownerUserId} statusCode=${statusCode} shouldReconnect=${shouldReconnect}`
      )
      this.setStatus(shouldReconnect ? 'connecting' : 'disconnected')

      if (shouldReconnect) {
        // Reconexao INFINITA com backoff exponencial (cap 30s). WhatsApp
        // Web no navegador tenta reconectar indefinidamente enquanto o
        // dispositivo estiver logado — replicamos esse comportamento.
        // Sequencia de delays: 1.5s, 3s, 6s, 12s, 24s, 30s, 30s, 30s...
        this.reconnectAttempt++
        const delay = Math.min(30_000, 1500 * Math.pow(2, Math.min(this.reconnectAttempt - 1, 5)))
        console.log(`[Baileys] reagendando reconexao user=${this.ownerUserId} tentativa=${this.reconnectAttempt} delay=${delay}ms`)
        setTimeout(() => {
          this.connect().catch((err) =>
            console.error(`[Baileys] falha na reconexao user=${this.ownerUserId}:`, err),
          )
        }, delay)
      } else {
        // Logout do dispositivo (usuario desconectou pelo celular ou
        // apagou o pareamento) — limpa auth em disco pra evitar loop de
        // "creds mortos" na proxima tentativa de conectar. Sem este rm,
        // startSession() carrega credenciais invalidadas, WhatsApp emite
        // outro loggedOut imediato, QR nunca e gerado — loop silencioso.
        console.log(`[Baileys] loggedOut user=${this.ownerUserId}: apagando authDir ${this.authDir}`)
        await fs.rm(this.authDir, { recursive: true, force: true }).catch((err) => {
          console.error(`[Baileys] falha ao limpar authDir user=${this.ownerUserId}:`, err)
        })
        // Provider não conhece accountId — variante interna (rule 9).
        await this.sessionRepository.updateStatusInternal(this.ownerUserId, 'disconnected').catch(() => undefined)
      }
    }
  }

  private async handleMessages({ messages, type }: any): Promise<void> {
    const parent = (BaileysWhatsAppProvider as any).__lastInstance
    if (parent) parent.logEvent(this.ownerUserId, 'messages.upsert', `type=${type} count=${messages?.length || 0}`)
    // Aceita 'notify' (msgs em tempo real) E 'append' (backlog offline entregue
    // apos reconectar o celular). Sem 'append', msgs que chegaram durante o
    // socket desconectado sao silenciosamente perdidas. Dedup por
    // provider_message_id em chat-service.receiveMessage protege contra
    // duplicatas caso o Baileys reentregue uma msg ja processada.
    // 'prepend' (historico via syncFullHistory) continua rejeitado por default.
    if (type !== 'notify' && type !== 'append') return
    for (const msg of messages || []) {
      if (!msg.message) {
        // Algumas versoes do Baileys entregam metadata de call com msg.message=null
        // (vem em msg.messageStubType ou direto em msg). Logar keys + stubType pra
        // nao descartar silenciosamente ligacoes que chegam em shape inesperado.
        if (parent) parent.logEvent(
          this.ownerUserId,
          'skip',
          `reason=no_message keys=${Object.keys(msg).join(',')} stubType=${msg.messageStubType ?? 'none'}`
        )
        continue
      }
      const remoteJid: string | undefined = msg.key?.remoteJid
      if (!remoteJid || remoteJid.endsWith('@g.us')) {
        if (parent) parent.logEvent(this.ownerUserId, 'skip', `reason=group jid=${remoteJid}`)
        continue
      }
      // Pula posts de status do WhatsApp (publicados via Status/Stories).
      // Chegam com remoteJid = 'status@broadcast' e poluem a lista de
      // conversas se persistidos. Nao sao msgs direcionadas a ninguem.
      if (remoteJid === 'status@broadcast' || remoteJid.endsWith('@broadcast')) {
        if (parent) parent.logEvent(this.ownerUserId, 'skip', `reason=status_broadcast jid=${remoteJid}`)
        continue
      }
      const m = msg.message
      // Log 1-linha das keys do payload — se Baileys renomear callLogMesssage
      // num upgrade futuro do WAProto, vemos aqui sem precisar instrumentar.
      if (parent) parent.logEvent(
        this.ownerUserId,
        'msg_shape',
        `keys=${Object.keys(m).join(',')} fromMe=${!!msg.key?.fromMe}`
      )
      // Ligacao (inbound OU outbound) — WhatsApp envia como msg especial
      // via callLogMesssage (sim, 3 's' — typo no protocol oficial).
      // Essa e a UNICA forma confiavel de capturar ligacoes feitas pelo
      // proprio celular pareado (sock.ev.on('call') so emite inbound
      // e mesmo assim inconsistente). Processado AQUI antes do filtro de
      // protocol pra nao ser descartado.
      const callLog = m?.callLogMesssage || (m as any)?.callLogMessage
      if (callLog) {
        if (parent) parent.logEvent(
          this.ownerUserId,
          'call_log_detected',
          `remoteJid=${msg.key?.remoteJid} fromMe=${!!msg.key?.fromMe} outcome=${callLog.callOutcome} durationSecs=${callLog.durationSecs} isVideo=${!!callLog.isVideo}`
        )
        await this.handleCallLogMessage(msg, callLog, !!msg.key?.fromMe)
        continue
      }
      // Pula protocol/reaction/pollUpdate messages — nao sao msgs humanas,
      // sao eventos de sync (protocolo WhatsApp, reacoes, votos em enquete).
      // Se persistidos, aparecem como balao vazio ou lixo na conversa.
      if (m?.protocolMessage || m?.reactionMessage || m?.pollUpdateMessage
          || m?.senderKeyDistributionMessage || m?.messageContextInfo && Object.keys(m).length === 1) {
        if (parent) parent.logEvent(this.ownerUserId, 'skip', `reason=protocol_or_reaction`)
        continue
      }
      // fromMe=true = corretor mandou do proprio celular. Registramos como
      // outbound. Se a msg foi enviada via BRM (sendMessage), ela ja existe
      // no banco com o mesmo providerMessageId — o chat-service.receiveMessage
      // deduplica por provider_message_id.
      const fromMe = !!msg.key?.fromMe

      // LID Migration do WhatsApp (2024+): remoteJid pode vir como
      // 'XXXXXX@lid' (Local ID, opaco) em vez do phone number normal
      // '55XXX@s.whatsapp.net'. Se salvarmos o LID como contact_phone,
      // vira conversa duplicada e o filtro por cliente cadastrado nao bate.
      // Baileys expoe o phone number real em msg.key.senderPn (versoes
      // recentes) ou msg.key.remoteJidAlt. Preferimos esses, com fallback
      // pro remoteJid original.
      const senderPn: string | undefined = msg.key?.senderPn
      const remoteJidAlt: string | undefined = msg.key?.remoteJidAlt
      const jidForPhone = senderPn || remoteJidAlt || remoteJid
      const fromPhone = extractPhoneFromJid(jidForPhone)
      if (remoteJid.endsWith('@lid') && parent) {
        parent.logEvent(
          this.ownerUserId,
          'lid_detected',
          `remoteJid=${remoteJid} senderPn=${senderPn ?? 'none'} remoteJidAlt=${remoteJidAlt ?? 'none'} resolved=${fromPhone}`
        )
      }
      const fromName: string | null = msg.pushName || null
      const providerMessageId: string | null = msg.key?.id ?? null

      // Detecta tipo da mensagem: text | image | audio | video | document
      const mediaInfo = detectMediaType(msg.message)
      let content = extractTextContent(msg.message) || ''
      let mediaUrl: string | null = null

      if (mediaInfo) {
        // Baixa a midia via Baileys e salva local em uploads/whatsapp/{userId}/
        try {
          const buffer = (await downloadMediaMessage(msg as WAMessage, 'buffer', {})) as Buffer
          const ext = mediaInfo.ext
          const filename = `${providerMessageId ?? Date.now()}.${ext}`
          const relDir = path.join('uploads', 'whatsapp', String(this.ownerUserId))
          const absDir = path.resolve(relDir)
          await fs.mkdir(absDir, { recursive: true })
          await fs.writeFile(path.join(absDir, filename), buffer)
          mediaUrl = `/${relDir.replace(/\\/g, '/')}/${filename}`
          // Se nao tem legenda, coloca placeholder pro frontend saber que
          // e mensagem de midia (o media_type ja diferencia, mas ajuda
          // na UI generica que renderiza content string)
          if (!content) content = mediaLabel(mediaInfo.type)
        } catch (err) {
          console.error('[Baileys] Erro baixando midia:', err)
          // Sem midia baixada: ainda persiste como texto placeholder
          if (!content) content = mediaLabel(mediaInfo.type)
        }
      }

      // Sem texto E sem midia = evento vazio (sticker, protocol msg) — pula
      if (!content && !mediaUrl) continue

      try {
        await this.incoming({
          ownerUserId: this.ownerUserId,
          fromPhone: fromPhone || remoteJid,
          fromName,
          content,
          providerMessageId,
          mediaUrl,
          mediaType: mediaInfo?.type ?? null,
          direction: fromMe ? 'outbound' : 'inbound',
        })
        if (parent) parent.logEvent(this.ownerUserId, 'persisted', `${fromMe ? 'OUT' : 'IN'} from=${fromPhone} content=${content.slice(0, 40)}`)
      } catch (error) {
        console.error('[Baileys] Erro persistindo mensagem entrante:', error)
        if (parent) parent.logEvent(this.ownerUserId, 'error', String(error).slice(0, 200))
      }
    }
  }

  /**
   * Handler de messages.update. Baileys emite quando uma msg outbound muda
   * de estado no WhatsApp. Os codigos de status sao:
   *   1 = PENDING        (aguardando envio)
   *   2 = SERVER_ACK     (1 tick — servidor WA recebeu)
   *   3 = DELIVERY_ACK   (2 ticks — celular destino recebeu)
   *   4 = READ           (2 ticks azuis — destinatario abriu)
   *   5 = PLAYED         (audio ouvido)
   *   0 = ERROR
   * Mapeamos: 3 -> 'delivered', 4/5 -> 'read', 0 -> 'failed'.
   * Codigos <=2 sao ignorados (msg ja e criada como 'sent' no chat-service).
   */
  private async handleMessageUpdates(updates: any[]): Promise<void> {
    if (!this.statusHandler) return
    for (const update of updates || []) {
      const providerMessageId = update?.key?.id
      const statusCode = update?.update?.status
      if (!providerMessageId || typeof statusCode !== 'number') continue
      let mapped: 'delivered' | 'read' | 'failed' | null = null
      if (statusCode === 0) mapped = 'failed'
      else if (statusCode === 3) mapped = 'delivered'
      else if (statusCode === 4 || statusCode === 5) mapped = 'read'
      if (!mapped) continue
      try {
        await this.statusHandler({ providerMessageId, status: mapped })
      } catch (err) {
        console.error('[Baileys] Erro atualizando status:', err)
      }
    }
  }

  /**
   * Handler de eventos de ligacao. Baileys emite SEQUENCIA de eventos
   * por call com o mesmo call.id:
   *   offer     -> tocou (sempre primeiro)
   *   accept    -> atendida (opcional — so se alguem atendeu)
   *   terminate -> encerrada (quase sempre vem; marca o fim)
   *   timeout   -> ninguem atendeu em X seg
   *   reject    -> recusada
   *
   * Regras do produto:
   *   - Nao atendida (sem accept): media_type = 'call_missed'
   *   - Atendida com duracao <= 2s: media_type = 'call_short'
   *   - Atendida com duracao > 2s:  media_type = 'call_answered'
   *                                 + CONTA como 1 atendimento do dia
   *
   * Pra calcular duracao, guardamos offerAt/acceptAt em memoria por
   * call.id. Quando chega terminate/timeout/reject, persistimos a msg
   * (ou atualizamos se ja foi persistida parcialmente). Limpeza de
   * entradas orfas (nunca receberam terminate) roda no proprio handler.
   */
  /**
   * Processa callLogMesssage — mensagem especial que o WhatsApp envia via
   * messages.upsert quando uma ligacao (voz/video, inbound/outbound) acontece.
   * E o unico jeito confiavel de capturar ligacoes outbound (o evento 'call'
   * do sock.ev so emite inbound e mesmo assim inconsistente).
   *
   * callLogMesssage traz:
   *   - isVideo: bool
   *   - callOutcome: 0=CONNECTED, 1=MISSED, 2=FAILED, 3=REJECTED,
   *                  4=ACCEPTED_ELSEWHERE, 5=ONGOING, 6/7=SILENCED_*
   *   - durationSecs: int (segundos exatos)
   */
  private async handleCallLogMessage(msg: any, callLog: any, fromMe: boolean): Promise<void> {
    const parent = (BaileysWhatsAppProvider as any).__lastInstance as BaileysWhatsAppProvider | undefined
    const remoteJid: string | undefined = msg.key?.remoteJid
    if (!remoteJid || remoteJid.endsWith('@g.us') || remoteJid === 'status@broadcast') {
      if (parent) parent.logEvent(this.ownerUserId, 'call_log_skip', `reason=invalid_jid jid=${remoteJid}`)
      return
    }
    const senderPn: string | undefined = msg.key?.senderPn
    const remoteJidAlt: string | undefined = msg.key?.remoteJidAlt
    const jidForPhone = senderPn || remoteJidAlt || remoteJid
    const fromPhone = extractPhoneFromJid(jidForPhone)
    if (!fromPhone) {
      if (parent) parent.logEvent(this.ownerUserId, 'call_log_skip', `reason=no_phone jid=${jidForPhone}`)
      return
    }

    // Normaliza enum (pode vir como number ou string dependendo da versao)
    const outcome = typeof callLog.callOutcome === 'number'
      ? callLog.callOutcome
      : parseInt(String(callLog.callOutcome ?? 1), 10)
    // Long -> number
    const rawDur = callLog.durationSecs
    const durationSec = typeof rawDur === 'number'
      ? rawDur
      : (rawDur && typeof rawDur.toNumber === 'function' ? rawDur.toNumber() : parseInt(String(rawDur ?? 0), 10))
    const isVideo = !!callLog.isVideo

    // Classifica
    let mediaType: 'call_missed' | 'call_short' | 'call_answered'
    let statusLabel: string
    const wasConnected = outcome === 0 // CONNECTED
    if (!wasConnected) {
      // MISSED, FAILED, REJECTED, ACCEPTED_ELSEWHERE, SILENCED_* — tudo vira missed
      mediaType = 'call_missed'
      statusLabel = fromMe ? 'Nao atendida' : 'Perdida'
    } else if (durationSec <= 2) {
      mediaType = 'call_short'
      statusLabel = `Atendida ${durationSec}s`
    } else {
      mediaType = 'call_answered'
      const min = Math.floor(durationSec / 60)
      const sec = durationSec % 60
      statusLabel = min > 0 ? `${min}min ${sec}s` : `${sec}s`
    }

    const tipo = isVideo ? 'Videochamada' : 'Ligacao de voz'
    const content = `📞 ${tipo} — ${statusLabel}`
    const providerMessageId = msg.key?.id ?? null

    try {
      await this.incoming({
        ownerUserId: this.ownerUserId,
        fromPhone,
        fromName: msg.pushName || null,
        content,
        providerMessageId,
        mediaUrl: null,
        mediaType,
        callDurationSec: wasConnected ? durationSec : null,
        // Direcao: fromMe=true = corretor ligou pro cliente; fromMe=false = cliente ligou pro corretor
        direction: fromMe ? 'outbound' : 'inbound',
      })
      if (parent) parent.logEvent(
        this.ownerUserId,
        'call_log_persisted',
        `phone=${fromPhone} mediaType=${mediaType} durationSec=${durationSec} direction=${fromMe ? 'outbound' : 'inbound'}`
      )
    } catch (err) {
      console.error('[Baileys] Erro persistindo callLogMesssage:', err)
      if (parent) parent.logEvent(this.ownerUserId, 'call_log_error', String((err as Error)?.message || err))
    }
  }

  private async handleCalls(calls: any[]): Promise<void> {
    const parent = (BaileysWhatsAppProvider as any).__lastInstance as BaileysWhatsAppProvider | undefined
    const now = Date.now()
    // Limpa calls antigas (>5min). Uma com gravação agendada é poupada: o
    // prazo da carência é de segundos, mas apagar a entrada antes dele
    // cancelaria a gravação da ligação.
    for (const [id, c] of this.callsInFlight) {
      if (now - c.offerAt > 5 * 60_000 && !c.flushTimer) this.callsInFlight.delete(id)
    }

    for (const call of calls || []) {
      const callId = call.id as string | undefined
      const remoteJid: string | undefined = call.from
      const status = call.status as string | undefined
      if (parent) parent.logEvent(
        this.ownerUserId,
        'call_event',
        `status=${status} id=${callId} from=${remoteJid} isVideo=${!!call.isVideo} offline=${!!call.offline}`
      )
      if (!callId || !remoteJid || remoteJid.endsWith('@g.us')) continue

      // Horário do próprio WhatsApp. O relógio de chegada do evento não serve
      // pra medir duração porque os eventos chegam fora de ordem.
      const eventoEm = call.date instanceof Date ? call.date.getTime() : now

      // OFFER: guarda state (ainda nao persiste; aguarda o fim pra saber tipo)
      if (status === 'offer') {
        if (!this.callsInFlight.has(callId)) {
          this.callsInFlight.set(callId, {
            offerAt: eventoEm,
            remoteJid,
            callerPn: call.callerPn,
            isVideo: !!call.isVideo,
            persisted: false,
          })
        }
        continue
      }
      // ACCEPT: marca o momento do atendimento. Pode chegar DEPOIS do
      // terminate — por isso a gravação espera a janela de carência.
      if (status === 'accept') {
        const existing = this.callsInFlight.get(callId) ?? this.trackCall(callId, call, remoteJid, eventoEm)
        existing.acceptAt = eventoEm
        if (parent && existing.endAt) parent.logEvent(
          this.ownerUserId,
          'call_accept_tardio',
          `id=${callId} accept chegou ${existing.endAt - eventoEm}ms depois do fim persisted=${existing.persisted}`
        )
        continue
      }
      // TERMINATE / TIMEOUT / REJECT: agenda a gravação. Não grava agora:
      // o 'accept' ainda pode estar a caminho.
      if (status === 'terminate' || status === 'timeout' || status === 'reject') {
        const tracked = this.callsInFlight.get(callId) ?? this.trackCall(callId, call, remoteJid, eventoEm)
        if (tracked.persisted || tracked.flushTimer) continue // já gravada ou já agendada
        tracked.endAt = eventoEm
        tracked.endStatus = status
        tracked.flushTimer = setTimeout(
          () => { void this.flushCall(callId) },
          BaileysSession.CALL_FLUSH_GRACE_MS,
        )
        continue
      }
    }
  }

  /** Cria o rastreio de uma ligação que não tinha 'offer' (restart, evento perdido). */
  private trackCall(callId: string, call: any, remoteJid: string, eventoEm: number): CallInFlight {
    const entry: CallInFlight = {
      offerAt: eventoEm,
      remoteJid,
      callerPn: call.callerPn as string | undefined,
      isVideo: !!call.isVideo,
      persisted: false,
    }
    this.callsInFlight.set(callId, entry)
    return entry
  }

  /**
   * Fecha a conta da ligação e grava — uma vez só por call.id.
   * Roda depois da janela de carência, já com o 'accept' em mãos se ele veio.
   */
  private async flushCall(callId: string): Promise<void> {
    const parent = (BaileysWhatsAppProvider as any).__lastInstance as BaileysWhatsAppProvider | undefined
    const tracked = this.callsInFlight.get(callId)
    if (!tracked || tracked.persisted) return
    tracked.persisted = true
    tracked.flushTimer = undefined

    const { acceptAt, endAt, remoteJid } = tracked
    const wasAnswered = acceptAt != null
    // Duração só é confiável quando os dois horários do WhatsApp batem na
    // ordem certa. Fora disso, a ligação foi atendida mas não sabemos por
    // quanto tempo — e dizer "0s" seria inventar.
    const durationSec = wasAnswered && endAt != null && endAt > acceptAt
      ? Math.round((endAt - acceptAt) / 1000)
      : null

    let mediaType: 'call_missed' | 'call_short' | 'call_answered'
    let label: string
    if (!wasAnswered) {
      mediaType = 'call_missed'
      label = 'Nao atendida'
    } else if (durationSec == null) {
      mediaType = 'call_answered'
      label = 'Atendida'
    } else if (durationSec <= 2) {
      mediaType = 'call_short'
      label = `Atendida ${durationSec}s`
    } else {
      mediaType = 'call_answered'
      const min = Math.floor(durationSec / 60)
      const sec = durationSec % 60
      label = min > 0 ? `${min}min ${sec}s` : `${sec}s`
    }

    // `from` pode vir como LID ('XXXX@lid') — identificador opaco da
    // migração de LID do WhatsApp. Extrair o telefone dele produz um
    // número que não existe (14 dígitos, DDI inválido), e a ligação abre
    // uma CONVERSA ÓRFÃ em vez de entrar na conversa real do contato —
    // foi assim que as ligações sumiram da tela.
    //
    // `callerPn` é o campo do próprio Baileys com o número de verdade.
    // Mesma precedência que handleMessages já usava pra mensagens.
    const fromPhone = extractPhoneFromJid(tracked.callerPn || remoteJid)
    if (parent && remoteJid.endsWith('@lid')) parent.logEvent(
      this.ownerUserId,
      'call_lid_resolvido',
      `lid=${remoteJid} callerPn=${tracked.callerPn ?? 'ausente'} phone=${fromPhone}`
    )
    const kind = tracked.isVideo ? 'Videochamada' : 'Ligacao de voz'
    try {
      await this.incoming({
        ownerUserId: this.ownerUserId,
        fromPhone: fromPhone || remoteJid,
        fromName: null,
        content: `📞 ${kind} — ${label}`,
        providerMessageId: callId,
        mediaUrl: null,
        mediaType,
        callDurationSec: durationSec,
        // sock.ev.on('call') so emite INBOUND no Baileys 7.x
        direction: 'inbound',
      })
      if (parent) parent.logEvent(
        this.ownerUserId,
        'call_persisted_via_ev',
        `phone=${fromPhone} mediaType=${mediaType} durationSec=${durationSec ?? 'desconhecida'} status=${tracked.endStatus}`
      )
    } catch (err) {
      console.error('[Baileys] Erro persistindo evento de call:', err)
      if (parent) parent.logEvent(this.ownerUserId, 'call_ev_error', String((err as Error)?.message || err))
    }
  }
}

/**
 * Inspeciona a mensagem Baileys e retorna o tipo de midia + extensao pra
 * salvar o arquivo. Retorna null se e mensagem de texto puro.
 */
function detectMediaType(message: any): { type: 'image' | 'audio' | 'video' | 'document'; ext: string } | null {
  if (message.imageMessage) return { type: 'image', ext: guessExt(message.imageMessage?.mimetype) || 'jpg' }
  if (message.audioMessage) return { type: 'audio', ext: guessExt(message.audioMessage?.mimetype) || 'ogg' }
  if (message.videoMessage) return { type: 'video', ext: guessExt(message.videoMessage?.mimetype) || 'mp4' }
  if (message.documentMessage) return { type: 'document', ext: guessExt(message.documentMessage?.mimetype) || 'bin' }
  return null
}

function guessExt(mime?: string): string | null {
  if (!mime) return null
  const map: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'audio/ogg': 'ogg',
    'audio/mpeg': 'mp3',
    'audio/mp4': 'm4a',
    'audio/webm': 'webm',
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'application/pdf': 'pdf',
  }
  const base = mime.split(';')[0].trim()
  return map[base] || null
}

function mediaLabel(type: 'image' | 'audio' | 'video' | 'document'): string {
  return {
    image: '🖼️ Imagem',
    audio: '🎤 Áudio',
    video: '🎬 Vídeo',
    document: '📎 Documento',
  }[type]
}

// ===========================================================================
// Helpers de conversão JID ↔ telefone
// ===========================================================================

function toJid(phone: string): string {
  const digits = phone.replace(/\D/g, '')
  return `${digits}@s.whatsapp.net`
}

function extractPhoneFromJid(jid?: string | null): string | null {
  if (!jid) return null
  // formato comum: "5511988887777@s.whatsapp.net" ou ".:0@s.whatsapp.net"
  const at = jid.indexOf('@')
  const base = at >= 0 ? jid.slice(0, at) : jid
  // remove sufixo ":0" / ":11" que aparece em alguns JIDs do próprio usuário
  const cleaned = base.split(':')[0].replace(/\D/g, '')
  return cleaned ? `+${cleaned}` : null
}

function extractTextContent(message: any): string | null {
  if (!message) return null
  if (typeof message.conversation === 'string' && message.conversation) {
    return message.conversation
  }
  if (message.extendedTextMessage?.text) {
    return message.extendedTextMessage.text
  }
  if (message.imageMessage?.caption) {
    return message.imageMessage.caption
  }
  if (message.videoMessage?.caption) {
    return message.videoMessage.caption
  }
  return null
}
