import jwt from 'jsonwebtoken'
import { LeadSourceRepository } from '../repositories/index.js'
import { LeadSource } from '../types/index.js'
import { MetaTokenService } from './meta-token-service.js'

/**
 * MetaOAuthService — conexão de 1 clique do Facebook/Instagram Lead Ads.
 *
 * O App BRM é CENTRAL: está cadastrado uma vez no Facebook Developers e
 * atende todos os clientes. O cliente nunca cria app, nunca vê App ID,
 * App Secret, token ou URL de webhook. Ele só clica "Conectar com Facebook",
 * autoriza e escolhe a Página.
 *
 * Fluxo completo:
 *
 *   1. Frontend chama GET /api/meta/auth-url (autenticado)
 *      → devolve a URL do diálogo de autorização do Facebook, com `state`
 *        = JWT assinado carregando accountId + userId (mesmo padrão do
 *        GoogleCalendarService, pra sobreviver ao redirect público)
 *
 *   2. Cliente autoriza no Facebook → Facebook redireciona pro
 *      GET /api/meta/callback?code=...&state=... (PÚBLICO)
 *
 *   3. Callback troca o `code` por um User Token curto, converte em
 *      long-lived (60 dias) e lista as Páginas do cliente.
 *      → 1 Página  = conecta na hora (1 clique de verdade)
 *      → N Páginas = guarda o token e manda o cliente escolher na UI
 *
 *   4. connectPage() pega o Page Access Token PERMANENTE daquela Página
 *      (gerado a partir do user token long-lived — ver MetaTokenService)
 *      e inscreve a Página no campo `leadgen`, que é o que faz o Facebook
 *      começar a avisar o BRM a cada lead novo.
 *
 * Por que o token não expira: Page Token derivado de User Token long-lived
 * não tem validade. Por isso guardamos o PAGE token e descartamos o user
 * token depois de conectar.
 */

const META_GRAPH_VERSION = 'v18.0'
const GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_VERSION}`
const OAUTH_DIALOG_URL = `https://www.facebook.com/${META_GRAPH_VERSION}/dialog/oauth`

/**
 * Permissões pedidas ao cliente:
 *   pages_show_list        — listar as Páginas que ele administra
 *   pages_read_engagement  — ler dados básicos da Página
 *   pages_manage_metadata  — inscrever a Página no webhook `leadgen`
 *   leads_retrieval        — ler os dados dos leads dos formulários
 *
 * leads_retrieval e pages_show_list exigem Acesso Avançado (App Review) pra
 * funcionar com Páginas de terceiros. Enquanto não houver aprovação, só
 * funciona com quem tem cargo (admin/dev/testador) no App BRM.
 *
 * ATENÇÃO: com config_id (Login para Empresas) o Facebook IGNORA este scope —
 * as permissões vêm da configuração salva no painel do app. A lista continua
 * aqui porque é o fallback quando não há config_id, e porque documenta o que
 * a configuração precisa conter. Mexeu aqui, mexa lá também.
 */
const SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_metadata',
  'leads_retrieval',
].join(',')

/**
 * Identificação da configuração do Login do Facebook para Empresas.
 *
 * Por que isso existe (diagnosticado em 28/12/2026): o App BRM é do tipo
 * EMPRESA. App desse tipo usa Login para Empresas, onde o parâmetro que vale
 * é config_id — scope é ignorado. Sem config_id o diálogo abre, a pessoa
 * autoriza, o Facebook responde "deu certo" e NENHUM ativo é concedido:
 * /me/accounts vazio, /me/businesses vazio, e a tela de escolher a Página
 * nunca aparece. Foi exatamente o sintoma de três tentativas seguidas.
 *
 * Fica com valor embutido de propósito: config_id NÃO é segredo (viaja na
 * barra de endereços do cliente) e deixá-lo só no .env obrigaria a mexer no
 * servidor a cada ambiente. META_LOGIN_CONFIG_ID continua podendo
 * sobrescrever, pra quem rodar o BRM com um app Meta próprio.
 *
 * Configuração "BRM Lead Ads": token de acesso do USUÁRIO (não system user),
 * com as cinco permissões — as quatro do SCOPES mais business_management.
 */
