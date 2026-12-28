import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import dotenv from 'dotenv'
import path from 'path'
import { fileURLToPath } from 'url'
import { authLimiter, webhookLimiter } from './middleware/rate-limits.js'
import cron from 'node-cron'
import pool from './database.js'
import { ConversationSummaryService } from './services/conversation-summary-service.js'

// Import repositories
import {
  UserRepository,
  DealRepository,
  ClientRepository,
  ProductRepository,
  AppointmentRepository,
  SalesAgendaRepository,
  FollowUpRepository,
  ProposalRepository,
  WhatsAppSessionRepository,
  ConversationRepository,
  MessageRepository,
  LeadSourceRepository,
  LeadRepository,
  CalendarEventRepository,
  GoogleCalendarRepository,
  ManagedUserRepository,
  PermissionRepository,
  BiRepository,
  PipelineRepository
} from './repositories/index.js'

// Import services
import {
  AuthService,
  DashboardService,
  DealService,
  ClientService,
  ProductService,
  AppointmentService,
  SalesAgendaService,
  FollowUpService,
  ProposalService,
  WhatsAppService,
  ChatService,
  LeadService,
  CalendarEventService,
  GoogleCalendarService,
  UserManagementService,
  PermissionService,
  BiService,
  PipelineService
} from './services/index.js'
import { StubWhatsAppProvider } from './services/whatsapp-provider.js'
import { ChatEventBus } from './services/chat-event-bus.js'
import { BaileysWhatsAppProvider } from './services/baileys-whatsapp-provider.js'
import { CloudApiWhatsAppProvider } from './services/cloud-api-whatsapp-provider.js'
import { MultiWhatsAppProvider } from './services/multi-whatsapp-provider.js'

// Import routes
import { createAuthRoutes } from './routes/auth-routes.js'
import { createDashboardRoutes } from './routes/dashboard-routes.js'
import { createDealRoutes } from './routes/deal-routes.js'
import { createDealLabelRoutes, createDealLabelAssignmentRoutes } from './routes/deal-label-routes.js'
import { DealLabelRepository } from './repositories/deal-label-repository.js'
import { createClientRoutes } from './routes/client-routes.js'
import { createProductRoutes } from './routes/product-routes.js'
import { createPublicApiRoutes } from './routes/public-api-routes.js'
import { createAppointmentRoutes } from './routes/appointment-routes.js'
import { createSalesAgendaRoutes } from './routes/sales-agenda-routes.js'
import { createFollowUpRoutes } from './routes/followup-routes.js'
import { createProposalRoutes } from './routes/proposal-routes.js'
import { createWhatsAppRoutes } from './routes/whatsapp-routes.js'
import { createChatRoutes } from './routes/chat-routes.js'
import { createLeadRoutes } from './routes/lead-routes.js'
import { createMetaRoutes } from './routes/meta-routes.js'
import { MetaOAuthService } from './services/meta-oauth-service.js'
import { createLeadPipelineRoutes } from './routes/lead-pipeline-routes.js'
import { LeadPipelineRepository } from './repositories/lead-pipeline-repository.js'
import { LeadPipelineService } from './services/lead-pipeline-service.js'
import { AccountRepository } from './repositories/account-repository.js'
import { AccountService } from './services/account-service.js'
import { createAccountRoutes } from './routes/account-routes.js'
import { PasswordSetupTokenRepository } from './repositories/password-setup-token-repository.js'
import { EmailService } from './services/email-service.js'
import { PasswordService } from './services/password-service.js'
import { CouponRepository } from './repositories/coupon-repository.js'
import { CouponService } from './services/coupon-service.js'
import { createCouponRoutes } from './routes/coupon-routes.js'
import { ModuleRepository } from './repositories/module-repository.js'
import { ModuleService } from './services/module-service.js'
import { createModuleRoutes, createPublicModuleRoutes } from './routes/module-routes.js'
import { AiAgentConfigRepository } from './repositories/ai-agent-config-repository.js'
import { AiAgentConfigService } from './services/ai-agent-config-service.js'
import { createAiAgentConfigRoutes } from './routes/ai-agent-config-routes.js'
import { createCheckoutRoutes } from './routes/checkout-routes.js'
import { createWhatsAppWebhookRoutes } from './routes/whatsapp-webhook-routes.js'
import { createCalendarRoutes } from './routes/calendar-routes.js'
import { createGoogleCalendarRoutes } from './routes/google-calendar-routes.js'
import { createUserManagementRoutes } from './routes/user-management-routes.js'
import { createPipelineRoutes } from './routes/pipeline-routes.js'
import { createBiRoutes } from './routes/bi-routes.js'

