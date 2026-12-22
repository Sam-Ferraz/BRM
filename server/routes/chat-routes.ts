import { Request, Response, Router } from 'express'
import jwt from 'jsonwebtoken'
import multer from 'multer'
import { ChatService } from '../services/index.js'
import { ChatEventBus } from '../services/chat-event-bus.js'
import { authenticateToken, requireAccount, AuthenticatedRequest } from '../middleware/auth.js'
import { resolveUserScope } from '../utils/user-scope.js'

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

const isValidTimezone = (value: unknown): value is string => {
  if (typeof value !== 'string') return false
  try {
    Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

// Upload de midia pro WhatsApp (imagem/audio/video/documento). Memory storage
// porque o chat-service salva o buffer em disco depois de decidir o path.
const mediaUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 16 * 1024 * 1024 }, // 16MB — limite do WhatsApp
})

/**
 * /api/chat/* — endpoints de conversas e mensagens.
 *
 * Corretor vê todas as suas conversas; gestor, só as de contatos com negócio
 * criado (admin: de toda a account). Regra em utils/conversation-visibility.
 * Todas as rotas exigem accountId no token (multi-tenancy).
 */
export function createChatRoutes(chatService: ChatService, eventBus?: ChatEventBus): Router {
  const router = Router()

  // --------------------------------------------------------------------------
  // GET /events — Server-Sent Events pra push real-time ao /chat.
  // EventSource nativo NAO envia headers, so query params — por isso o token
  // vem como ?token=xxx (JWT validado inline, sem passar pelo authenticateToken).
  // Em producao atras do nginx, exige `proxy_buffering off` e
  // `proxy_cache off` pra o chunk nao ficar preso no buffer.
  // --------------------------------------------------------------------------
  router.get('/events', async (req: Request, res: Response): Promise<void> => {
    if (!eventBus) {
      res.status(503).json({ error: 'event bus unavailable' })
      return
    }
    const token = String(req.query.token || '')
    if (!token) {
      res.status(401).json({ error: 'token required' })
      return
    }
    let decoded: { userId: number; role: string; accountId?: number }
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET!) as any
    } catch {
      res.status(403).json({ error: 'invalid token' })
      return
    }
    if (!decoded.accountId) {
      res.status(401).json({ error: 'token obsoleto' })
      return
    }

    // SSE headers — explicitos pra desativar buffering em qualquer proxy
    // (nginx, Cloudflare, CloudFront, etc). text/event-stream + no-transform
    // sao criticos pra evitar reescrita de chunks.
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache, no-store, no-transform, must-revalidate')
    res.setHeader('Pragma', 'no-cache')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no') // nginx: desativa proxy_buffering
    res.flushHeaders?.()

    // Primeiro evento = handshake (frontend sabe que conectou)
    res.write(`event: ready\ndata: {}\n\n`)

    // Admin recebe tudo da account (ownerUserId=null); corretor so os eventos dele
    const filter = {
      accountId: decoded.accountId,
      ownerUserId: decoded.role === 'admin' ? null : decoded.userId,
    }
    const viewer = { userId: decoded.userId, role: decoded.role }
    const accountId = decoded.accountId
    // Conversa de outro usuario so chega ao gestor se o contato tem negocio.
    // Em fila, pra checagem assincrona nao trocar a ordem dos eventos.
    let queue: Promise<void> = Promise.resolve()
    const unsubscribe = eventBus.subscribe(filter, (ev) => {
      queue = queue.then(async () => {
        try {
          const allowed =
            ev.ownerUserId === viewer.userId ||
            (await chatService.canViewConversation(accountId, ev.conversationId, viewer))
          if (allowed) res.write(`event: ${ev.kind}\ndata: ${JSON.stringify(ev)}\n\n`)
        } catch {
          // write pode falhar se cliente desconectou; cleanup pelo close
        }
      })
    })

    // Keep-alive comment a cada 15s pra evitar que proxy derrube idle
    // (nginx default proxy_read_timeout = 60s; Cloudflare = 100s; 15s da
    // margem segura mesmo em config conservadora de proxy intermediario)
    const keepAlive = setInterval(() => {
      try { res.write(`: keepalive ${Date.now()}\n\n`) } catch { /* ignore */ }
    }, 15_000)

    req.on('close', () => {
      clearInterval(keepAlive)
      unsubscribe()
    })
  })

  // Lista de conversas (com último preview já enriquecido)
  // Ligações por dia — série "Ligações" do gráfico de atendimento no BI.
  // Fica antes de /conversations/:id por higiene de rota (caminhos distintos
  // aqui, mas a ordem evita surpresa se alguém mudar o prefixo depois).
  router.get('/analytics/calls', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const from = typeof req.query.from === 'string' && ISO_DATE.test(req.query.from) ? req.query.from : undefined
      const to = typeof req.query.to === 'string' && ISO_DATE.test(req.query.to) ? req.query.to : undefined
      if (!from || !to) {
        res.status(400).json({ error: 'Informe "from" e "to" no formato YYYY-MM-DD' })
        return
      }
      const timezone = isValidTimezone(req.query.timezone) ? req.query.timezone : 'America/Sao_Paulo'
      const userId = resolveUserScope(req.query.userId, req.user!)

      const data = await chatService.getCallsByDay(req.user!.accountId, { from, to, timezone, userId })
      res.json({ data })
    } catch (error) {
      console.error('Error in chat calls analytics route:', error)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  router.get('/conversations', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const accountId = req.user!.accountId
      const viewer = { userId: req.user!.userId, role: req.user!.role }
      const result = await chatService.listConversations(accountId, viewer)
      res.json(result)
    } catch (error) {
      console.error('Error listing conversations:', error)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  // Detalhe + histórico de mensagens (também marca como lido)
  router.get('/conversations/:id', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const id = parseInt(req.params.id)
      const accountId = req.user!.accountId
      const viewer = { userId: req.user!.userId, role: req.user!.role }
      const result = await chatService.getConversation(accountId, id, viewer)
      res.json(result)
    } catch (error) {
      if (error instanceof Error && error.message === 'Conversation not found') {
        res.status(404).json({ error: 'Conversation not found' })
        return
      }
      if (error instanceof Error && error.message === 'forbidden') {
        res.status(403).json({ error: 'forbidden' })
        return
      }
      console.error('Error fetching conversation:', error)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  // Abre (ou cria) uma conversa vazia com o contato — sem enviar msg.
  // Usado pela aba Contatos: usuario clica num cliente e ja abre o chat.
  // Nao exige WhatsApp conectado.
  router.post('/conversations/open', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const accountId = req.user!.accountId
      const viewer = { userId: req.user!.userId, role: req.user!.role }
      const { contact_phone, contact_name } = req.body
      const result = await chatService.openConversation(accountId, viewer, contact_phone, contact_name ?? null)
      res.json(result)
    } catch (error) {
      if (error instanceof Error && error.message === 'contact_phone is required') {
        res.status(400).json({ error: error.message })
        return
      }
      console.error('Error opening conversation:', error)
      res.status(500).json({ error: error instanceof Error ? error.message : 'Internal server error' })
    }
  })

  // Inicia uma nova conversa (ou reutiliza existente para o mesmo contato)
  // e já envia a primeira mensagem.
  router.post('/conversations', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const accountId = req.user!.accountId
      const viewer = { userId: req.user!.userId, role: req.user!.role }
      const { contact_phone, contact_name, message } = req.body
      const result = await chatService.startConversation(accountId, viewer, contact_phone, contact_name ?? null, message)
      res.json(result)
    } catch (error) {
      if (error instanceof Error && ['contact_phone is required', 'message is required'].includes(error.message)) {
        res.status(400).json({ error: error.message })
        return
      }
      if (error instanceof Error && error.message === 'whatsapp_not_connected') {
        res.status(409).json({ error: 'whatsapp_not_connected' })
        return
      }
      // Expõe o erro real (ex: Cloud API 401/403 com detalhe da Meta) pra debug
      if (error instanceof Error) {
        console.error('Error starting conversation:', error)
        res.status(500).json({ error: error.message })
        return
      }
      console.error('Error starting conversation:', error)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  // Apaga uma conversa e todas as suas mensagens (CASCADE no schema)
  router.delete('/conversations/:id', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const id = parseInt(req.params.id)
      const accountId = req.user!.accountId
      const viewer = { userId: req.user!.userId, role: req.user!.role }
      const result = await chatService.deleteConversation(accountId, id, viewer)
      res.json(result)
    } catch (error) {
      if (error instanceof Error && error.message === 'Conversation not found') {
        res.status(404).json({ error: 'Conversation not found' })
        return
      }
      if (error instanceof Error && error.message === 'forbidden') {
        res.status(403).json({ error: 'forbidden' })
        return
      }
      if (error instanceof Error) {
        console.error('Error deleting conversation:', error)
        res.status(500).json({ error: error.message })
        return
      }
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  // Envia midia (imagem/audio/video/documento) em conversa existente.
  // Body multipart: campo 'file' + campo opcional 'caption'.
  router.post(
    '/conversations/:id/media',
    authenticateToken,
    requireAccount,
    mediaUpload.single('file'),
    async (req: AuthenticatedRequest, res: Response): Promise<void> => {
      try {
        const id = parseInt(req.params.id)
        const accountId = req.user!.accountId
        const viewer = { userId: req.user!.userId, role: req.user!.role }
        const file = (req as any).file as Express.Multer.File | undefined
        if (!file) {
          res.status(400).json({ error: 'file is required' })
          return
        }
        const caption = typeof req.body?.caption === 'string' ? req.body.caption : undefined
        const message = await chatService.sendMediaMessage(accountId, id, viewer, file, caption)
        res.json({ data: message })
      } catch (error) {
        if (error instanceof Error && error.message === 'Conversation not found') {
          res.status(404).json({ error: 'Conversation not found' })
          return
        }
        if (error instanceof Error && error.message === 'forbidden') {
          res.status(403).json({ error: 'forbidden' })
          return
        }
        if (error instanceof Error) {
          console.error('Error sending media:', error)
          res.status(500).json({ error: error.message })
          return
        }
        res.status(500).json({ error: 'Internal server error' })
      }
    },
  )

  // Envia mensagem em conversa existente
  router.post('/conversations/:id/messages', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const id = parseInt(req.params.id)
      const accountId = req.user!.accountId
      const viewer = { userId: req.user!.userId, role: req.user!.role }
      const { content } = req.body
      const message = await chatService.sendMessage(accountId, id, viewer, content)
      res.json({ data: message })
    } catch (error) {
      if (error instanceof Error && error.message === 'Conversation not found') {
        res.status(404).json({ error: 'Conversation not found' })
        return
      }
      if (error instanceof Error && error.message === 'forbidden') {
        res.status(403).json({ error: 'forbidden' })
        return
      }
      if (error instanceof Error && error.message === 'message is required') {
        res.status(400).json({ error: error.message })
        return
      }
      if (error instanceof Error) {
        console.error('Error sending message:', error)
        res.status(500).json({ error: error.message })
        return
      }
      console.error('Error sending message:', error)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  // Registra ligacao manual na conversa (nao envia pro WhatsApp — so loga)
  router.post('/conversations/:id/call-log', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const id = parseInt(req.params.id)
      const accountId = req.user!.accountId
      const viewer = { userId: req.user!.userId, role: req.user!.role }
      const { direction, answered, duration_sec, duration_minutes, notes } = req.body
      if (direction !== 'inbound' && direction !== 'outbound') {
        res.status(400).json({ error: "direction deve ser 'inbound' ou 'outbound'" })
        return
      }
      const message = await chatService.logCall(accountId, id, viewer, {
        direction,
        answered: typeof answered === 'boolean' ? answered : undefined,
        duration_sec: typeof duration_sec === 'number' ? duration_sec : null,
        duration_minutes: typeof duration_minutes === 'number' ? duration_minutes : null,
        notes: typeof notes === 'string' ? notes : null,
      })
      res.json({ data: message })
    } catch (error) {
      if (error instanceof Error && error.message === 'Conversation not found') {
        res.status(404).json({ error: 'Conversation not found' })
        return
      }
      if (error instanceof Error && error.message === 'forbidden') {
        res.status(403).json({ error: 'forbidden' })
        return
      }
      if (error instanceof Error) {
        console.error('Error logging call:', error)
        res.status(500).json({ error: error.message })
        return
      }
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  // Apaga uma mensagem individual (qualquer status). Nao apaga do WhatsApp
  // — so do BRM. Usado no menu de contexto da bolha da msg.
  router.delete('/messages/:id', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const id = parseInt(req.params.id)
      const accountId = req.user!.accountId
      const viewer = { userId: req.user!.userId, role: req.user!.role }
      const result = await chatService.deleteMessage(accountId, id, viewer)
      res.json(result)
    } catch (error) {
      if (error instanceof Error && error.message === 'Message not found') {
        res.status(404).json({ error: 'Message not found' })
        return
      }
      if (error instanceof Error && error.message === 'forbidden') {
        res.status(403).json({ error: 'forbidden' })
        return
      }
      if (error instanceof Error) {
        console.error('Error deleting message:', error)
        res.status(500).json({ error: error.message })
        return
      }
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  // Reenvia uma msg outbound (tipica: failed). Cria uma msg nova com o
  // mesmo conteudo — a antiga fica no historico.
  router.post('/messages/:id/resend', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const id = parseInt(req.params.id)
      const accountId = req.user!.accountId
      const viewer = { userId: req.user!.userId, role: req.user!.role }
      const result = await chatService.resendMessage(accountId, id, viewer)
      res.json({ data: result })
    } catch (error) {
      if (error instanceof Error && error.message === 'Message not found') {
        res.status(404).json({ error: 'Message not found' })
        return
      }
      if (error instanceof Error && error.message === 'forbidden') {
        res.status(403).json({ error: 'forbidden' })
        return
      }
      if (error instanceof Error && error.message === 'whatsapp_not_connected') {
        res.status(409).json({ error: 'whatsapp_not_connected' })
        return
      }
      if (error instanceof Error) {
        console.error('Error resending message:', error)
        res.status(500).json({ error: error.message })
        return
      }
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  // Endpoint de simulação — recebe uma mensagem entrante como se fosse o
  // webhook do provedor real. Útil para teste local enquanto não há provider.
  // Em produção este endpoint seria substituído pelo handler do webhook.
  router.post('/inbound', authenticateToken, requireAccount, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const viewer = req.user!
      const accountId = viewer.accountId
      const {
        owner_user_id,
        from_phone,
        from_name,
        content,
        provider_message_id,
      } = req.body

      // Admin pode simular entrada para qualquer dono da MESMA account;
      // corretor só para si mesmo.
      const ownerUserId =
        viewer.role === 'admin' && typeof owner_user_id === 'number'
          ? owner_user_id
          : viewer.userId

      const message = await chatService.receiveMessage({
        accountId,
        ownerUserId,
        fromPhone: from_phone,
        fromName: from_name ?? null,
        content,
        providerMessageId: provider_message_id ?? null,
      })
      res.json({ data: message })
    } catch (error) {
      if (error instanceof Error && error.message === 'content is required') {
        res.status(400).json({ error: error.message })
        return
      }
      console.error('Error receiving inbound message:', error)
      res.status(500).json({ error: 'Internal server error' })
    }
  })

  return router
}