const DEFAULT_LOGIN_CONFIG_ID = '2091757984868990'

export interface MetaPageOption {
  id: string
  name: string
}

export interface MetaConnectionStatus {
  connected: boolean
  /** true quando o cliente autorizou mas ainda não escolheu a Página */
  awaiting_page_choice: boolean
  page_id?: string | null
  page_name?: string | null
  status?: 'active' | 'paused'
  last_lead_at?: string | null
  /** false quando falta META_APP_ID/META_APP_SECRET no .env do servidor */
  configured_on_server: boolean
}

export class MetaOAuthService {
  private tokenService = new MetaTokenService()

  constructor(private readonly repo: LeadSourceRepository) {}

  // -------------------------------------------------------------------------
  // Credenciais do App BRM (do .env — nunca do cliente)
  // -------------------------------------------------------------------------

  private getAppId(): string {
    const v = process.env.META_APP_ID
    if (!v) throw new Error('META_APP_ID não configurado no .env do backend')
    return v
  }

  private getAppSecret(): string {
    const v = process.env.META_APP_SECRET
    if (!v) throw new Error('META_APP_SECRET não configurado no .env do backend')
    return v
  }

  /**
   * URL que o Facebook chama de volta. Precisa bater EXATAMENTE com a que
   * está cadastrada em "URIs de redirecionamento do OAuth válidos" no painel
   * do app. Default derivado de CLIENT_URL pra não exigir mais uma variável.
   */
  private getRedirectUri(): string {
    const explicit = process.env.META_REDIRECT_URI
    if (explicit) return explicit
    const base = process.env.CLIENT_URL
    if (!base) {
      throw new Error(
        'META_REDIRECT_URI (ou CLIENT_URL) não configurado no .env do backend'
      )
    }
    return `${base.replace(/\/$/, '')}/api/meta/callback`
  }

  /** Diz se o servidor tem o App BRM provisionado — a UI usa pra avisar o admin. */
  isConfigured(): boolean {
    return !!process.env.META_APP_ID && !!process.env.META_APP_SECRET
  }

  // -------------------------------------------------------------------------
  // Passo 1 — URL de autorização
  // -------------------------------------------------------------------------

  /**
   * `state` é um JWT assinado com JWT_SECRET contendo accountId + userId e
   * expiração de 10min. Protege contra CSRF (forjar um state exigiria o
   * JWT_SECRET) e carrega o tenant até o callback, que é público.
   */
  buildAuthUrl(accountId: number, userId: number): string {
    const secret = process.env.JWT_SECRET
    if (!secret) throw new Error('JWT_SECRET não configurado')
    const state = jwt.sign(
      { userId, accountId, purpose: 'meta_oauth' },
      secret,
      { expiresIn: '10m' }
    )
    const params = new URLSearchParams({
      client_id: this.getAppId(),
      redirect_uri: this.getRedirectUri(),
      response_type: 'code',
      state,
    })

    const configId = process.env.META_LOGIN_CONFIG_ID || DEFAULT_LOGIN_CONFIG_ID
    if (configId) {
      // Trio exigido pelo Login para Empresas. override_default_response_type
      // é o que garante que o Facebook devolva `code` na query string em vez
      // do tipo padrão da configuração — sem ele o callback não recebe nada
      // pra trocar por token. scope NÃO vai junto: a doc da Meta recomenda
      // não enviar, e as permissões já estão na configuração.
      params.set('config_id', configId)
      params.set('override_default_response_type', 'true')
    } else {
      // Fallback pro Login clássico (app que não seja do tipo Empresa).
      params.set('scope', SCOPES)
    }

    return `${OAUTH_DIALOG_URL}?${params.toString()}`
  }

  /** Valida assinatura + expiração do state. Null se inválido. */
  parseState(state: string): { userId: number; accountId: number } | null {
    const secret = process.env.JWT_SECRET
    if (!secret) return null
    try {
      const decoded = jwt.verify(state, secret) as {
        userId?: number
        accountId?: number
        purpose?: string
      }
      if (decoded.purpose !== 'meta_oauth') return null
      if (typeof decoded.userId !== 'number') return null
      if (typeof decoded.accountId !== 'number') return null
      return { userId: decoded.userId, accountId: decoded.accountId }
    } catch {
      return null
    }
  }