dotenv.config()

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const app = express()
const PORT = process.env.PORT || 3002

// Middleware
// O app roda atrás do nginx. Sem isso o Express enxerga TODA requisição vindo
// de 127.0.0.1 (o proxy), e o rate limit por IP vira um balde único
// compartilhado por todo mundo — Facebook, clientes e navegadores juntos.
// `1` = confia em exatamente um proxy à frente; `true` seria permissivo demais
// (qualquer um poderia forjar X-Forwarded-For e escapar do limite).
app.set('trust proxy', 1)

// -----------------------------------------------------------------------------
// Segurança HTTP (helmet) — headers padrão recomendados.
// CSP fica DESLIGADA porque o Vite/React em prod inclui scripts inline e
// ativar sem tuning quebra a app. Reavaliar após auditoria de assets.
// crossOriginEmbedderPolicy também off porque bloqueia recursos externos
// usados no front (imagens de imóveis no S3).
//
// Nao ha analytics nem pixel de rastreamento em lugar nenhum da plataforma —
// a politica de privacidade publicada afirma isso, entao a afirmacao precisa
// continuar verdadeira. Antes de adicionar qualquer script de terceiro,
// atualize public/privacy.html e avalie se passa a ser necessario pedir
// consentimento de cookies.
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
}))

// CORS: aceita o app (CLIENT_URL) e a landing (LANDING_URL) alem do localhost
// de dev. Landing precisa chamar /api/public/modules e /api/checkout/* pra
// renderizar planos e iniciar a compra.
const corsAllowList = [
  process.env.CLIENT_URL || 'http://localhost:5173',
  process.env.LANDING_URL || 'https://brm.tec.br',
  'http://localhost:5173',
  'http://localhost:4173',
]
app.use(cors({
  origin: (origin, cb) => {
    // Sem origin (curl, mesma origem) sempre libera
    if (!origin) return cb(null, true)
    if (corsAllowList.includes(origin)) return cb(null, true)
    return cb(new Error(`Origem nao permitida: ${origin}`))
  },
  credentials: true,
}))
// `verify` salva o raw body em req.rawBody — necessário pro webhook do
// WhatsApp Cloud API validar a assinatura X-Hub-Signature-256 (HMAC com
// app_secret sobre o corpo original).
app.use(express.json({
  verify: (req, _res, buf) => {
    (req as any).rawBody = buf.toString('utf8')
  }
}))

// KILL SWITCH — quando o browser pede /sw.js, servimos um SW kamikaze
// COM header Clear-Site-Data que força o browser a limpar caches,
// cookies e storage relacionados ao site. Isso resolve o problema de
// Service Workers cacheados de um deploy anterior. Precisa vir ANTES
// do express.static pra sobrescrever o /sw.js do dist.
//
// O header Clear-Site-Data é honrado por todos os browsers modernos
// (Chrome, Edge, Firefox) e é a única forma programática de forçar
// limpeza total sem depender do browser cooperar.
app.get('/sw.js', (_req, res) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate')
  res.setHeader('Clear-Site-Data', '"cache", "storage"')
  res.send(
    `self.addEventListener('install', () => self.skipWaiting());\n` +
    `self.addEventListener('activate', async (e) => {\n` +
    `  e.waitUntil((async () => {\n` +
    `    const keys = await caches.keys();\n` +
    `    await Promise.all(keys.map(k => caches.delete(k)));\n` +
    `    await self.registration.unregister();\n` +
    `    const clients = await self.clients.matchAll({type: 'window'});\n` +
    `    for (const c of clients) c.navigate(c.url);\n` +
    `  })());\n` +
    `});\n` +
    `self.addEventListener('fetch', (e) => e.respondWith(fetch(e.request)));\n`
  )
})

// Serve static files from the Vite build
// In Docker: __dirname = /app/server/dist, so ../../dist = /app/dist
// In dev: __dirname = /project/server/dist, so ../../dist = /project/dist
app.use(express.static(path.join(__dirname, '../../dist')))

