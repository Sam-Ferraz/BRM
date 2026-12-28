/**
 * MetaTokenService — cuida da lógica de transformação de tokens do Meta pra
 * garantir que a integração de leads NUNCA expire.
 *
 * Contexto — como o Meta expira tokens (importantíssimo):
 *   • User Access Token curto (do Graph API Explorer): expira em ~1-2h
 *   • User Access Token long-lived: expira em 60 dias
 *   • Page Access Token gerado a partir de User CURTO: expira em ~1-2h
 *   • Page Access Token gerado a partir de User LONG-LIVED: NUNCA EXPIRA
 *
 * Solução: quando o admin cadastra uma integração Meta e cola qualquer token,
 * o backend:
 *   1. Descobre o tipo do token via /debug_token
 *   2. Se for USER TOKEN → converte pra long-lived → chama /me/accounts
 *      → filtra pela page_id configurada → devolve o Page Access Token PERMANENTE
 *   3. Se já for PAGE TOKEN PERMANENTE → devolve como está
 *   4. Se for PAGE TOKEN curto (sem user token de origem) → erro claro:
 *      "cole o User Access Token, não o Page — sem o User não consigo gerar
 *      um token permanente"
 *
 * Assim o admin cola o token que ele gerou no Graph API Explorer sem se
 * preocupar com detalhes; o BRM lida com upgrade e persiste o permanente.
 */