  // -------------------------------------------------------------------------
  // Passo 2 — callback
  // -------------------------------------------------------------------------

  /**
   * Troca o `code` por User Token, converte em long-lived e lista as Páginas.
   *
   * Retorna:
   *   { connected: true, page_name }        → só tinha 1 Página, já conectou
   *   { connected: false, pages: [...] }    → cliente precisa escolher
   *
   * O user token long-lived fica guardado na config como `_pending_user_token`
   * só até a escolha da Página; connectPage() o descarta em seguida.
   */
  async handleCallback(
    code: string,
    accountId: number
  ): Promise<{ connected: boolean; page_name?: string; pages?: MetaPageOption[] }> {
    const shortToken = await this.exchangeCodeForUserToken(code)
    const longToken = await this.tokenService.exchangeForLongLivedUserToken(
      shortToken,
      this.getAppId(),
      this.getAppSecret()
    )

    const pages = await this.tokenService.listPagesWithTokens(longToken, this.getAppId(), this.getAppSecret())
    if (pages.length === 0) {
      throw new Error(await this.explainNoPages(longToken))
    }

    // Guarda o user token pra poder gerar o Page Token na escolha.
    // Importante: se a conta JÁ estava conectada (fluxo "trocar página"), o
    // status atual é preservado — pausar aqui derrubaria o recebimento de uma
    // conexão que está funcionando, só porque o cliente abriu o seletor.
    const source = await this.ensureSource(accountId)
    const alreadyConnected = !!source.config?.page_access_token
    await this.repo.update(accountId, source.id, {
      config: { ...(source.config ?? {}), _pending_user_token: longToken },
      ...(alreadyConnected ? {} : { status: 'paused' as const }),
    })

    // Caso comum numa imobiliária: uma Página só → conecta sem perguntar nada
    if (pages.length === 1) {
      const connected = await this.connectPage(accountId, pages[0].id)
      return { connected: true, page_name: connected.page_name }
    }

    return {
      connected: false,
      pages: pages.map((p) => ({ id: p.id, name: p.name })),
    }
  }