// Serve uploaded files (only used when STORAGE_MODE=local)
// Path: project_root/uploads -> served at /uploads/*
const uploadsPath = path.resolve(process.env.LOCAL_STORAGE_PATH || './uploads')
app.use('/uploads', express.static(uploadsPath))

// Health check
app.get('/health', (req, res) => {
  res.json({
    status: 'OK',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    version: process.env.npm_package_version || '1.0.0'
  })
})

// Initialize repositories
const userRepository = new UserRepository()
const dealRepository = new DealRepository()
const dealLabelRepository = new DealLabelRepository()
const clientRepository = new ClientRepository()
const productRepository = new ProductRepository()
const appointmentRepository = new AppointmentRepository()
const salesAgendaRepository = new SalesAgendaRepository()
const followUpRepository = new FollowUpRepository()
const proposalRepository = new ProposalRepository()
const whatsappSessionRepository = new WhatsAppSessionRepository()
const conversationRepository = new ConversationRepository()
const messageRepository = new MessageRepository()
const leadSourceRepository = new LeadSourceRepository()
const leadRepository = new LeadRepository()
const calendarEventRepository = new CalendarEventRepository()
const googleCalendarRepository = new GoogleCalendarRepository()
const managedUserRepository = new ManagedUserRepository()
const biRepository = new BiRepository()
const permissionRepository = new PermissionRepository()
const pipelineRepository = new PipelineRepository()

// Initialize services with dependency injection
const authService = new AuthService(userRepository)
const dashboardService = new DashboardService(
  dealRepository,
  clientRepository,
  productRepository,
  appointmentRepository,
  salesAgendaRepository,
  followUpRepository,
  proposalRepository,
  conversationRepository,
  leadRepository
)
const dealService = new DealService(dealRepository)
const clientService = new ClientService(clientRepository, dealRepository)
const productService = new ProductService(productRepository)
const appointmentService = new AppointmentService(appointmentRepository, followUpRepository)
const salesAgendaService = new SalesAgendaService(salesAgendaRepository)
const followUpService = new FollowUpService(followUpRepository)
const proposalService = new ProposalService(proposalRepository, dealRepository)
const userManagementService = new UserManagementService(managedUserRepository)
const biService = new BiService(biRepository, managedUserRepository)
const permissionService = new PermissionService(permissionRepository)
const pipelineService = new PipelineService(pipelineRepository)
const googleCalendarService = new GoogleCalendarService(googleCalendarRepository)
const calendarEventService = new CalendarEventService(calendarEventRepository, googleCalendarService)

// Provider de WhatsApp:
//   WHATSAPP_PROVIDER=stub      → não conversa de verdade (útil para CI / dev offline)
//   WHATSAPP_PROVIDER=baileys   → WhatsApp Web não-oficial via Baileys (DEFAULT, legado)
//   WHATSAPP_PROVIDER=cloud_api → Meta Cloud API oficial (BYOK por usuário)
//
// Migração em andamento de Baileys → Cloud API. Default continua Baileys
// pra não quebrar instâncias com sessões já conectadas. Quando a UI de
// cadastro de credenciais Cloud API estiver pronta e os usuários tiverem
// suas WABAs configuradas, mudamos o default por env var.
//
// Provider e ChatService têm uma dependência circular: o provider precisa
// chamar chatService.receiveMessage quando chega mensagem entrante, mas
// o chatService já depende do provider para enviar. Resolvemos com uma
// referência tardia (closure aponta para chatService criado abaixo).
let chatServiceRef: ChatService | null = null
const incomingHandler = async (input: Parameters<NonNullable<ChatService['receiveMessage']>>[0]) => {
  if (!chatServiceRef) return
  return chatServiceRef.receiveMessage(input)
}
// Callback pra updates de status (delivered=2 ticks, read=azul) vindos do
// Baileys via messages.update. Sem isso, msg outbound fica pra sempre em
// 1 tick no BRM.
const statusUpdateHandler = async (input: { providerMessageId: string; status: 'delivered' | 'read' | 'failed' }) => {
  await messageRepository.updateStatusByProviderMessageId(input.providerMessageId, input.status).catch((err) => {
    console.error('[Status] Erro atualizando status da msg:', err)
  })
}

