import { useCallback, useEffect, useState } from "react"
import { useSearchParams } from "react-router-dom"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import {
  CheckCircle2,
  AlertCircle,
  Loader2,
  Pause,
  Play,
  Unplug,
  Facebook,
} from "lucide-react"
import { api, type MetaConnectionStatus, type MetaPageOption } from "@/lib/api-client"
import { useToast } from "@/hooks/use-toast"

/**
 * MetaLeadsCard — conecta Facebook/Instagram Lead Ads ao BRM em 1 clique.
 *
 * O App BRM e central (cadastrado uma vez no Facebook Developers), entao o
 * cliente NAO cria aplicativo, NAO vê App ID/Secret, NAO mexe no Graph API
 * Explorer e NAO copia URL de webhook. Ele clica em "Conectar com Facebook",
 * autoriza, e no maximo escolhe qual Pagina usar.
 *
 * Estados:
 *   servidor sem App BRM → aviso pro admin (botao nao aparece)
 *   desconectado         → explicacao curta + botao Conectar
 *   escolhendo pagina    → lista de Paginas (so quando ha mais de uma)
 *   conectado            → status, ultimo lead, pausar/desconectar
 *
 * O retorno do OAuth chega como query string (?metaConnect=...) porque o
 * backend redireciona o navegador pra ca depois do callback do Facebook.
 */