  /**
   * /me/accounts voltou vazio. Descobre POR QUÊ antes de falar com o cliente.
   *
   * São três causas bem diferentes, e a mensagem genérica ("confirme que você
   * é administrador") mandava o cliente pro lugar errado em dois dos três
   * casos:
   *
   *   1. pages_show_list NÃO concedida — acontece quando a pessoa não tem
   *      cargo no App BRM e o app ainda está sem Acesso Avançado. O Facebook
   *      deixa entrar, mas devolve a permissão recusada em silêncio.
   *   2. Permissão concedida, porém nenhuma Página marcada na tela de seleção
   *      do Login para Empresas. Na re-autorização o Facebook NÃO remarca
   *      sozinho — é o tropeço mais comum de quem já conectou antes.
   *   3. A conta realmente não administra Página nenhuma (entrou com o perfil
   *      pessoal errado).
   *   4. (desde 28/12/2026) A Página existe dentro de um Gerenciador de
   *      Negócios, mas o Facebook devolveu a Página SEM token porque a pessoa
   *      administra o NEGÓCIO e não foi atribuída na PÁGINA. Nesse caso
   *      reconectar não resolve nada — é preciso receber cargo na Página.
   *
   * O log guarda quem autorizou e o que foi concedido — sem token nenhum.
   */
  private async explainNoPages(userToken: string): Promise<string> {
    const diag = await this.tokenService.describeAuthorization(userToken, this.getAppId(), this.getAppSecret())

    console.warn('[Meta] nenhuma Página utilizável na conexão:', {
      fb_user_id: diag.user_id ?? '(desconhecido)',
      fb_user_name: diag.user_name ?? '(desconhecido)',
      granted: diag.granted,
      declined: diag.declined,
      paginas_diretas: diag.directPagesCount ?? '(nao medido)',
      negocios: diag.businesses?.map((b) => b.name ?? b.id) ?? [],
      paginas_bm_com_token: diag.businessPagesWithToken ?? [],
      paginas_bm_sem_token: diag.businessPagesWithoutToken ?? [],
      // Lista vazia aqui == as listas acima sao a verdade. Preenchida == as
      // listas acima nao provam nada, o Graph e que recusou.
      erros_graph: diag.graphErrors ?? [],
      // A evidência decisiva: se vier alvo aqui, a Página FOI autorizada e o
      // problema é de entrega, não de permissão nem de cargo.
      granular_scopes: JSON.stringify(diag.granularScopes ?? []),
    })

    const quem = diag.user_name ? ` (${diag.user_name})` : ''

    // Caso 5 — o token carrega alvo autorizado, mas nenhuma das três fontes
    // conseguiu resolver aquele id numa Página com token. Aqui o cliente não
    // tem o que fazer: é configuração do App BRM (Login for Business sem os
    // ativos certos na configuração, ou permissão sem Acesso Avançado).
    const alvos = new Set<string>()
    for (const gs of diag.granularScopes ?? []) {
      for (const id of gs.target_ids ?? []) alvos.add(id)
    }
    if (alvos.size > 0) {
      return (
        `A conta usada${quem} autorizou ${alvos.size} ativo(s) no Facebook, mas o Facebook não ` +
        'entregou o acesso de nenhuma Página para o BRM. Isso é configuração do app do BRM, ' +
        'não da sua conta — repetir a conexão não resolve. Fale com o suporte do BRM.'
      )
    }

    if (!diag.granted.includes('pages_show_list')) {
      return (
        `O Facebook não liberou a permissão de listar suas Páginas para a conta usada${quem}. ` +
        'Isso acontece quando a conta ainda não tem acesso liberado ao app do BRM. ' +
        'Fale com o suporte do BRM antes de tentar de novo.'
      )
    }

    // Caso 4: a Página ESTÁ no Gerenciador de Negócios, só veio sem token.
    // Mandar reconectar aqui seria mandar repetir o que já falhou.
    const semToken = diag.businessPagesWithoutToken ?? []
    if (semToken.length > 0) {
      const lista = semToken.slice(0, 3).join(', ')
      return (
        `Encontramos a Página ${lista} no seu Gerenciador de Negócios, mas o Facebook ` +
        `não liberou o acesso dela para a conta usada${quem}. ` +
        'Isso acontece quando você administra o NEGÓCIO mas não está atribuído à PÁGINA. ' +
        'Entre em business.facebook.com → Configurações → Páginas → selecione a Página → ' +
        'Pessoas → adicione seu usuário com Controle total, e conecte de novo.'
      )
    }

    // Tem negócio no BM, mas nenhuma Página dentro dele.
    if ((diag.businesses?.length ?? 0) > 0) {
      return (
        `A conta usada${quem} administra um Gerenciador de Negócios, mas não há nenhuma Página ` +
        'dentro dele. Adicione a Página da imobiliária ao Gerenciador de Negócios ' +
        '(business.facebook.com → Configurações → Páginas → Adicionar) e conecte de novo.'
      )
    }

    return (
      `A conta do Facebook usada${quem} não trouxe nenhuma Página. ` +
      'Clique em "Conectar com Facebook" de novo e, na tela do Facebook, ' +
      'MARQUE a Página da imobiliária na lista — se ela estiver desmarcada, ' +
      'o Facebook não a envia. Se a Página não aparecer na lista, entre com a ' +
      'conta que administra a Página.'
    )
  }

  /** GET /oauth/access_token — troca authorization code por User Token curto. */
  private async exchangeCodeForUserToken(code: string): Promise<string> {
    const params = new URLSearchParams({
      client_id: this.getAppId(),
      client_secret: this.getAppSecret(),
      redirect_uri: this.getRedirectUri(),
      code,
    })
    const res = await fetch(`${GRAPH_BASE}/oauth/access_token?${params.toString()}`)
    if (!res.ok) {
      const text = await res.text()
      throw new Error(`Troca de code pelo token falhou no Facebook: ${res.status} ${text}`)
    }
    const body = (await res.json()) as { access_token?: string }
    if (!body.access_token) {
      throw new Error('Facebook não devolveu access_token na troca do code')
    }
    return body.access_token
  }