// Provider agora e SEMPRE MultiWhatsAppProvider (que delega por sessao),
// exceto se WHATSAPP_PROVIDER=stub for setado (usado em testes unitarios).
// Ignoramos deliberadamente valores 'baileys' ou 'cloud_api' que possam
// estar setados no ambiente porque o roteamento correto e feito por sessao
// pelo Multi. Se algum ambiente antigo tinha WHATSAPP_PROVIDER=baileys
// setado, ele ficaria travado no Baileys mesmo com sessao Cloud API.
const providerKind = process.env.WHATSAPP_PROVIDER === 'stub' ? 'stub' : 'multi'
// Instancias explicitas pra pode passar o Baileys direto no createWhatsAppRoutes
// (as rotas /start, /state, DELETE /session usam Baileys sem passar pelo Multi
// pra garantir fluxo QR mesmo quando a sessao ja esta como provider='cloud_api').
const baileysProviderSingleton = new BaileysWhatsAppProvider({
  incoming: incomingHandler,
  statusUpdate: statusUpdateHandler,
  sessionRepository: whatsappSessionRepository,
})
const whatsappProvider =
  providerKind === 'stub'
    ? new StubWhatsAppProvider()
    : new MultiWhatsAppProvider(
        new CloudApiWhatsAppProvider({
          incoming: incomingHandler,
          sessionRepository: whatsappSessionRepository,
        }),
        baileysProviderSingleton,
        whatsappSessionRepository,
      )

const whatsappService = new WhatsAppService(whatsappSessionRepository)
// ChatEventBus — barramento de push em tempo real pros subscribers SSE do
// endpoint GET /api/chat/events. ChatService emite nos pontos relevantes
// (receiveMessage, sendMessage, markAsRead); frontend conectado via
// EventSource invalida a lista/mensagens sem precisar esperar o polling 3s.
const chatEventBus = new ChatEventBus()
const chatService = new ChatService(
  conversationRepository,
  messageRepository,
  whatsappSessionRepository,
  whatsappProvider,
  appointmentRepository,
  chatEventBus,
  dealRepository,
)
chatServiceRef = chatService

const leadService = new LeadService(
  leadRepository,
  leadSourceRepository,
  clientRepository,
  dealRepository
)

// Setup routes
// Login e verify passam pelo authLimiter — brute-force fica inviável.
// Password setup/reset via email + Resend
const passwordTokenRepository = new PasswordSetupTokenRepository()
const emailService = new EmailService()
const passwordService = new PasswordService(userRepository, passwordTokenRepository, emailService, authService)