const META_GRAPH_VERSION = 'v18.0'
const GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_VERSION}`

export interface DebugTokenInfo {
  type: 'USER' | 'PAGE' | 'APP' | string
  app_id?: string
  is_valid: boolean
  expires_at: number    // unix seconds; 0 = nunca expira
  scopes?: string[]
  user_id?: string
  /**
   * Permissoes com ESCOPO POR ALVO. É a parte que o Login for Business usa:
   * `target_ids` traz os IDs das Paginas que a pessoa marcou no dialogo do
   * Facebook. Essa lista chega mesmo quando /me/accounts volta vazio, e por
   * isso e a fonte mais confiavel pra descobrir o que foi autorizado.
   */
  granular_scopes?: { scope: string; target_ids?: string[] }[]
}

export interface PageTokenEntry {
  id: string
  name: string
  access_token: string
  tasks?: string[]
}

/**
 * O que o Gerenciador de Negocios devolveu, cru. Separado de PageTokenEntry
 * porque aqui o access_token e OPCIONAL de proposito: a Pagina pode existir
 * no negocio e mesmo assim voltar sem token, e justamente essa diferenca que
 * o diagnostico precisa enxergar pra orientar o cliente.
 */
interface BusinessDiscovery {
  businesses: { id: string; name?: string }[]
  pages: { id: string; name?: string; access_token?: string; tasks?: string[] }[]
  /**
   * Falhas do Graph que foram toleradas pra nao derrubar o fluxo. SEM isso,
   * "nao tem negocio" e "a chamada quebrou" viram a MESMA lista vazia — e as
   * duas pedem acoes opostas do cliente. Em 28/12/2026 essa ambiguidade
   * custou um ciclo inteiro de deploy pra ser percebida.
   */
  errors: string[]
}

/**
 * Retrato do que o cliente REALMENTE autorizou. Serve só pra diagnóstico:
 * quando /me/accounts volta vazio, a causa pode ser "não administra Página",
 * "não marcou a Página na tela do Facebook" ou "a permissão nem foi
 * concedida" — e as três pedem orientações diferentes pro cliente.
 */
export interface AuthorizationSummary {
  user_id?: string
  user_name?: string
  /** Permissões com status 'granted' */
  granted: string[]
  /** Permissões pedidas e recusadas/pendentes */
  declined: string[]
  /**
   * O que apareceu no Gerenciador de Negocios do usuario. Preenchido so no
   * diagnostico, pra distinguir "nao tem Pagina em lugar nenhum" de "tem
   * Pagina no BM mas o Facebook nao entregou o token dela".
   */
  businesses?: { id: string; name?: string }[]
  /** Paginas vistas via BM, COM token utilizavel. */
  businessPagesWithToken?: string[]
  /** Paginas vistas via BM SEM token — existem, mas falta cargo na Pagina. */
  businessPagesWithoutToken?: string[]
  /** Quantas Paginas o /me/accounts devolveu cru (antes de qualquer filtro). */
  directPagesCount?: number
  /**
   * Toda falha de chamada ao Graph durante o diagnostico, com status e corpo.
   * Lista vazia aqui == as chamadas funcionaram e as listas acima sao a
   * verdade. Lista preenchida == nao da pra concluir nada das listas.
   */
  graphErrors?: string[]
  /**
   * granular_scopes cru do debug_token: escopo -> alvos autorizados. É a
   * evidencia que separa "a pessoa nao marcou Pagina nenhuma no dialogo" de
   * "marcou, e o Facebook simplesmente nao devolve em /me/accounts".
   */
  granularScopes?: { scope: string; target_ids?: string[] }[]
}

export class MetaTokenService {
  /**
   * Consulta o /debug_token pra descobrir tipo, validade e expiração.
   * Precisa passar um app_access_token (formato `${app_id}|${app_secret}`)
   * — que é uma credencial de app pura, sem precisar de user token.
   */
  async debugToken(inputToken: string, appId: string, appSecret: string): Promise<DebugTokenInfo> {
    const appAccessToken = `${appId}|${appSecret}`
    const url = `${GRAPH_BASE}/debug_token?input_token=${encodeURIComponent(inputToken)}&access_token=${encodeURIComponent(appAccessToken)}`
    const res = await fetch(url)
    if (!res.ok) {
      const err = await res.text()
      throw new Error(`Meta debug_token falhou: ${res.status} ${err}`)
    }
    const body = (await res.json()) as { data?: any }
    const d = body.data || {}
    return {
      type: d.type,
      app_id: d.app_id,
      is_valid: !!d.is_valid,
      expires_at: typeof d.expires_at === 'number' ? d.expires_at : 0,
      scopes: Array.isArray(d.scopes) ? d.scopes : undefined,
      user_id: d.user_id,
      granular_scopes: Array.isArray(d.granular_scopes) ? d.granular_scopes : undefined,
    }
  }

  /**
   * Troca User Token curto por User Token long-lived (60 dias).
   * Só faz sentido chamar quando o debug_token indicou que é USER.
   */
  async exchangeForLongLivedUserToken(shortUserToken: string, appId: string, appSecret: string): Promise<string> {
    const params = new URLSearchParams({
      grant_type: 'fb_exchange_token',
      client_id: appId,
      client_secret: appSecret,
      fb_exchange_token: shortUserToken,
    })
    const url = `${GRAPH_BASE}/oauth/access_token?${params.toString()}`
    const res = await fetch(url)
    if (!res.ok) {
      const err = await res.text()
      throw new Error(`Meta exchange long-lived falhou: ${res.status} ${err}`)
    }
    const body = (await res.json()) as { access_token: string; token_type?: string; expires_in?: number }
    if (!body.access_token) throw new Error('Meta não devolveu access_token no exchange')
    return body.access_token
  }

  /**
   * Paginas que o usuario pode usar, COM Page Access Token permanente.
   *
   * Duas fontes, porque uma so nao cobre a realidade do mercado:
   *
   *   1. /me/accounts — Paginas em que o usuario tem cargo ATRIBUIDO NA
   *      PROPRIA PAGINA. Era a unica fonte ate 28/12/2026.
   *   2. Gerenciador de Negocios — /me/businesses e, para cada negocio,
   *      owned_pages e client_pages.
   *
   * Por que a fonte 2 passou a existir: uma Pagina que mora dentro de um
   * Business Manager NAO aparece em /me/accounts quando a pessoa administra o
   * negocio mas nao foi atribuida na Pagina. O Facebook concede
   * business_management normalmente e devolve lista vazia assim mesmo — foi
   * exatamente o que aconteceu em 28/12 (log: /me/accounts voltou vazio com
   * as cinco permissoes concedidas). Em imobiliaria que trabalha com agencia,
   * a Pagina dentro de BM e o caso NORMAL, nao a excecao.
   *
   * Dedupe por page id: a mesma Pagina pode vir pelas duas fontes.
   */
  async listPagesWithTokens(
    userToken: string,
    appId?: string,
    appSecret?: string,
  ): Promise<PageTokenEntry[]> {
    const porId = new Map<string, PageTokenEntry>()

    // Fonte 1 — /me/accounts. Unica que pode derrubar o fluxo: se ela falhar
    // por token invalido, nao ha o que salvar mesmo.
    for (const entry of await this.listDirectPages(userToken)) {
      if (entry.access_token) porId.set(entry.id, entry)
    }

    // Fonte 2 — Gerenciador de Negocios. Complemento, nunca pre-requisito.
    try {
      const { pages } = await this.listBusinessPages(userToken)
      for (const p of pages) {
        if (!p.access_token || porId.has(p.id)) continue
        porId.set(p.id, {
          id: p.id,
          name: p.name ?? p.id,
          access_token: p.access_token,
          tasks: p.tasks,
        })
      }
    } catch (err) {
      console.warn(
        '[Meta] Descoberta de Paginas via Gerenciador de Negocios falhou:',
        err instanceof Error ? err.message : err,
      )
    }

    // Fonte 3 — granular_scopes do proprio token. Idem complemento.
    if (appId && appSecret) {
      try {
        for (const entry of await this.listGranularScopePages(userToken, appId, appSecret)) {
          if (!porId.has(entry.id)) porId.set(entry.id, entry)
        }
      } catch (err) {
        console.warn(
          '[Meta] Descoberta de Paginas via granular_scopes falhou:',
          err instanceof Error ? err.message : err,
        )
      }
    }

    return [...porId.values()]
  }

  /**
   * Paginas que a pessoa marcou no dialogo, lidas do PROPRIO TOKEN.
   *
   * Por que essa fonte existe: no Login for Business o Facebook entrega o
   * acesso "granular", preso a alvos especificos. A Pagina autorizada fica em
   * granular_scopes[].target_ids do debug_token — e pode NAO aparecer nem em
   * /me/accounts nem no Gerenciador de Negocios. Foi o que aconteceu em
   * 28/12/2026: seis permissoes concedidas, as duas listas vazias.
   *
   * Com o id em maos, GET /{page-id}?fields=access_token devolve o Page Access
   * Token permanente (permanente porque o user token ja e long-lived).
   *
   * debug_token exige App Access Token — por isso appId/appSecret aqui.
   */
  async listGranularScopePages(
    userToken: string,
    appId: string,
    appSecret: string,
  ): Promise<PageTokenEntry[]> {
    const info = await this.debugToken(userToken, appId, appSecret)

    // Dedupe: a mesma Pagina costuma aparecer em varios escopos
    // (pages_show_list, leads_retrieval, pages_manage_metadata...).
    const ids = new Set<string>()
    for (const gs of info.granular_scopes ?? []) {
      for (const id of gs.target_ids ?? []) ids.add(id)
    }
    if (ids.size === 0) return []

    const auth = { Authorization: `Bearer ${userToken}` }
    const erros: string[] = []
    const encontradas: PageTokenEntry[] = []

    for (const id of ids) {
      const pagina = await this.fetchJson<{ id?: string; name?: string; access_token?: string }>(
        `${GRAPH_BASE}/${id}?fields=id,name,access_token`,
        auth,
        `granular/${id}`,
        erros,
      )
      // target_ids pode trazer id que nao e Pagina (negocio, conta de anuncio).
      // Sem access_token nao serve pro webhook, entao e descartado aqui.
      if (!pagina?.id || !pagina.access_token) continue
      encontradas.push({
        id: pagina.id,
        name: pagina.name ?? pagina.id,
        access_token: pagina.access_token,
      })
    }

    // target_ids traz negocio e conta de anuncio junto com as Paginas. Pedir
    // access_token num no que nao e Pagina devolve sempre o mesmo erro #100
    // "nonexisting field (access_token)". Isso e o caminho NORMAL, nao falha:
    // logar enchia o journal de erro toda vez que alguem conectava. Fica so o
    // que for erro de verdade — token invalido, rede, permissao.
    const inesperados = erros.filter((e) => !/nonexisting field \(access_token\)/.test(e))
    if (inesperados.length > 0) {
      console.warn('[Meta] granular_scopes: alvos que nao resolveram:', inesperados)
    }
    return encontradas
  }

  /**
   * /me/accounts — Paginas com cargo direto. Cada uma vem com seu Page Access
   * Token PERMANENTE (nao expira, e a magica desse fluxo).
   */
  private async listDirectPages(userToken: string): Promise<PageTokenEntry[]> {
    const url = `${GRAPH_BASE}/me/accounts?fields=id,name,access_token,tasks`
    const res = await fetch(url, { headers: { Authorization: `Bearer ${userToken}` } })
    if (!res.ok) {
      const err = await res.text()
      throw new Error(`Meta me/accounts falhou: ${res.status} ${err}`)
    }
    const body = (await res.json()) as { data?: PageTokenEntry[] }
    return Array.isArray(body.data) ? body.data : []
  }

  /**
   * Paginas alcancaveis pelo Gerenciador de Negocios. Exige business_management,
   * que o BRM ja pede no OAuth desde sempre — so nunca tinha usado.
   *
   * owned_pages  = Paginas do proprio negocio.
   * client_pages = Paginas de cliente que o negocio administra (caso agencia).
   *
   * ATENCAO: o Facebook so devolve access_token da Pagina quando o usuario tem
   * acesso suficiente a ela. Pagina pode aparecer aqui SEM token; nesse caso
   * ela e inutilizavel pro webhook e o usuario precisa receber cargo na
   * Pagina. Quem explica isso ao usuario e o describeAuthorization.
   */
  private async listBusinessPages(userToken: string): Promise<BusinessDiscovery> {
    const auth = { Authorization: `Bearer ${userToken}` }
    const resultado: BusinessDiscovery = { businesses: [], pages: [], errors: [] }
    const vistas = new Set<string>()

    const negocios = await this.fetchJson<{ data?: { id: string; name?: string }[] }>(
      `${GRAPH_BASE}/me/businesses?fields=id,name`,
      auth,
      'me/businesses',
      resultado.errors,
    )
    for (const negocio of negocios?.data ?? []) {
      if (!negocio?.id) continue
      resultado.businesses.push({ id: negocio.id, name: negocio.name })
      for (const borda of ['owned_pages', 'client_pages']) {
        const pagina = await this.fetchJson<{ data?: BusinessDiscovery['pages'] }>(
          `${GRAPH_BASE}/${negocio.id}/${borda}?fields=id,name,access_token,tasks`,
          auth,
          `${negocio.id}/${borda}`,
          resultado.errors,
        )
        for (const p of pagina?.data ?? []) {
          // Mesma Pagina pode vir por owned_pages de um negocio e client_pages
          // de outro. Fica so a primeira ocorrencia.
          if (!p?.id || vistas.has(p.id)) continue
          vistas.add(p.id)
          resultado.pages.push(p)
        }
      }
    }

    return resultado
  }

  /**
   * GET que devolve null em vez de explodir — usado onde a falha e tolerada.
   *
   * Tolerada NAO quer dizer invisivel: todo erro vai pro array `erros` com
   * status e corpo, pra quem le o log saber que a lista vazia veio de uma
   * falha e nao de "nao existe". O token viaja no header, entao a URL e o
   * corpo do erro podem ir pro log sem vazar credencial.
   */
  private async fetchJson<T>(
    url: string,
    auth: Record<string, string>,
    rotulo: string,
    erros: string[],
  ): Promise<T | null> {
    try {
      const res = await fetch(url, { headers: auth })
      if (!res.ok) {
        const corpo = await res.text().catch(() => '')
        erros.push(`${rotulo}: HTTP ${res.status} ${corpo.slice(0, 300)}`)
        return null
      }
      return (await res.json()) as T
    } catch (err) {
      erros.push(`${rotulo}: ${err instanceof Error ? err.message : String(err)}`)
      return null
    }
  }

  /**
   * Quem autorizou e o que foi de fato concedido.
   *
   * É best-effort de propósito: só roda quando algo já deu errado, e uma
   * falha aqui não pode piorar o erro original. Por isso cada chamada tem
   * seu próprio try/catch e o retorno é sempre um objeto válido.
   *
   * NUNCA registra token — só id/nome do usuário e os NOMES das permissões.
   */
  async describeAuthorization(
    userToken: string,
    appId?: string,
    appSecret?: string,
  ): Promise<AuthorizationSummary> {
    const summary: AuthorizationSummary = { granted: [], declined: [] }
    const auth = { Authorization: `Bearer ${userToken}` }

    try {
      const res = await fetch(`${GRAPH_BASE}/me?fields=id,name`, { headers: auth })
      if (res.ok) {
        const me = (await res.json()) as { id?: string; name?: string }
        summary.user_id = me.id
        summary.user_name = me.name
      }
    } catch {
      // diagnóstico é opcional — segue sem ele
    }

    try {
      const res = await fetch(`${GRAPH_BASE}/me/permissions`, { headers: auth })
      if (res.ok) {
        const body = (await res.json()) as {
          data?: Array<{ permission?: string; status?: string }>
        }
        for (const p of body.data ?? []) {
          if (!p.permission) continue
          if (p.status === 'granted') summary.granted.push(p.permission)
          else summary.declined.push(p.permission)
        }
      }
    } catch {
      // idem
    }

    // Retrato do Gerenciador de Negocios. É o que transforma o erro generico
    // "nenhuma Pagina" em instrucao acionavel: sem negocio nenhum é um
    // problema; negocio com Pagina que voltou SEM token é outro, e a saida
    // pra ele é dar cargo na Pagina, não repetir a conexão.
    const graphErrors: string[] = []

    // Repete o /me/accounts só pra CONTAR. Parece redundante com a chamada que
    // já falhou lá atrás, mas não é: lá o erro virou exceção e se perdeu; aqui
    // ele fica registrado com status e corpo. Sem isso não dá pra separar
    // "a conta não administra Página" de "o Graph recusou a chamada".
    try {
      const diretas = await this.listDirectPages(userToken)
      summary.directPagesCount = diretas.length
    } catch (err) {
      graphErrors.push(`me/accounts: ${err instanceof Error ? err.message : String(err)}`)
    }

    try {
      const { businesses, pages, errors } = await this.listBusinessPages(userToken)
      summary.businesses = businesses
      summary.businessPagesWithToken = pages
        .filter((p) => p.access_token)
        .map((p) => p.name ?? p.id)
      summary.businessPagesWithoutToken = pages
        .filter((p) => !p.access_token)
        .map((p) => p.name ?? p.id)
      graphErrors.push(...errors)
    } catch (err) {
      graphErrors.push(`me/businesses: ${err instanceof Error ? err.message : String(err)}`)
    }

    // granular_scopes — a evidencia mais importante do diagnostico. Se aqui
    // vier target_id e as duas listas acima estiverem vazias, a Pagina EXISTE
    // e foi autorizada; o problema e so que o Facebook nao a entrega pelos
    // caminhos normais do Login for Business.
    if (appId && appSecret) {
      try {
        const info = await this.debugToken(userToken, appId, appSecret)
        summary.granularScopes = info.granular_scopes ?? []
      } catch (err) {
        graphErrors.push(`debug_token: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    summary.graphErrors = graphErrors

    return summary
  }

  /**
   * O fluxo completo: recebe qualquer token do usuário + page_id alvo + credenciais
   * do app. Devolve um Page Access Token PERMANENTE pronto pra persistir.
   *
   * Se o token já for permanente e da page certa, devolve como está.
   * Se for user curto/long-lived, converte e extrai o page token permanente.
   * Se for page curto (sem user token de origem), lança erro pedindo user token.
   */
  async upgradeToPermanentPageToken(input: {
    inputToken: string
    pageId: string
    appId: string
    appSecret: string
  }): Promise<{ token: string; page_name: string; upgraded: boolean }> {
    const { inputToken, pageId, appId, appSecret } = input

    if (!pageId) {
      throw new Error('page_id é obrigatório pra fazer upgrade do token')
    }

    // 1. Descobre o tipo do token
    let info: DebugTokenInfo
    try {
      info = await this.debugToken(inputToken, appId, appSecret)
    } catch (err) {
      // Sem debug_token não conseguimos decidir com segurança — melhor abortar
      throw new Error(
        `Não consegui inspecionar o token no Meta. Verifica se App ID e App Secret estão corretos. Detalhe: ${(err as Error).message}`
      )
    }

    if (!info.is_valid) {
      throw new Error('Token inválido ou expirado. Gera um novo no Graph API Explorer e cola aqui.')
    }

    // 2. Se já é PAGE token permanente (expires_at=0), usa direto
    if (info.type === 'PAGE' && info.expires_at === 0) {
      return { token: inputToken, page_name: '(page)', upgraded: false }
    }

    // 3. Se é PAGE token temporário → sem User Token não dá pra converter
    if (info.type === 'PAGE') {
      throw new Error(
        'Você colou um Page Access Token temporário (expira em ~1h). Pra ficar permanente, cole o USER Access Token (do Graph API Explorer) — o BRM converte automaticamente pra Page Token que nunca expira.'
      )
    }

    // 4. É USER token — converte pra long-lived se necessário e extrai o page token
    let longLivedUserToken = inputToken
    // Se expira em menos de 55 dias, faz o exchange pra garantir 60 dias
    const secondsToExpiry = info.expires_at ? (info.expires_at - Math.floor(Date.now() / 1000)) : 0
    if (info.expires_at !== 0 && secondsToExpiry < 55 * 24 * 60 * 60) {
      longLivedUserToken = await this.exchangeForLongLivedUserToken(inputToken, appId, appSecret)
    }

    // 5. Lista pages disponíveis (cada uma com Page Token PERMANENTE)
    const pages = await this.listPagesWithTokens(longLivedUserToken, appId, appSecret)
    if (pages.length === 0) {
      throw new Error(
        'O User Token não deu acesso a nenhuma Page. Verifica se você foi adicionado como admin da Page do cliente e se as permissões pages_show_list/pages_manage_metadata/leads_retrieval foram concedidas.'
      )
    }

    const match = pages.find((p) => p.id === pageId)
    if (!match) {
      const available = pages.map((p) => `${p.name} (${p.id})`).join(', ')
      throw new Error(
        `Page ID ${pageId} não foi encontrada nas pages do seu User Token. Pages disponíveis: ${available}`
      )
    }

    if (!match.access_token) {
      throw new Error(`Page "${match.name}" achada mas não veio Page Access Token — falta permissão pages_show_list ou pages_manage_metadata.`)
    }

    return { token: match.access_token, page_name: match.name, upgraded: true }
  }
}