  // -------------------------------------------------------------------------
  // Passo 3 — escolha da Página
  // -------------------------------------------------------------------------

  /** Páginas disponíveis pra escolha (usa o `_pending_user_token`). */
  async listPendingPages(accountId: number): Promise<MetaPageOption[]> {
    const source = await this.repo.findMetaByAccount(accountId)
    const pending = source?.config?._pending_user_token as string | undefined
    if (!pending) {
      throw new Error('Autorização expirada. Clique em "Conectar com Facebook" novamente.')
    }
    const pages = await this.tokenService.listPagesWithTokens(pending, this.getAppId(), this.getAppSecret())
    return pages.map((p) => ({ id: p.id, name: p.name }))
  }

  /**
   * Finaliza a conexão da Página escolhida:
   *   1. pega o Page Access Token PERMANENTE daquela Página
   *   2. inscreve a Página no campo `leadgen` (sem isso o Facebook não avisa
   *      o BRM quando chega lead)
   *   3. grava page_id/page_name/token e descarta o user token
   */
  async connectPage(
    accountId: number,
    pageId: string
  ): Promise<{ page_id: string; page_name: string }> {
    const source = await this.repo.findMetaByAccount(accountId)
    if (!source) throw new Error('Conexão não iniciada. Clique em "Conectar com Facebook".')

    const pendingToken = source.config?._pending_user_token as string | undefined
    if (!pendingToken) {
      throw new Error('Autorização expirada. Clique em "Conectar com Facebook" novamente.')
    }

    const pages = await this.tokenService.listPagesWithTokens(pendingToken, this.getAppId(), this.getAppSecret())
    const page = pages.find((p) => p.id === pageId)
    if (!page) {
      throw new Error('Essa Página não está mais disponível na sua autorização do Facebook.')
    }
    if (!page.access_token) {
      throw new Error(
        `A Página "${page.name}" não devolveu token de acesso. Confirme que você é administrador dela.`
      )
    }

    await this.subscribePageToLeadgen(pageId, page.access_token)

    // Grava via repositório (não via LeadService.updateSource) porque o token
    // já é permanente — passar pelo maybeUpgradeMetaToken faria uma segunda
    // viagem ao Graph API sem necessidade.
    const nextConfig: Record<string, any> = {
      ...(source.config ?? {}),
      page_id: pageId,
      page_name: page.name,
      page_access_token: page.access_token,
      connected_at: new Date().toISOString(),
      _token_meta: {
        upgraded: true,
        page_name: page.name,
        upgraded_at: new Date().toISOString(),
      },
    }
    // User token não é mais necessário — não guardamos segredo além do preciso
    delete nextConfig._pending_user_token

    await this.repo.update(accountId, source.id, {
      name: `Facebook / Instagram — ${page.name}`,
      config: nextConfig,
      status: 'active',
    })

    return { page_id: pageId, page_name: page.name }
  }