app.use('/api/auth', authLimiter, createAuthRoutes(authService, passwordService))
app.use('/api/dashboard', createDashboardRoutes(dashboardService, appointmentService))
app.use('/api/deals', createDealRoutes(dealService))
app.use('/api/deals', createDealLabelAssignmentRoutes(dealLabelRepository))
app.use('/api/deal-labels', createDealLabelRoutes(dealLabelRepository))
app.use('/api/clients', createClientRoutes(clientService))
app.use('/api/products', createProductRoutes(productService, productRepository))
app.use('/api/appointments', createAppointmentRoutes(appointmentService))
app.use('/api/sales-agenda', createSalesAgendaRoutes(salesAgendaService))
app.use('/api/follow-ups', createFollowUpRoutes(followUpService))
app.use('/api/proposals', createProposalRoutes(proposalService))
app.use('/api/whatsapp', createWhatsAppRoutes(whatsappService, whatsappProvider, whatsappSessionRepository, baileysProviderSingleton))
app.use('/api/chat', createChatRoutes(chatService, chatEventBus))
app.use('/api/leads', createLeadRoutes(leadService, leadSourceRepository))
// Facebook/Instagram Lead Ads via App BRM central.
//
// O rate limit vale SÓ pro webhook público (/api/meta/webhook). Antes ele
// cobria o namespace inteiro, então as chamadas autenticadas da tela
// (status, auth-url, pages, connect) gastavam a mesma cota de 120/min que a
// entrega de leads do Facebook — alguns clientes conectando ao mesmo tempo
// podiam fazer o Facebook levar 429 e o lead se perder. Rota autenticada não
// leva throttle, igual ao resto do CRM.
app.use('/api/meta/webhook', webhookLimiter)
app.use(
  '/api/meta',
  createMetaRoutes(new MetaOAuthService(leadSourceRepository), leadService, leadSourceRepository)
)
app.use('/api/calendar', createCalendarRoutes(calendarEventService))
app.use('/api/google-calendar', createGoogleCalendarRoutes(googleCalendarService))
app.use('/api/user-mgmt', createUserManagementRoutes(userManagementService, permissionService))
app.use('/api/pipelines', createPipelineRoutes(pipelineService))
app.use('/api/bi', createBiRoutes(biService))
{
  // Esteira de leads — CRUD das esteiras (a integração com escalação em
  // tempo real vem em iteração posterior).
  const leadPipelineRepository = new LeadPipelineRepository()
  const leadPipelineService = new LeadPipelineService(leadPipelineRepository)
  app.use('/api/lead-pipelines', createLeadPipelineRoutes(leadPipelineService))
}
{
  // Multi-tenancy: accounts. GET /me (qualquer user) + super-admin (BRM Demo).
  const accountRepository = new AccountRepository()
  const accountService = new AccountService(accountRepository, userRepository, passwordTokenRepository, emailService)
  app.use('/api/accounts', createAccountRoutes(accountService))

  // API pública pro site institucional puxar imóveis (autentica por
  // X-BRM-API-Key gerada em Configurações). Compartilha o accountRepository
  // pra descobrir account pela key sem depender do JWT do BRM.
  app.use('/api/public', createPublicApiRoutes(accountRepository, productRepository))
}
{
  // Cupons de desconto — super-admin gerencia, LP valida antes do checkout.
  const couponRepository = new CouponRepository()
  const couponService = new CouponService(couponRepository)
  app.use('/api/coupons', createCouponRoutes(couponService))
}
{
  // Catalogo de modulos vendaveis. Admin edita, LP consome via endpoint
  // publico separado (sem auth) pra renderizar o "monte seu plano".
  const moduleRepository = new ModuleRepository()
  // Bootstrap do agente IA quando o modulo ai_pre_atendimento e ativado.
  const aiAgentConfigRepo = new AiAgentConfigRepository()
  const userRepoForAiAgent = new UserRepository()
  const aiAgentConfigService = new AiAgentConfigService(aiAgentConfigRepo, userRepoForAiAgent)
  const moduleService = new ModuleService(moduleRepository, aiAgentConfigService)
  app.use('/api/modules', createModuleRoutes(moduleService))
  app.use('/api/public/modules', createPublicModuleRoutes(moduleService))
  app.use('/api/ai-agent-config', createAiAgentConfigRoutes(aiAgentConfigService))

  // Checkout — publico. Fase 2: POST /intent manda email interno.
  // Fase 3 (futura): sobe pra criar preference Mercado Pago.
  const couponRepoForCheckout = new CouponRepository()
  const couponServiceForCheckout = new CouponService(couponRepoForCheckout)
  const emailServiceForCheckout = new EmailService()
  app.use(
    '/api/checkout',
    createCheckoutRoutes(moduleService, couponServiceForCheckout, emailServiceForCheckout)
  )
}
// Webhook público do WhatsApp Cloud API (Meta chama esse endpoint).
// Sem autenticação — segurança via validação X-Hub-Signature-256 com
// app_secret cadastrado por usuário. Rate limit protege contra flood.
app.use('/api/whatsapp', webhookLimiter, createWhatsAppWebhookRoutes(whatsappSessionRepository, () => chatServiceRef))

// Serve React app for all non-API routes (client-side routing)
app.get('*', (req, res) => {
  // Don't serve index.html for API routes
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Endpoint não encontrado' })
  }

  res.sendFile(path.join(__dirname, '../../dist/index.html'))
})

// Error handling middleware
app.use((error: Error, req: express.Request, res: express.Response, next: express.NextFunction) => {
  console.error('Unhandled error:', error)
  res.status(500).json({ error: 'Erro interno do servidor' })
})