export function MetaLeadsCard() {
  const { toast } = useToast()
  const [searchParams, setSearchParams] = useSearchParams()
  const [status, setStatus] = useState<MetaConnectionStatus | null>(null)
  const [pages, setPages] = useState<MetaPageOption[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [connecting, setConnecting] = useState(false)
  const [savingPage, setSavingPage] = useState<string | null>(null)
  /**
   * Autorização rodando numa aba separada. Guarda como a conexão estava ANTES
   * de abrir a aba — sem essa foto, "Trocar página" acharia que já conectou no
   * primeiro instante, porque `connected` já era true quando o cliente clicou.
   */
  const [awaitingTab, setAwaitingTab] = useState<
    { pageId: string | null; choosing: boolean } | null
  >(null)
  /** URL do Facebook quando o navegador bloqueou a aba — vira link manual. */
  const [blockedUrl, setBlockedUrl] = useState<string | null>(null)

  const loadStatus = useCallback(async () => {
    try {
      const { data } = await api.meta.status()
      setStatus(data)
      if (data.awaiting_page_choice) {
        const res = await api.meta.pages()
        setPages(res.data)
      } else {
        setPages(null)
      }
    } catch {
      setStatus(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadStatus()
  }, [loadStatus])

  // Lê o resultado do OAuth vindo do redirect e limpa a URL depois.
  useEffect(() => {
    const result = searchParams.get("metaConnect")
    if (!result) return

    if (result === "success") {
      const page = searchParams.get("page")
      toast({
        title: "Facebook conectado!",
        description: page
          ? `Os leads da página "${page}" já entram direto no BRM.`
          : "Os leads dos seus anúncios já entram direto no BRM.",
      })
    } else if (result === "choose") {
      toast({
        title: "Quase lá",
        description: "Escolhe abaixo qual página você quer conectar.",
      })
    } else if (result === "denied") {
      toast({
        title: "Conexão cancelada",
        description: "Você cancelou a autorização no Facebook.",
        variant: "destructive",
      })
    } else if (result === "error") {
      toast({
        title: "Não foi possível conectar",
        description: searchParams.get("msg") || "Erro inesperado",
        variant: "destructive",
      })
    }

    const next = new URLSearchParams(searchParams)
    next.delete("metaConnect")
    next.delete("msg")
    next.delete("page")
    setSearchParams(next, { replace: true })
  }, [searchParams, setSearchParams, toast])

  /**
   * Enquanto a autorização acontece na outra aba, esta fica conferindo o
   * status sozinha — assim o card se atualiza sem o cliente precisar recarregar
   * nada. Confere a cada 3s e também quando a janela volta ao foco (o cliente
   * fechou a aba do Facebook e voltou pra cá).
   *
   * Só considera "pronto" o que MUDOU em relação à foto tirada no clique.
   */
  useEffect(() => {
    if (!awaitingTab) return
    const base = awaitingTab
    let parado = false

    const conferir = async () => {
      if (parado) return
      let data: MetaConnectionStatus
      try {
        data = (await api.meta.status()).data
      } catch {
        return // rede instável: tenta no próximo ciclo
      }
      if (parado) return

      const precisaEscolher = data.awaiting_page_choice && !base.choosing
      const conectouPagina = data.connected && data.page_id !== base.pageId
      if (!precisaEscolher && !conectouPagina) return

      parado = true
      setAwaitingTab(null)
      await loadStatus()
      toast(
        precisaEscolher
          ? {
              title: "Quase lá",
              description: "Escolhe abaixo qual página você quer conectar.",
            }
          : {
              title: "Facebook conectado!",
              description: data.page_name
                ? `Os leads da página "${data.page_name}" já entram direto no BRM.`
                : "Os leads dos seus anúncios já entram direto no BRM.",
            }
      )
    }

    const intervalo = setInterval(conferir, 3000)
    window.addEventListener("focus", conferir)
    // Teto de 10 min: se o cliente desistiu e deixou a aba aberta, para de
    // consultar o servidor em vez de ficar batendo pra sempre.
    const limite = setTimeout(() => setAwaitingTab(null), 10 * 60 * 1000)

    return () => {
      parado = true
      clearInterval(intervalo)
      clearTimeout(limite)
      window.removeEventListener("focus", conferir)
    }
  }, [awaitingTab, loadStatus, toast])

  /**
   * Abre o diálogo do Facebook numa ABA NOVA. Esta página NUNCA sai do BRM.
   *
   * CUIDADO com a flag "noopener" aqui: com ela, window.open devolve null
   * mesmo quando a aba abre normalmente. Usar esse null como "pop-up
   * bloqueado" fazia a página atual navegar junto — a aba abria E o BRM saía
   * do ar embaixo do cliente. Sem a flag, o retorno é a janela de verdade e
   * null volta a significar só uma coisa: bloqueado. A referência de volta
   * (opener) é cortada logo em seguida, que era o motivo de querer noopener.
   *
   * Se o navegador bloquear mesmo, mostramos o link pro cliente clicar — nunca
   * tiramos ele da tela sem avisar.
   */
  const handleConnect = async () => {
    setConnecting(true)
    try {
      const { data } = await api.meta.authUrl()
      const aba = window.open(data.url, "_blank")
      if (!aba) {
        setBlockedUrl(data.url)
        return
      }
      aba.opener = null
      setBlockedUrl(null)
      setAwaitingTab({
        pageId: status?.page_id ?? null,
        choosing: !!status?.awaiting_page_choice,
      })
    } catch (err) {
      toast({
        title: "Erro ao iniciar conexão",
        description: err instanceof Error ? err.message : String(err),
        variant: "destructive",
      })
    } finally {
      setConnecting(false)
    }
  }

  const handleChoosePage = async (page: MetaPageOption) => {
    setSavingPage(page.id)
    try {
      await api.meta.connect(page.id)
      toast({
        title: "Conectado!",
        description: `Os leads da página "${page.name}" já entram direto no BRM.`,
      })
      await loadStatus()
    } catch (err) {
      toast({
        title: "Não foi possível conectar",
        description: err instanceof Error ? err.message : String(err),
        variant: "destructive",
      })
    } finally {
      setSavingPage(null)
    }
  }

  const handleCancelChoice = async () => {
    try {
      await api.meta.cancelChoice()
      await loadStatus()
    } catch (err) {
      toast({
        title: "Erro",
        description: err instanceof Error ? err.message : String(err),
        variant: "destructive",
      })
    }
  }

  const handleToggle = async () => {
    if (!status) return
    const next = status.status === "active" ? "paused" : "active"
    try {
      await api.meta.toggle(next)
      toast({ title: next === "active" ? "Integração reativada" : "Integração pausada" })
      await loadStatus()
    } catch (err) {
      toast({
        title: "Erro",
        description: err instanceof Error ? err.message : String(err),
        variant: "destructive",
      })
    }
  }

  const handleDisconnect = async () => {
    if (
      !confirm(
        "Desconectar o Facebook? Os leads já recebidos continuam no BRM, mas novos leads param de entrar."
      )
    )
      return
    try {
      await api.meta.disconnect()
      toast({ title: "Facebook desconectado" })
      await loadStatus()
    } catch (err) {
      toast({
        title: "Erro",
        description: err instanceof Error ? err.message : String(err),
        variant: "destructive",
      })
    }
  }

  const isConnected = !!status?.connected
  const isChoosing = !!status?.awaiting_page_choice

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <Facebook className="w-5 h-5 text-[#0866FF]" />
            Facebook e Instagram
          </span>
          {/* Sem credenciais no servidor o card mostra o aviso de pendência —
              exibir "Conectado" junto deixaria a tela se contradizendo. */}
          {isConnected && status?.configured_on_server && (
            <Badge
              variant="outline"
              className={
                status?.status === "active"
                  ? "border-emerald-500 text-emerald-700 dark:text-emerald-400"
                  : "border-amber-500 text-amber-700 dark:text-amber-400"
              }
            >
              {status?.status === "active" ? "Conectado" : "Pausado"}
            </Badge>
          )}
        </CardTitle>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* O que a integração faz — uma frase, sem jargão */}
        <p className="text-xs text-muted-foreground leading-relaxed">
          Quem preencher o formulário dos seus anúncios no Facebook ou Instagram
          cai <strong className="text-foreground">na hora</strong> na triagem de
          Leads do BRM, com nome, telefone e e-mail.
        </p>

        {/* Pop-up bloqueado: o cliente abre no tempo dele, sem perder esta tela */}
        {blockedUrl && (
          <div className="flex items-start gap-2 rounded-md border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-900 dark:text-amber-300">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-1.5">
              <p className="font-medium">Seu navegador bloqueou a janela do Facebook</p>
              <p>
                Libere o pop-up para este site, ou{" "}
                <a
                  href={blockedUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() =>
                    setAwaitingTab({
                      pageId: status?.page_id ?? null,
                      choosing: !!status?.awaiting_page_choice,
                    })
                  }
                  className="underline font-medium"
                >
                  clique aqui para abrir numa aba nova
                </a>
                .
              </p>
            </div>
          </div>
        )}

        {/* Autorização rodando na outra aba — o cliente precisa saber que esta
            tela está esperando, senão parece que o botão não fez nada. */}
        {awaitingTab && (
          <div className="flex items-start gap-2 rounded-md border border-blue-200 dark:border-blue-900 bg-blue-50 dark:bg-blue-950/30 p-3 text-xs text-blue-900 dark:text-blue-300">
            <Loader2 className="w-4 h-4 shrink-0 mt-0.5 animate-spin" />
            <div className="space-y-1.5">
              <p className="font-medium">Autorize na outra aba</p>
              <p>
                Abrimos o Facebook numa aba nova pra você não perder o que estava
                fazendo aqui. Quando terminar lá, esta tela se atualiza sozinha.
              </p>
              <button
                onClick={() => setAwaitingTab(null)}
                className="underline underline-offset-2 hover:no-underline"
              >
                Desisti, parar de esperar
              </button>
            </div>
          </div>
        )}

        {loading ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Carregando…
          </div>
        ) : status && !status.configured_on_server ? (
          /* ---- Servidor sem App BRM provisionado ---- */
          <div className="flex items-start gap-2 rounded-md border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-900 dark:text-amber-300">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-medium">Falta liberar a conexão neste servidor</p>
              <p>
                {isConnected
                  ? "A conexão desta conta foi preservada e nada se perdeu. Para usar o botão de conectar, o servidor precisa receber as credenciais do App BRM."
                  : "O servidor ainda não recebeu as credenciais do App BRM, então o botão de conectar fica indisponível."}{" "}
                Se você administra o BRM, cadastre{" "}
                <code className="font-mono">META_APP_ID</code> e{" "}
                <code className="font-mono">META_APP_SECRET</code>. Caso contrário, fale com o
                suporte.
              </p>
            </div>
          </div>
        ) : isChoosing ? (
          /* ---- Escolha da Página (só quando há mais de uma) ---- */
          <div className="space-y-3">
            <div>
              <p className="text-sm font-medium">Qual página você quer conectar?</p>
              <p className="text-xs text-muted-foreground">
                Encontramos mais de uma página no seu Facebook. Escolha a da imobiliária.
              </p>
            </div>
            <div className="space-y-2">
              {(pages ?? []).map((page) => (
                <button
                  key={page.id}
                  onClick={() => handleChoosePage(page)}
                  disabled={!!savingPage}
                  className="w-full flex items-center justify-between gap-3 rounded-md border bg-card p-3 text-left hover:border-primary/50 hover:shadow-sm transition-all disabled:opacity-50"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{page.name}</p>
                    <p className="text-[11px] text-muted-foreground font-mono">{page.id}</p>
                  </div>
                  {savingPage === page.id ? (
                    <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
                  ) : (
                    <span className="text-xs text-primary shrink-0">Conectar</span>
                  )}
                </button>
              ))}
              {pages && pages.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  Nenhuma página encontrada. Confirme que você é administrador da página da
                  imobiliária e tente conectar de novo.
                </p>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={handleConnect} disabled={connecting}>
                {connecting && <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />}
                Autorizar de novo
              </Button>
              {/* Só faz sentido desistir se já havia uma conexão valendo */}
              {isConnected && (
                <Button variant="ghost" size="sm" onClick={handleCancelChoice}>
                  Cancelar e manter {status?.page_name || "a página atual"}
                </Button>
              )}
            </div>
          </div>
        ) : isConnected ? (
          /* ---- Conectado ---- */
          <>
            <div className="rounded-md border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 p-3 space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-medium text-emerald-800 dark:text-emerald-300">
                <CheckCircle2 className="w-4 h-4" />
                {status?.page_name || "Página conectada"}
              </div>
              <dl className="text-xs text-emerald-900/80 dark:text-emerald-300/80 space-y-0.5">
                <div>
                  Último lead recebido:{" "}
                  <strong>
                    {status?.last_lead_at
                      ? new Date(status.last_lead_at).toLocaleString("pt-BR")
                      : "nenhum ainda"}
                  </strong>
                </div>
                <div className="flex items-center gap-1">
                  <CheckCircle2 className="w-3 h-3" />
                  Conexão permanente — não precisa reconectar
                </div>
              </dl>
            </div>

            {!status?.last_lead_at && (
              <div className="flex items-start gap-2 rounded-md border border-blue-200 dark:border-blue-900 bg-blue-50 dark:bg-blue-950/30 p-3 text-xs text-blue-900 dark:text-blue-300">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <p>
                  Nenhum lead chegou ainda — normal se os anúncios não estão rodando. Para
                  testar sem gastar verba, use a{" "}
                  <a
                    href="https://developers.facebook.com/tools/lead-ads-testing"
                    target="_blank"
                    rel="noreferrer"
                    className="underline font-medium"
                  >
                    ferramenta de teste de Lead Ads
                  </a>{" "}
                  do Facebook.
                </p>
              </div>
            )}

            <div className="flex flex-wrap gap-2 border-t pt-3">
              <Button size="sm" variant="outline" onClick={handleToggle}>
                {status?.status === "active" ? (
                  <>
                    <Pause className="w-3.5 h-3.5 mr-1" /> Pausar
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5 mr-1" /> Reativar
                  </>
                )}
              </Button>
              <Button size="sm" variant="outline" onClick={handleConnect} disabled={connecting}>
                {connecting && <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />}
                Trocar página
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="text-destructive hover:text-destructive"
                onClick={handleDisconnect}
              >
                <Unplug className="w-3.5 h-3.5 mr-1" /> Desconectar
              </Button>
            </div>
          </>
        ) : (
          /* ---- Desconectado ---- */
          <>
            <Button
              onClick={handleConnect}
              disabled={connecting}
              className="bg-[#0866FF] hover:bg-[#0756d9] text-white"
            >
              {connecting ? (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              ) : (
                <Facebook className="w-4 h-4 mr-2" />
              )}
              Conectar com Facebook
            </Button>
            <p className="text-[11px] text-muted-foreground">
              Você entra com a conta que administra a página da imobiliária e autoriza o BRM.
              Leva menos de um minuto e não precisa de nenhum dado técnico.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  )
}