  /**
   * POST /{page-id}/subscribed_apps?subscribed_fields=leadgen
   *
   * É este passo que liga a torneira: inscreve o App BRM nos eventos de lead
   * daquela Página. Sem ele, o webhook central nunca recebe nada daquele
   * cliente, mesmo com o token certo guardado.
   */
  private async subscribePageToLeadgen(pageId: string, pageToken: string): Promise<void> {
    const params = new URLSearchParams({
      subscribed_fields: 'leadgen',
      access_token: pageToken,
    })
    const res = await fetch(`${GRAPH_BASE}/${pageId}/subscribed_apps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    })
    if (!res.ok) {
      const text = await res.text()
      throw new Error(
        `Não consegui inscrever a Página nos avisos de lead do Facebook: ${res.status} ${text}`
      )
    }
  }

  // -------------------------------------------------------------------------
  // Status e desconexão
  // -------------------------------------------------------------------------

  async getStatus(accountId: number): Promise<MetaConnectionStatus> {
    const source = await this.repo.findMetaByAccount(accountId)
    const configured = this.isConfigured()
    if (!source) {
      return { connected: false, awaiting_page_choice: false, configured_on_server: configured }
    }
    const hasToken = !!source.config?.page_access_token
    return {
      connected: hasToken,
      // Um token pendente significa "autorizou e falta escolher a Página",
      // mesmo que já exista uma conexão ativa (fluxo "trocar página").
      awaiting_page_choice: !!source.config?._pending_user_token,
      page_id: (source.config?.page_id as string) ?? null,
      page_name: (source.config?.page_name as string) ?? null,
      status: source.status,
      // last_lead_at vem como Date do pg; normaliza pra ISO porque a resposta
      // é JSON e a UI formata a partir da string.
      last_lead_at: source.last_lead_at ? new Date(source.last_lead_at).toISOString() : null,
      configured_on_server: configured,
    }
  }

  /**
   * Desiste da escolha de Página: descarta o user token pendente e mantém
   * intacta a conexão que já estava valendo. Usado pelo "Cancelar" do seletor
   * — sem isso o seletor voltaria a cada recarga da página.
   */
  async cancelPageChoice(accountId: number): Promise<void> {
    const source = await this.repo.findMetaByAccount(accountId)
    if (!source) return

    const nextConfig = { ...(source.config ?? {}) }
    if (!nextConfig._pending_user_token) return
    delete nextConfig._pending_user_token

    // Nunca autorizou de fato (sem token de Página) → não deixa fonte órfã
    if (!nextConfig.page_access_token) {
      await this.repo.delete(accountId, source.id)
      return
    }
    await this.repo.update(accountId, source.id, { config: nextConfig })
  }

  /** Pausa/reativa sem perder a conexão (o token continua guardado). */
  async setStatus(accountId: number, status: 'active' | 'paused'): Promise<void> {
    const source = await this.repo.findMetaByAccount(accountId)
    if (!source) throw new Error('Integração não encontrada')
    await this.repo.update(accountId, source.id, { status })
  }

  /**
   * Remove a conexão da conta.
   *
   * CUIDADO com o unsubscribe: a inscrição da Página (`subscribed_apps`) é
   * por APP, não por ambiente. Como QA e Prod compartilham o App BRM,
   * desinscrever aqui cortaria o recebimento de leads no OUTRO ambiente
   * também — falha silenciosa e difícil de achar.
   *
   * Por isso o default é NÃO desinscrever: o custo de deixar a inscrição é
   * baixo (o webhook chega, não acha a conta e descarta), enquanto o custo de
   * desinscrever errado é um cliente de produção parando de receber lead.
   *
   * Quem roda um app dedicado por ambiente pode ligar o unsubscribe com
   * META_UNSUBSCRIBE_ON_DISCONNECT=true.
   */
  async disconnect(accountId: number): Promise<void> {
    const source = await this.repo.findMetaByAccount(accountId)
    if (!source) return

    const shouldUnsubscribe = process.env.META_UNSUBSCRIBE_ON_DISCONNECT === 'true'
    const pageId = source.config?.page_id as string | undefined
    const pageToken = source.config?.page_access_token as string | undefined

    if (shouldUnsubscribe && pageId && pageToken) {
      try {
        await fetch(
          `${GRAPH_BASE}/${pageId}/subscribed_apps?access_token=${encodeURIComponent(pageToken)}`,
          { method: 'DELETE' }
        )
      } catch (err) {
        console.warn('[MetaOAuth] Falha ao desinscrever a Página (segue com remoção local):', err)
      }
    }

    await this.repo.delete(accountId, source.id)
  }

  // -------------------------------------------------------------------------
  // Internos
  // -------------------------------------------------------------------------

  /** Garante que existe uma lead_source 'meta' pra conta (uma por conta). */
  private async ensureSource(accountId: number): Promise<LeadSource> {
    const existing = await this.repo.findMetaByAccount(accountId)
    if (existing) return existing
    return this.repo.create(accountId, {
      name: 'Facebook / Instagram Lead Ads',
      type: 'meta',
      config: {},
      status: 'paused',
    })
  }
}