// Zera sessoes 'connected' orfas do processo anterior. Ao reiniciar o backend
// o Map<userId, BaileysSession> em memoria comeca vazio — se deixassemos o
// banco com status='connected', o badge do frontend mentiria e todo send
// retornaria whatsapp_not_connected (o ensureConnected nao acha o socket
// e o auth em disco pode nao estar valido). O corretor tem que reescanear
// o QR pra o socket voltar; o badge cinza sinaliza isso claramente.
whatsappSessionRepository
  .resetStaleConnectedSessions()
  .then(async (count) => {
    if (count > 0) console.log(`⚡ ${count} sessao(oes) WhatsApp orfa(s) marcada(s) como disconnected`)
    // Auto-resume: tenta re-subir os sockets Baileys das sessoes que
    // estavam ativas antes do restart, reusando o auth em disco. Sem isso,
    // apos cada deploy o corretor precisava clicar "Conectar" manualmente.
    // Concorrencia 3 + delay 2s entre batches pra nao saturar o WhatsApp
    // (que pode detectar flood de connects do mesmo IP como abuse).
    try {
      // Quem manda e o disco, nao o banco. Antes isso pedia sessoes
      // 'disconnected' atualizadas nos ultimos 60s e nunca mais pescava uma
      // sessao que tivesse caido fora dessa janela — producao ficou 88 dias
      // parada assim, sem UMA linha de log, porque o `return` de lista vazia
      // acontecia antes do console.log. Agora sempre loga o que achou.
      const candidatos = await whatsappSessionRepository.findBaileysUserIds()
      const userIds: number[] = []
      const semCredencial: number[] = []
      for (const userId of candidatos) {
        if (await baileysProviderSingleton.hasStoredAuth(userId)) userIds.push(userId)
        else semCredencial.push(userId)
      }
      console.log(
        `🔁 Auto-resume: ${candidatos.length} sessao(oes) Baileys no banco, ` +
          `${userIds.length} com credencial em disco, ${semCredencial.length} sem ` +
          `(authDir=${baileysProviderSingleton.getAuthDir()})`,
      )
      if (semCredencial.length > 0) {
        console.warn(
          `🔁 Auto-resume: user(s) ${semCredencial.join(', ')} precisam ler QR de novo ` +
            `— nao ha pareamento gravado em disco pra eles`,
        )
      }
      if (userIds.length === 0) return
      const BATCH = 3
      const DELAY_MS = 2000
      for (let i = 0; i < userIds.length; i += BATCH) {
        const batch = userIds.slice(i, i + BATCH)
        await Promise.allSettled(
          batch.map((userId) =>
            baileysProviderSingleton
              .startSession(userId)
              .then((state) => console.log(`🔁 Auto-resume user=${userId} status=${state.status}`))
              .catch((err) => console.error(`🔁 Auto-resume user=${userId} falhou:`, err instanceof Error ? err.message : err)),
          ),
        )
        if (i + BATCH < userIds.length) await new Promise((r) => setTimeout(r, DELAY_MS))
      }
    } catch (err) {
      console.error('Erro no auto-resume de sessoes Baileys:', err)
    }
  })
  .catch((err) => console.error('Erro resetando sessoes WhatsApp orfas:', err))

// Cron de resumo automatico de conversas — roda a cada 5 minutos.
// Varre conversas com pausa de 15min desde a ultima mensagem, gera resumo
// via Claude Haiku (transcreve audios inbound via Whisper se disponivel) e
// GRAVA O RESUMO NO ATENDIMENTO que o ChatService ja criou pra aquela conversa
// naquele dia. Nao insere atendimento proprio: conversa sem atendimento no dia
// (contato sem negocio em funil) nao e resumida. Evita duplicatas via
// conversations.last_summary_at.
// Pulado em dev se DISABLE_SUMMARY_CRON=1, pra nao consumir API key enquanto
// trabalha-se em features sem relacao com chat.
if (process.env.DISABLE_SUMMARY_CRON !== '1') {
  const summaryService = new ConversationSummaryService(pool)
  const summaryCronExpr = process.env.SUMMARY_CRON ?? '*/5 * * * *'
  cron.schedule(summaryCronExpr, () => {
    summaryService.runCycle().catch((err) => {
      console.error('[summary] erro no ciclo:', err instanceof Error ? err.message : err)
    })
  })
  console.log(`🧠 Cron de resumo de conversas ativo (${summaryCronExpr})`)
}

app.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`)
  console.log(`📊 API available at http://localhost:${PORT}/api`)
  console.log(`🔐 Auth endpoints:`)
  console.log(`   POST /api/auth/login`)
  console.log(`   POST /api/auth/register`)
  console.log(`   GET /api/auth/verify`)
  console.log(`   POST /api/auth/logout`)
})