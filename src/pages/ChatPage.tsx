import { useState, useEffect, useCallback, useRef } from "react"
import type { CSSProperties } from "react"
import { Link, useLocation, useNavigate } from "react-router-dom"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
  DropdownMenuLabel,
} from "@/components/ui/dropdown-menu"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  ArrowLeft,
  MessageCircle,
  Plus,
  Phone,
  CheckCheck,
  Check,
  AlertCircle,
  Send,
  LinkIcon,
  Unlink,
  UserCircle2,
  Paperclip,
  MoreVertical,
  RotateCw,
  Trash2,
  Smile,
  PhoneCall,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
} from "lucide-react"
import {
  api,
  type ConversationDeal,
  type ConversationWithDetails,
  type Message,
  type WhatsAppSession,
  type WhatsAppProviderState,
  CALL_MEDIA_TYPES,
} from "@/lib/api-client"
import { DeleteDealDialog } from "@/components/delete-deal-dialog"
import { useAuth } from "@/hooks/use-auth"
import { useToast } from "@/hooks/use-toast"
import { useBottomNavPreference } from "@/hooks/use-bottom-nav-preference"

const MAX_CONTACT_PHOTOS = 40

/** Link da conversa no WhatsApp. Numero sem DDI (10/11 digitos) assume Brasil. */
function whatsappChatUrl(phone?: string | null): string | null {
  const digits = (phone || "").replace(/\D/g, "")
  if (digits.length < 10) return null
  return `https://wa.me/${digits.length <= 11 ? `55${digits}` : digits}`
}

/**
 * ChatPage — interface estilo WhatsApp Web:
 *   • Coluna esquerda: lista de conversas (preview + unread badge)
 *   • Coluna direita: histórico de mensagens + input para responder
 *
 * Visibilidade: admin vê todas as conversas; corretor só as próprias
 * (filtragem feita no backend pelo ChatService).
 */
export default function ChatPage() {
  const { t, i18n } = useTranslation()
  const { toast } = useToast()
  const { user } = useAuth()
  const { enabled: showBottomNav } = useBottomNavPreference()
  const location = useLocation()
  const navigate = useNavigate()

  const [session, setSession] = useState<WhatsAppSession | null>(null)
  const [sessionLoaded, setSessionLoaded] = useState(false)

  const [conversations, setConversations] = useState<ConversationWithDetails[]>([])
  const [conversationsLoading, setConversationsLoading] = useState(true)

  // Aba esquerda: Conversas (default) ou Contatos (lista de clientes CRM)
  const [leftTab, setLeftTab] = useState<"conversations" | "contacts">("conversations")
  const [contacts, setContacts] = useState<{ id: number; name: string; phone: string | null }[]>([])
  const [contactsLoading, setContactsLoading] = useState(false)
  const [contactsSearch, setContactsSearch] = useState("")
  const [openingContactId, setOpeningContactId] = useState<number | null>(null)

  // Filtro por corretor (admin apenas). 'all' = todas as conversas de todos.
  const [ownerFilter, setOwnerFilter] = useState<string>("all")
  const [brokers, setBrokers] = useState<{ id: number; name: string }[]>([])

  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [currentConversation, setCurrentConversation] = useState<ConversationWithDetails | null>(null)
  // Negocio que o usuario pediu pra excluir pelo menu do cabecalho da conversa.
  const [dealParaExcluir, setDealParaExcluir] = useState<ConversationDeal | null>(null)
  const [draft, setDraft] = useState("")
  const [sending, setSending] = useState(false)

  const [isConnectOpen, setIsConnectOpen] = useState(false)
  const [isNewConversationOpen, setIsNewConversationOpen] = useState(false)

  const messagesListRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  // Cache de fotos de contato por telefone. Buscadas via Baileys quando
  // uma conversa aparece na lista. Undefined = ainda nao tentou, null =
  // tentou e nao tem foto (privacidade ou contato sem foto).
  const [contactPhotos, setContactPhotos] = useState<Record<string, string | null>>({})
  // Presenca do contato da conversa aberta: online/offline/digitando/visto por ultimo.
  // Depende das configs de privacidade do contato — se bloqueou "Visto por ultimo",
  // state='unknown' (ocultamos a linha).
  const [contactPresence, setContactPresence] = useState<{ state: string; lastSeen?: number } | null>(null)

  // socket_alive vem do backend (BaileysProvider.getDebug) — indica se o
  // socket Baileys esta VIVO em memoria (nao so 'connected' no banco). Se
  // false apesar do status='connected', mostramos 'Sincronizando…' no badge
  // e disparamos reconexao via POST /start.
  const [socketAlive, setSocketAlive] = useState<boolean | null>(null)

  // Carrega sessão WhatsApp do usuário logado + status real do socket
  const fetchSession = useCallback(async () => {
    try {
      const result = await api.whatsapp.getSession()
      setSession(result.data)
      setSocketAlive(result.debug?.socket_alive ?? null)
    } catch (error) {
      console.error("Error fetching whatsapp session:", error)
    } finally {
      setSessionLoaded(true)
    }
  }, [])

  // Carrega lista de conversas. Compara JSON antes de setState pra evitar
  // re-render inutil (que causava "piscar" no polling de 3s).
  const conversationsSignatureRef = useRef<string>("")
  const isFirstConversationsLoadRef = useRef<boolean>(true)
  const fetchConversations = useCallback(async () => {
    try {
      if (isFirstConversationsLoadRef.current) setConversationsLoading(true)
      const result = await api.chat.listConversations()
      const sig = JSON.stringify(result.data.map((c: any) => [c.id, c.last_message_at, c.unread_count, c.last_message_preview]))
      if (sig !== conversationsSignatureRef.current) {
        conversationsSignatureRef.current = sig
        setConversations(result.data)
      }
    } catch (error) {
      if (isFirstConversationsLoadRef.current) {
        toast({
          title: t("error"),
          description: t("chatLoadError"),
          variant: "destructive",
        })
      }
    } finally {
      if (isFirstConversationsLoadRef.current) {
        setConversationsLoading(false)
        isFirstConversationsLoadRef.current = false
      }
    }
  }, [toast, t])

  // Carrega histórico. Compara IDs+status das msgs antes de setState pra
  // evitar re-render inutil (causava "piscar" no polling).
  const messagesSignatureRef = useRef<string>("")
  const fetchConversation = useCallback(
    async (id: number) => {
      try {
        const result = await api.chat.getConversation(id)
        // Resposta atrasada: o usuario ja voltou ou abriu outra conversa.
        if (selectedIdRef.current !== id) return
        setCurrentConversation((prev) => {
          // Os ids dos negocios entram na comparacao porque has_deal sozinho
          // nao muda quando o contato tem 2 negocios e um e excluido — o menu
          // do cabecalho continuaria oferecendo um negocio que ja nao existe.
          const idsDeals = (c?: ConversationWithDetails) => (c?.deals || []).map((d) => d.id).join(',')
          if (prev?.id === result.conversation.id && prev.last_message_at === result.conversation.last_message_at && prev.unread_count === result.conversation.unread_count && prev.has_deal === result.conversation.has_deal && idsDeals(prev) === idsDeals(result.conversation)) {
            return prev
          }
          return result.conversation
        })
        const msgSig = JSON.stringify(result.messages.map((m: any) => [m.id, m.status, m.content?.length || 0]))
        if (msgSig !== messagesSignatureRef.current) {
          messagesSignatureRef.current = msgSig
          setMessages(result.messages)
        }
      } catch (error) {
        // Silencioso no polling — nao spamma toast a cada tick
      }
    },
    []
  )

  useEffect(() => {
    fetchSession()
    fetchConversations()
  }, [fetchSession, fetchConversations])

  // SSE (Server-Sent Events) pra push real-time: ChatService emite 'message',
  // 'conversation' e 'read' no backend; aqui reagimos sem esperar o polling.
  // Fallback: se SSE nao conectar em 5s, mantemos polling de 3s (status
  // inicial). Se SSE conecta, polling vira safety-net de 30s.
  const selectedIdRef = useRef<number | null>(null)
  useEffect(() => { selectedIdRef.current = selectedId }, [selectedId])
  const conversationIdsRef = useRef<Set<number>>(new Set())
  useEffect(() => {
    conversationIdsRef.current = new Set(conversations.map((c) => c.id))
  }, [conversations])

  const [sseConnected, setSseConnected] = useState(false)
  useEffect(() => {
    const token = localStorage.getItem('token')
    if (!token) return
    const url = `/api/chat/events?token=${encodeURIComponent(token)}`
    let es: EventSource | null = null
    try {
      es = new EventSource(url)
    } catch {
      return
    }
    const refreshAll = () => {
      fetchConversations().catch(() => undefined)
      if (selectedIdRef.current !== null) {
        fetchConversation(selectedIdRef.current).catch(() => undefined)
      }
    }
    // Debounce: bursts de append pos-reconexao disparariam N refetches
    // sequenciais; colapsa em 1 refetch depois de 50ms de silencio.
    let refreshTimer: number | null = null
    const refreshDebounced = () => {
      if (refreshTimer !== null) window.clearTimeout(refreshTimer)
      refreshTimer = window.setTimeout(() => { refreshTimer = null; refreshAll() }, 50)
    }

    // Payload rico: append direto na UI sem refetch quando o evento ja
    // traz a Message e o patch da Conversation. Elimina 2 round-trips.
    const applyMessageEvent = (data: any) => {
      const msg = data?.message
      const patch = data?.conversationPatch
      const convId = data?.conversationId
      if (msg && typeof convId === 'number') {
        // Append na lista de msgs se a conversa aberta e a mesma
        if (selectedIdRef.current === convId) {
          setMessages((prev) => {
            // Dedup por id (SSE pode chegar antes OU depois do refetch)
            if (prev.some((m) => m.id === msg.id)) return prev
            return [...prev, msg]
          })
        }
        // Contato novo, ainda fora da lista: busca a lista pra ele aparecer ja
        if (!conversationIdsRef.current.has(convId)) refreshDebounced()
        // Patch na lista de conversas (last_message_at/preview/direction/unread)
        if (patch) {
          setConversations((prev) =>
            prev.map((c) =>
              c.id === convId
                ? {
                    ...c,
                    last_message_at: patch.last_message_at ?? c.last_message_at,
                    last_message_preview: patch.last_message_preview ?? c.last_message_preview,
                    last_message_direction: patch.last_message_direction ?? c.last_message_direction,
                    unread_count: patch.unread_count ?? c.unread_count,
                  }
                : c,
            ),
          )
        }
        return true
      }
      return false
    }

    es.addEventListener('ready', () => {
      setSseConnected(true)
      // Pre-fetch no connect/reconnect: garante que backlog acumulado
      // durante janela offline aparece imediatamente.
      refreshAll()
    })
    // Invalida o cache do bottom-nav pra o badge do Chat refletir unread
    // em tempo real (sem esperar o polling de 30s do bottom-nav)
    const invalidateStats = () => window.dispatchEvent(new Event("brm:refresh-stats"))
    es.addEventListener('message', (ev: MessageEvent) => {
      try {
        const data = JSON.parse(ev.data)
        if (applyMessageEvent(data)) { invalidateStats(); return }
      } catch { /* ignore parse */ }
      // Payload sem rich data (ou falhou) => fallback debounced refetch
      refreshDebounced()
      invalidateStats()
    })
    es.addEventListener('conversation', () => { refreshDebounced(); invalidateStats() })
    es.addEventListener('read', (ev: MessageEvent) => {
      try {
        const data = JSON.parse(ev.data)
        if (typeof data?.conversationId === 'number') {
          setConversations((prev) =>
            prev.map((c) => (c.id === data.conversationId ? { ...c, unread_count: 0 } : c)),
          )
          invalidateStats()
          return
        }
      } catch { /* ignore parse */ }
      // Fallback (sem payload)
      fetchConversations().catch(() => undefined)
      invalidateStats()
    })
    es.onerror = () => {
      // Mantem conectado=false enquanto o browser tenta reconectar automaticamente
      setSseConnected(false)
    }
    return () => {
      if (refreshTimer !== null) window.clearTimeout(refreshTimer)
      try { es?.close() } catch { /* ignore */ }
      setSseConnected(false)
    }
  }, [fetchConversations, fetchConversation])

  // Polling: sempre roda, mas em cadencia variavel.
  //  - SSE conectado => polling de 60s (safety-net; payload rico elimina
  //    necessidade de refetch frequente)
  //  - SSE off (fallback) => polling de 1s (menor latencia percebida)
  // Garante que badge do socket + msgs aparecem sem F5 mesmo sem SSE.
  useEffect(() => {
    const intervalMs = sseConnected ? 60_000 : 1_000
    const id = setInterval(async () => {
      try {
        const tasks: Promise<unknown>[] = [fetchConversations(), fetchSession()]
        if (selectedIdRef.current !== null) {
          tasks.push(fetchConversation(selectedIdRef.current))
        }
        await Promise.all(tasks)
      } catch {
        /* silencioso — proximo tick tenta de novo */
      }
    }, intervalMs)
    return () => clearInterval(id)
  }, [fetchConversations, fetchSession, fetchConversation, sseConnected])

  // Auto-reconexao: se a sessao esta 'connected' no banco mas o socket
  // Baileys nao esta vivo em memoria, dispara /start pra recriar o socket.
  // Sem loop infinito: reconecta so 1 vez a cada 60s por seguranca.
  const lastReconnectRef = useRef<number>(0)
  useEffect(() => {
    if (session?.provider !== 'baileys') return
    if (session?.status !== 'connected') return
    if (socketAlive !== false) return
    const now = Date.now()
    if (now - lastReconnectRef.current < 60000) return
    lastReconnectRef.current = now
    api.whatsapp.start().catch(() => undefined)
  }, [session?.status, session?.provider, socketAlive])

  // Sync agressivo ao reconectar: detecta transicao amarelo→verde
  // (socketAlive false → true) e faz refresh imediato de conversas +
  // conversa aberta. Sem esperar o proximo tick de 15s do polling —
  // mensagens que chegaram durante o offline aparecem no ato.
  const prevSocketAliveRef = useRef<boolean | null>(null)
  useEffect(() => {
    const prev = prevSocketAliveRef.current
    prevSocketAliveRef.current = socketAlive
    if (prev === false && socketAlive === true) {
      console.log('[Chat] Socket reconectado — sincronizando conversas…')
      fetchConversations()
      if (selectedId !== null) fetchConversation(selectedId)
    }
  }, [socketAlive, fetchConversations, fetchConversation, selectedId])

  // Admin: carrega lista de corretores pro filtro. Feito uma vez ao montar.
  useEffect(() => {
    if (user?.role !== "admin") return
    api.users
      .list()
      .then((list) => setBrokers(list.map((u) => ({ id: u.id, name: u.name }))))
      .catch(() => {
        // Silencia — filtro fica indisponivel, mas o resto do chat continua ok.
      })
  }, [user?.role])

  // Telefones cuja foto ja foi pedida (evita repetir a cada polling)
  const requestedPhotosRef = useRef<Set<string>>(new Set())

  // Busca fotos de contato via Baileys quando a lista de conversas muda.
  // Defensivo: se api.whatsapp.getContactPhoto nao existir (bundle antigo
  // cacheado no browser), pula silenciosamente — nao pode crashar o chat.
  // Usa session?.status inline em vez de isConnected pra evitar temporal
  // dead zone no bundle minificado (isConnected e declarado depois deste
  // useEffect no fluxo do componente).
  useEffect(() => {
    if (session?.status !== 'connected') return
    if (typeof (api as any)?.whatsapp?.getContactPhoto !== 'function') return
    try {
      const phones = Array.from(
        new Set(
          conversations
            // So as mais recentes: o corretor ve todas as conversas, e pedir
            // centenas de fotos de uma vez pode fazer o WhatsApp bloquear.
            .slice(0, MAX_CONTACT_PHOTOS)
            .map((c) => c.contact_phone)
            .filter((p) => !!p && !requestedPhotosRef.current.has(p)) as string[],
        ),
      )
      if (phones.length === 0) return
      phones.forEach((p) => requestedPhotosRef.current.add(p))
      const fetchPhotos = async () => {
        const results: Array<readonly [string, string | null]> = []
        for (let i = 0; i < phones.length; i += 5) {
          results.push(
            ...(await Promise.all(
              phones.slice(i, i + 5).map(async (phone) => {
                try {
                  const res = await api.whatsapp.getContactPhoto(phone)
                  return [phone, res.data.url] as const
                } catch {
                  return [phone, null] as const
                }
              }),
            )),
          )
        }
        return results
      }
      fetchPhotos()
        .then((results) => {
          setContactPhotos((prev) => {
            const next = { ...prev }
            for (const [phone, url] of results) next[phone] = url
            return next
          })
        })
        .catch(() => {
          /* silencia — nao pode crashar o chat */
        })
    } catch {
      /* silencia — nao pode crashar o chat */
    }
  }, [conversations, session?.status])

  useEffect(() => {
    if (selectedId !== null) {
      fetchConversation(selectedId)
    } else {
      setCurrentConversation(null)
      setMessages([])
      // Sem zerar, reabrir a mesma conversa parecia "nada mudou" e a tela
      // ficava em "Nenhuma mensagem ainda".
      messagesSignatureRef.current = ""
    }
  }, [selectedId, fetchConversation])

  // Auto-scroll ao chegar mensagem nova
  useEffect(() => {
    // Rola SO a lista. scrollIntoView rolava tambem a pagina e tirava o topo
    // da conversa do lugar.
    const list = messagesListRef.current
    list?.scrollTo({ top: list.scrollHeight, behavior: "smooth" })
  }, [messages])

  // Fetch dos contatos (clientes CRM) quando abre a aba
  useEffect(() => {
    if (leftTab !== "contacts") return
    setContactsLoading(true)
    api.clients.getAll()
      .then((r) => setContacts((r.data || []).map((c: any) => ({ id: c.id, name: c.name, phone: c.phone || null }))))
      .catch(() => setContacts([]))
      .finally(() => setContactsLoading(false))
  }, [leftTab])

  const filteredContacts = contactsSearch.trim()
    ? contacts.filter((c) => {
        const q = contactsSearch.toLowerCase()
        return c.name.toLowerCase().includes(q) || (c.phone || "").includes(q)
      })
    : contacts

  // Deeplink: /chat?phone=+5547...&name=Luan → abre/cria conversa com esse
  // contato automaticamente. Usado pelo botao WhatsApp do deal-editor pra
  // manter o atendimento dentro do BRM em vez de abrir wa.me externo.
  // Dispara UMA vez por querystring, depois limpa a URL pra nao reabrir
  // em refresh/navegacao interna.
  const deeplinkHandledRef = useRef<string | null>(null)
  useEffect(() => {
    if (conversationsLoading) return
    const search = location.search
    if (!search || deeplinkHandledRef.current === search) return
    const params = new URLSearchParams(search)
    const phone = params.get("phone")
    const name = params.get("name") || ""
    if (!phone) return
    deeplinkHandledRef.current = search
    const fakeCli = { id: -1, name: name || phone, phone }
    handleOpenContactChat(fakeCli)
    navigate("/chat", { replace: true })
  }, [conversationsLoading, location.search, navigate])

  const handleOpenContactChat = async (cli: { id: number; name: string; phone: string | null }) => {
    if (!cli.phone) return
    setOpeningContactId(cli.id)
    try {
      // Se ja existe conversa com esse telefone (normalizado com/sem 9),
      // seleciona. Senao usa openConversation que cria conversa vazia
      // (nao exige WhatsApp conectado — corretor pode ver historico
      // mesmo offline e escrever quando reconectar).
      const digits = cli.phone.replace(/\D/g, "")
      const withNine = digits.length === 12 && digits.startsWith("55")
        ? digits.slice(0, 4) + "9" + digits.slice(4)
        : digits
      const withoutNine = digits.length === 13 && digits.startsWith("55") && digits[4] === "9"
        ? digits.slice(0, 4) + digits.slice(5)
        : digits
      const existing = conversations.find((conv) => {
        const c = conv.contact_phone.replace(/\D/g, "")
        return c === digits || c === withNine || c === withoutNine
      })
      if (existing) {
        setSelectedId(existing.id)
      } else {
        const res = await api.chat.openConversation({
          contact_phone: cli.phone,
          contact_name: cli.name,
        })
        await fetchConversations()
        setSelectedId(res.conversation.id)
      }
      setLeftTab("conversations")
    } catch (err) {
      toast({
        title: "Erro",
        description: err instanceof Error ? err.message : String(err),
        variant: "destructive",
      })
    } finally {
      setOpeningContactId(null)
    }
  }

  // Aplica filtro por corretor (admin). Corretor comum ja recebe so as
  // suas do backend, entao aqui e no-op pra ele.
  const filteredConversations =
    ownerFilter === "all"
      ? conversations
      : conversations.filter((c) => String(c.owner_user_id) === ownerFilter)

  const handleMediaFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    // Limpa input pra permitir escolher o mesmo arquivo de novo depois
    e.target.value = ""
    if (!file || !selectedId) return
    try {
      setSending(true)
      // Se o compositor tem texto rascunhado, envia junto como caption
      const caption = draft.trim() || undefined
      const result = await api.chat.sendMedia(selectedId, file, file.name, caption)
      setMessages((prev) => [...prev, result.data])
      if (caption) setDraft("")
      fetchConversations()
    } catch (error) {
      toast({
        title: t("error"),
        description: error instanceof Error ? error.message : "Erro ao enviar arquivo",
        variant: "destructive",
      })
    } finally {
      setSending(false)
    }
  }

  const handleSendMessage = async () => {
    if (!draft.trim() || !selectedId) return
    try {
      setSending(true)
      const result = await api.chat.sendMessage(selectedId, draft.trim())
      setMessages((prev) => [...prev, result.data])
      setDraft("")
      // Atualiza preview na lista de conversas
      fetchConversations()
    } catch (error) {
      toast({
        title: t("error"),
        description: t("chatSendError"),
        variant: "destructive",
      })
    } finally {
      setSending(false)
    }
  }

  // Emoji picker state + biblioteca basica (sem dep externa — ~140 emojis
   // populares categorizados; se precisar busca/full-set, trocar depois por
   // emoji-picker-react ou @emoji-mart). Clique insere no cursor do textarea.
  const [emojiOpen, setEmojiOpen] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const EMOJI_GROUPS: { label: string; emojis: string[] }[] = [
    { label: "Rostos", emojis: ["😀","😃","😄","😁","😆","🥹","😅","😂","🤣","😊","😇","🙂","🙃","😉","😌","😍","🥰","😘","😗","😙","😚","😋","😛","😝","😜","🤪","🤨","🧐","🤓","😎","🥸","🤩","🥳","😏","😒","😞","😔","😟","😕","🙁","☹️","😣","😖","😫","😩","🥺","😢","😭","😤","😠","😡","🤬","🤯","😳","🥵","🥶","😱","😨","😰","😥","😓","🤗","🤔","🫡","🤭","🫢","🫣","🤫","🤥"] },
    { label: "Gestos", emojis: ["👍","👎","👌","✌️","🤞","🫰","🤟","🤘","🤙","👈","👉","👆","👇","☝️","✋","🤚","🖐️","🖖","👋","🤝","👏","🙌","🙏","💪","🫶","❤️","🧡","💛","💚","💙","💜","🖤","🤍","🤎","💔","❣️","💕","💞","💓","💗","💖","💘","💝"] },
    { label: "Objetos", emojis: ["🏠","🏢","🏘️","🏡","🔑","💰","💵","💳","📱","💻","⌨️","📞","☎️","📧","📅","📆","📍","📎","📝","✅","❌","⚠️","🚗","🚙","🚌","🚕","✈️","🛫","⏰","⏱️","🎉","🎊","🎁"] },
  ]
  const insertEmoji = (emoji: string) => {
    const ta = textareaRef.current
    if (!ta) {
      setDraft((d) => d + emoji)
      return
    }
    const start = ta.selectionStart ?? draft.length
    const end = ta.selectionEnd ?? draft.length
    const next = draft.slice(0, start) + emoji + draft.slice(end)
    setDraft(next)
    // reposiciona cursor depois do emoji inserido
    requestAnimationFrame(() => {
      ta.focus()
      const pos = start + emoji.length
      ta.setSelectionRange(pos, pos)
    })
  }

  // Dialog de registro de ligacao
  const [callLogOpen, setCallLogOpen] = useState(false)
  const [callDirection, setCallDirection] = useState<"inbound" | "outbound">("outbound")
  // Duracao em SEGUNDOS (regra: >2s conta atendimento). Default vazio = nao atendida.
  const [callDuration, setCallDuration] = useState<string>("")
  const [callAnswered, setCallAnswered] = useState<boolean>(true)
  const [callNotes, setCallNotes] = useState<string>("")
  const [loggingCall, setLoggingCall] = useState(false)
  const handleLogCall = async () => {
    if (!selectedId) return
    setLoggingCall(true)
    try {
      const duration = parseInt(callDuration)
      const { data } = await api.chat.logCall(selectedId, {
        direction: callDirection,
        answered: callAnswered,
        duration_sec: callAnswered && !isNaN(duration) ? duration : null,
        notes: callNotes || null,
      })
      setMessages((prev) => [...prev, data])
      setCallLogOpen(false)
      setCallDuration("")
      setCallNotes("")
      setCallDirection("outbound")
      setCallAnswered(true)
      if (selectedId) fetchConversation(selectedId)
    } catch (error) {
      toast({
        title: t("error"),
        description: error instanceof Error ? error.message : "Erro ao registrar ligação",
        variant: "destructive",
      })
    } finally {
      setLoggingCall(false)
    }
  }

  const handleDeleteMessage = async (messageId: number) => {
    try {
      await api.chat.deleteMessage(messageId)
      setMessages((prev) => prev.filter((m) => m.id !== messageId))
    } catch (error) {
      toast({
        title: t("error"),
        description: error instanceof Error ? error.message : "Erro ao excluir mensagem",
        variant: "destructive",
      })
    }
  }

  const handleResendMessage = async (messageId: number) => {
    try {
      const { data } = await api.chat.resendMessage(messageId)
      setMessages((prev) => [...prev, data])
      if (selectedId) fetchConversation(selectedId)
    } catch (error) {
      toast({
        title: t("error"),
        description: error instanceof Error ? error.message : "Erro ao reenviar mensagem",
        variant: "destructive",
      })
    }
  }

  // Presenca: poll a cada 15s quando ha conversa aberta. Baileys so emite
  // presence.update depois do subscribe — o GET dispara o subscribe no
  // backend se ainda nao foi feito.
  useEffect(() => {
    const phone = currentConversation?.contact_phone
    if (!phone) {
      setContactPresence(null)
      return
    }
    let cancelled = false
    const tick = () => {
      api.whatsapp.getPresence(phone)
        .then((r) => { if (!cancelled) setContactPresence(r.data) })
        .catch(() => { if (!cancelled) setContactPresence(null) })
    }
    tick()
    const id = window.setInterval(tick, 15_000)
    return () => { cancelled = true; window.clearInterval(id) }
  }, [currentConversation?.contact_phone])

  // Label estilo WhatsApp: "online" / "digitando..." / "gravando audio..." /
  // "visto por ultimo hoje as HH:mm" / "visto por ultimo em DD/MM as HH:mm".
  // Retorna null quando nao ha info util pra mostrar.
  const presenceLabel = (p: { state: string; lastSeen?: number } | null): string | null => {
    if (!p) return null
    if (p.state === 'composing') return 'digitando...'
    if (p.state === 'recording') return 'gravando audio...'
    if (p.state === 'available') return 'online'
    if (p.lastSeen && p.lastSeen > 0) {
      const d = new Date(p.lastSeen * 1000)
      const now = new Date()
      const sameDay = d.toDateString() === now.toDateString()
      const yesterday = new Date(now.getTime() - 86_400_000)
      const isYesterday = d.toDateString() === yesterday.toDateString()
      const hhmm = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
      if (sameDay) return `visto por ultimo hoje as ${hhmm}`
      if (isYesterday) return `visto por ultimo ontem as ${hhmm}`
      const ddmm = d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
      return `visto por ultimo em ${ddmm} as ${hhmm}`
    }
    return null
  }

  const formatTime = (iso?: string | null): string => {
    if (!iso) return ""
    try {
      const date = new Date(iso)
      const locale = i18n.language === "en-US" ? "en-US" : i18n.language === "es-ES" ? "es-ES" : "pt-BR"
      return new Intl.DateTimeFormat(locale, {
        hour: "2-digit",
        minute: "2-digit",
      }).format(date)
    } catch {
      return ""
    }
  }

  const formatDateLine = (iso?: string | null): string => {
    if (!iso) return ""
    try {
      const date = new Date(iso)
      const locale = i18n.language === "en-US" ? "en-US" : i18n.language === "es-ES" ? "es-ES" : "pt-BR"
      return new Intl.DateTimeFormat(locale, {
        day: "2-digit",
        month: "short",
        year: "numeric",
      }).format(date)
    } catch {
      return ""
    }
  }

  const getInitials = (name?: string | null, fallback?: string): string => {
    const source = (name || fallback || "?").trim()
    const parts = source.split(/\s+/).filter(Boolean)
    if (parts.length === 0) return "?"
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
  }

  // Ícone que reflete o status da mensagem outbound
  const renderStatusIcon = (status: Message["status"]) => {
    if (status === "failed") return <AlertCircle className="w-3 h-3 text-red-500" />
    if (status === "read") return <CheckCheck className="w-3 h-3 text-sky-500" />
    if (status === "delivered") return <CheckCheck className="w-3 h-3 text-muted-foreground" />
    return <Check className="w-3 h-3 text-muted-foreground" />
  }

  const isConnected = session?.status === "connected"
  const isAdmin = user?.role === "admin"

  return (
    <div className="bg-background">
      {/* No mobile, com conversa aberta, o header da propria conversa (com
          voltar) basta — o da pagina some pra sobrar tela pras mensagens. */}
      <header className={`bg-card shadow-sm border-b ${currentConversation ? "hidden md:block" : ""}`}>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-16">
            <Button variant="outline" size="sm" asChild>
              <Link to="/dashboard">
                <ArrowLeft className="w-4 h-4 mr-2" />
                {t("backButton")}
              </Link>
            </Button>
            <div className="flex items-center gap-2">
              {/* Estado da conexao: 3 estados.
                  - Verde: connected E (cloud_api OU socket vivo pro Baileys)
                  - Amarelo: connected mas socket Baileys morto (sincronizando)
                  - Cinza: nao conectado */}
              {sessionLoaded && (() => {
                const usingBaileys = session?.provider === 'baileys'
                const reallyOnline = isConnected && (!usingBaileys || socketAlive === true)
                const syncingBaileys = isConnected && usingBaileys && socketAlive === false
                const badgeCls = reallyOnline
                  ? "bg-emerald-500 hover:bg-emerald-500 text-white border-0"
                  : syncingBaileys
                    ? "bg-amber-500 hover:bg-amber-500 text-white border-0"
                    : "bg-slate-400 hover:bg-slate-400 text-white border-0"
                return (
                  <Badge className={badgeCls} title={syncingBaileys ? "Reconectando o WhatsApp Web…" : undefined}>
                    {reallyOnline ? (
                      <><LinkIcon className="w-3 h-3 mr-1" /> {session?.phone_number}</>
                    ) : syncingBaileys ? (
                      <><LinkIcon className="w-3 h-3 mr-1 animate-pulse" /> Sincronizando…</>
                    ) : (
                      <><Unlink className="w-3 h-3 mr-1" /> {t("whatsappNotConnected")}</>
                    )}
                  </Badge>
                )
              })()}
              <Button variant="outline" size="sm" onClick={() => setIsConnectOpen(true)}>
                {isConnected ? t("manageWhatsapp") : t("connectWhatsapp")}
              </Button>
              <Button
                size="sm"
                onClick={() => setIsNewConversationOpen(true)}
                disabled={!isConnected}
              >
                <Plus className="w-4 h-4 mr-2" />
                {t("newConversation")}
              </Button>
            </div>
          </div>
        </div>
      </header>

      <div className="max-w-7xl mx-auto md:px-4 md:py-8 lg:px-8">
        {/* Header interno so em desktop — em mobile o header externo da pagina
            + o header da propria conversa ja dao contexto suficiente. */}
        <div className="hidden md:flex items-center gap-2 mb-4">
          <MessageCircle className="w-5 h-5" />
          <h2 className="text-xl font-semibold">{t("chat")}</h2>
          {isAdmin && (
            <Badge variant="outline" className="ml-2">
              {t("chatAdminView")}
            </Badge>
          )}
        </div>

        {/* Card sem borda/arredondamento em mobile (ocupa full-width) */}
        <Card className="overflow-hidden rounded-none border-0 md:rounded-lg md:border">
          {/*
            Layout:
            - Desktop (>=md): split lado a lado, 320px | flex-1, ate 600px de
              altura, encolhendo em janelas baixas pra pagina nunca rolar
            - Mobile: UMA coluna por vez (WhatsApp-like) — mostra a lista
              quando nao ha conversa aberta, mostra o chat quando ha.
              Altura 100dvh menos o que estiver na tela: header da pagina
              (4rem, so na lista) e barra inferior (100px, se ativada), pra
              caixa de mensagem ficar encostada na barra. Com conversa aberta
              o quadro e fixo na tela: so o historico rola; topo e caixa de
              mensagem ficam parados.
            Classes [&>...] alternam visibilidade dos filhos no mobile via
            atributo data-chat-selected={bool} aplicado na raiz do grid.
          */}
          <div
            className={`grid grid-cols-1 md:grid-cols-[320px_1fr] h-[var(--chat-h)] md:h-[var(--chat-h-web)] ${
              currentConversation ? "max-md:fixed max-md:inset-x-0 max-md:top-0 max-md:z-30 max-md:bg-card" : ""
            }`}
            style={{
              "--chat-h": `calc(100dvh - ${currentConversation ? "0rem" : "4rem"} - ${
                showBottomNav ? "100px - env(safe-area-inset-bottom)" : "0px"
              })`,
              // 12rem = header + respiros + titulo; 75px = barra inferior
              "--chat-h-web": `max(320px, min(600px, calc(100dvh - 12rem - ${showBottomNav ? "75px" : "0px"})))`,
            } as CSSProperties}
          >
            {/* === Coluna esquerda: lista de conversas ===
                Em mobile, escondida quando ha conversa aberta. */}
            <div className={`border-r flex-col min-h-0 ${currentConversation ? "hidden md:flex" : "flex"}`}>
              {/* Filtro por corretor (so admin ve) */}
              {isAdmin && brokers.length > 0 && (
                <div className="shrink-0 p-2 border-b bg-muted/30">
                  <Select value={ownerFilter} onValueChange={setOwnerFilter}>
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue placeholder="Filtrar por corretor" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">Todos os corretores</SelectItem>
                      {brokers.map((b) => (
                        <SelectItem key={b.id} value={String(b.id)}>
                          {b.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              {/* Tabs Conversas / Contatos */}
              <Tabs value={leftTab} onValueChange={(v) => setLeftTab(v as "conversations" | "contacts")} className="flex-1 flex flex-col min-h-0">
                <TabsList className="shrink-0 grid grid-cols-2 rounded-none border-b">
                  <TabsTrigger value="conversations" className="text-xs">Conversas</TabsTrigger>
                  <TabsTrigger value="contacts" className="text-xs">Contatos</TabsTrigger>
                </TabsList>

                {/* Aba Contatos — lista todos os clientes do CRM. Clique
                    inicia conversa (ou abre existente se ja houver). */}
                <TabsContent value="contacts" className="flex-1 overflow-y-auto min-h-0 m-0">
                  <div className="shrink-0 p-2 border-b">
                    <Input
                      value={contactsSearch}
                      onChange={(e) => setContactsSearch(e.target.value)}
                      placeholder="Buscar contato..."
                      className="h-8 text-xs"
                    />
                  </div>
                  {contactsLoading ? (
                    <div className="p-6 text-center text-sm text-muted-foreground">Carregando…</div>
                  ) : filteredContacts.length === 0 ? (
                    <div className="p-6 text-center text-sm text-muted-foreground">
                      {contactsSearch ? "Nenhum contato encontrado" : "Nenhum cliente cadastrado"}
                    </div>
                  ) : (
                    filteredContacts.map((cli) => (
                      <button
                        key={cli.id}
                        type="button"
                        onClick={() => handleOpenContactChat(cli)}
                        disabled={!cli.phone || openingContactId === cli.id}
                        title={!cli.phone ? "Cliente sem telefone" : "Abrir conversa"}
                        className="w-full text-left p-3 flex items-start gap-3 border-b hover:bg-muted/60 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                      >
                        <Avatar className="w-9 h-9 shrink-0">
                          <AvatarFallback className="bg-emerald-100 text-emerald-700 text-xs">
                            {getInitials(cli.name, cli.phone || undefined)}
                          </AvatarFallback>
                        </Avatar>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium truncate">{cli.name}</p>
                          {cli.phone && (
                            <p className="text-[11px] text-muted-foreground truncate">{cli.phone}</p>
                          )}
                          {!cli.phone && (
                            <p className="text-[11px] text-red-500 truncate">Sem telefone</p>
                          )}
                        </div>
                        {openingContactId === cli.id && (
                          <div className="w-3.5 h-3.5 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin shrink-0 mt-1" />
                        )}
                      </button>
                    ))
                  )}
                </TabsContent>

                {/* Aba Conversas — comportamento atual */}
                <TabsContent value="conversations" className="flex-1 overflow-y-auto min-h-0 m-0">
                  {conversationsLoading ? (
                  <div className="p-6 text-center text-sm text-muted-foreground">
                    {t("loading")}…
                  </div>
                ) : filteredConversations.length === 0 ? (
                  <div className="p-6 text-center text-sm text-muted-foreground">
                    {ownerFilter !== "all"
                      ? "Nenhuma conversa deste corretor"
                      : t("noConversationsYet")}
                  </div>
                ) : (
                  filteredConversations.map((c) => {
                    const isSelected = c.id === selectedId
                    const displayName = c.client_name || c.contact_name || c.contact_phone
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => setSelectedId(c.id)}
                        className={`w-full text-left p-3 flex items-start gap-3 border-b hover:bg-muted/60 transition-colors ${
                          isSelected ? "bg-muted" : ""
                        }`}
                      >
                        <Avatar className="w-9 h-9 shrink-0">
                          {contactPhotos[c.contact_phone] && (
                            <AvatarImage src={contactPhotos[c.contact_phone] as string} alt={displayName} />
                          )}
                          <AvatarFallback className="bg-emerald-100 text-emerald-700 text-xs">
                            {getInitials(displayName, c.contact_phone)}
                          </AvatarFallback>
                        </Avatar>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-sm font-medium truncate">{displayName}</p>
                            <span className="text-[10px] text-muted-foreground whitespace-nowrap">
                              {formatTime(c.last_message_at)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2 mt-0.5">
                            <p className="text-xs text-muted-foreground truncate">
                              {c.last_message_direction === "outbound" && (
                                <span className="text-muted-foreground">{t("you")}: </span>
                              )}
                              {c.last_message_preview || (
                                <span className="italic">{t("noMessagesYet")}</span>
                              )}
                            </p>
                            {c.unread_count > 0 && (
                              <Badge className="bg-emerald-500 hover:bg-emerald-500 text-white border-0 h-5 min-w-[20px] px-1.5 flex items-center justify-center text-[10px]">
                                {c.unread_count}
                              </Badge>
                            )}
                          </div>
                          {isAdmin && c.owner_user_name && (
                            <p className="text-[10px] text-muted-foreground mt-0.5 flex items-center gap-1">
                              <UserCircle2 className="w-3 h-3" />
                              {c.owner_user_name}
                            </p>
                          )}
                        </div>
                      </button>
                    )
                  })
                )}
                </TabsContent>
              </Tabs>
            </div>

            {/* === Coluna direita: janela de chat ===
                min-h-0 e overflow-hidden garantem que o flex-1 do historico
                de mensagens (abaixo) fique confinado — sem isso o scroll do
                historico "empurra" o header pra fora e ele fica cortado
                pelo header pai do BRM.
                Em mobile, escondida quando NAO ha conversa selecionada. */}
            <div className={`flex-col bg-gradient-to-br from-slate-50 to-white dark:from-slate-900/40 dark:to-slate-900/20 min-h-0 overflow-hidden ${currentConversation ? "flex" : "hidden md:flex"}`}>
              {currentConversation ? (
                <>
                  {/* Header da conversa — shrink-0 pra nao ser espremido pelo historico.
                      Em mobile, botao "voltar" a esquerda que fecha a conversa
                      (seta estado pra null, o que faz a lista reaparecer). */}
                  <div className="shrink-0 p-3 border-b bg-card/80 backdrop-blur-sm flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedId(null)}
                      className="md:hidden shrink-0 p-1 -ml-1 rounded hover:bg-muted transition-colors"
                      aria-label="Voltar para a lista de conversas"
                    >
                      <ArrowLeft className="w-5 h-5" />
                    </button>
                    <Avatar className="w-9 h-9">
                      {currentConversation.contact_phone && contactPhotos[currentConversation.contact_phone] && (
                        <AvatarImage
                          src={contactPhotos[currentConversation.contact_phone] as string}
                          alt={currentConversation.client_name || currentConversation.contact_name || currentConversation.contact_phone}
                        />
                      )}
                      <AvatarFallback className="bg-emerald-100 text-emerald-700 text-xs">
                        {getInitials(
                          currentConversation.client_name || currentConversation.contact_name,
                          currentConversation.contact_phone
                        )}
                      </AvatarFallback>
                    </Avatar>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold truncate">
                        {currentConversation.client_name ||
                          currentConversation.contact_name ||
                          currentConversation.contact_phone}
                      </p>
                      {/* Linha 1 abaixo do nome: presenca (online/digitando/visto) estilo WhatsApp */}
                      {(() => {
                        const label = presenceLabel(contactPresence)
                        if (!label) return null
                        const isLive = contactPresence?.state === 'composing' || contactPresence?.state === 'recording'
                        const isOnline = contactPresence?.state === 'available'
                        return (
                          <p className={`text-xs truncate ${isOnline || isLive ? 'text-emerald-600 font-medium' : 'text-muted-foreground'}`}>
                            {label}
                          </p>
                        )
                      })()}
                      <p className="hidden md:flex text-xs text-muted-foreground items-center gap-1">
                        <Phone className="w-3 h-3" />
                        {currentConversation.contact_phone}
                      </p>
                    </div>
                    {currentConversation.has_deal !== undefined && (
                      <Badge variant="outline" className="shrink-0 whitespace-nowrap text-[10px] h-4 px-1.5">
                        {t(currentConversation.has_deal ? "hasDeal" : "hasNoDeal")}
                      </Badge>
                    )}
                    {/* Acoes sobre o negocio do contato. So aparece quando ha
                        negocio em funil — sem isso o menu ficaria vazio. */}
                    {(currentConversation.deals?.length ?? 0) > 0 && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            className="shrink-0 p-1 rounded hover:bg-muted transition-colors"
                            aria-label="Ações do negócio"
                          >
                            <MoreVertical className="w-4 h-4 text-muted-foreground" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-60">
                          <DropdownMenuLabel className="text-xs">Negócio</DropdownMenuLabel>
                          {currentConversation.deals!.map((d) => (
                            <DropdownMenuItem
                              key={d.id}
                              onClick={() => setDealParaExcluir(d)}
                              className="text-red-600 focus:text-red-600"
                            >
                              <Trash2 className="w-4 h-4 mr-2 shrink-0" />
                              <span className="truncate">
                                {currentConversation.deals!.length > 1
                                  ? `Excluir: ${d.client}`
                                  : "Excluir negócio"}
                              </span>
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </div>

                  {/* Histórico de mensagens */}
                  <div ref={messagesListRef} className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 space-y-2">
                    {messages.length === 0 ? (
                      <div className="h-full flex items-center justify-center text-sm text-muted-foreground">
                        {t("noMessagesYet")}
                      </div>
                    ) : (
                      messages.map((m, idx) => {
                        const isOutbound = m.direction === "outbound"
                        const prev = messages[idx - 1]
                        const sameDay =
                          prev &&
                          new Date(prev.sent_at || "").toDateString() ===
                            new Date(m.sent_at || "").toDateString()
                        return (
                          <div key={m.id}>
                            {!sameDay && (
                              <div className="flex justify-center my-2">
                                <span className="text-[10px] bg-muted text-muted-foreground px-2 py-0.5 rounded-full">
                                  {formatDateLine(m.sent_at)}
                                </span>
                              </div>
                            )}
                            <div className={`flex ${isOutbound ? "justify-end" : "justify-start"} group`}>
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <button
                                    className={`self-center mr-1 opacity-0 group-hover:opacity-100 transition-opacity p-1 rounded hover:bg-muted ${isOutbound ? "order-first" : "order-last ml-1 mr-0"}`}
                                    aria-label="Opções da mensagem"
                                  >
                                    <MoreVertical className="w-4 h-4 text-muted-foreground" />
                                  </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align={isOutbound ? "end" : "start"} className="w-40">
                                  {isOutbound && (m.status === "failed" || m.status === "sent") && (
                                    <>
                                      <DropdownMenuItem onClick={() => handleResendMessage(m.id)}>
                                        <RotateCw className="w-4 h-4 mr-2" />
                                        Reenviar
                                      </DropdownMenuItem>
                                      <DropdownMenuSeparator />
                                    </>
                                  )}
                                  <DropdownMenuItem
                                    onClick={() => handleDeleteMessage(m.id)}
                                    className="text-red-600 focus:text-red-600"
                                  >
                                    <Trash2 className="w-4 h-4 mr-2" />
                                    Excluir
                                  </DropdownMenuItem>
                                </DropdownMenuContent>
                              </DropdownMenu>
                              <div
                                className={`max-w-[70%] rounded-lg px-3 py-2 shadow-sm ${
                                  isOutbound
                                    ? "bg-emerald-500 text-white"
                                    : "bg-card border border-border text-foreground"
                                }`}
                              >
                                {(() => {
                                  // Detecta tipo de midia pela extensao do media_url
                                  // (o schema atual so tem media_url — o tipo semantico
                                  // e inferido). Ligacao vem no content com prefixo 📞.
                                  const url = (m as any).media_url as string | undefined
                                  // media_type é a fonte confiável desde a
                                  // V2026_12_18_06. O prefixo 📞 continua como
                                  // reserva: as ligações gravadas antes dela
                                  // só têm o texto.
                                  const tipoMidia = m.media_type
                                  const isCall =
                                    (tipoMidia != null && CALL_MEDIA_TYPES.includes(tipoMidia)) ||
                                    m.content?.startsWith("📞")
                                  const ext = url ? url.split(".").pop()?.toLowerCase() : ""
                                  const isImage = ext && ["jpg", "jpeg", "png", "gif", "webp"].includes(ext)
                                  const isAudio = ext && ["ogg", "mp3", "m4a", "webm", "wav"].includes(ext)
                                  const isVideo = ext && ["mp4", "mov", "webm"].includes(ext)
                                  if (isCall) {
                                    // Card estilo WhatsApp Web. O content tem formato
                                    // "📞 <Tipo> — <status>" (ex: "📞 Ligação de voz — 2min 15s").
                                    // Extraimos tipo + status pra exibir separados.
                                    const raw = m.content.replace(/^📞\s*/, "")
                                    const [tipo, ...statusParts] = raw.split("—").map((s: string) => s.trim())
                                    const status = statusParts.join(" — ") || "Não atendida"
                                    // "Recebida" x "Feita" no próprio título: sem isso, as
                                    // duas direções ficam com o mesmo texto e só a cor do
                                    // balão as distingue — fraco demais pra uma informação
                                    // que muda o sentido do registro.
                                    //
                                    // A direção sai de m.direction, não do texto gravado,
                                    // então vale também pras ligações antigas, sem precisar
                                    // reescrever nada no banco.
                                    const ehVideo = /v[íi]deo/i.test(tipo || "")
                                    const titulo = ehVideo
                                      ? isOutbound ? "Videochamada feita" : "Videochamada recebida"
                                      : isOutbound ? "Ligação de voz feita" : "Ligação de voz recebida"
                                    // Idem: o tipo manda, o texto é reserva.
                                    const isMissed =
                                      tipoMidia === "call_missed" ||
                                      (tipoMidia == null && /n[ãa]o atendida|perdida/i.test(status))
                                    // Cor do ícone: vermelho pra nao atendida (alerta), verde pra atendida
                                    const iconBg = isOutbound
                                      ? "bg-white/20"
                                      : isMissed
                                      ? "bg-red-50"
                                      : "bg-emerald-50"
                                    const iconColor = isOutbound
                                      ? "text-white"
                                      : isMissed
                                      ? "text-red-600"
                                      : "text-emerald-600"
                                    // A seta repete a direção que o título diz, pra quem
                                    // bate o olho sem ler.
                                    const IconeLigacao = isMissed
                                      ? PhoneMissed
                                      : isOutbound
                                      ? PhoneOutgoing
                                      : PhoneIncoming
                                    return (
                                      <div className="flex items-center gap-3 py-1 min-w-[220px]">
                                        <div className={`w-10 h-10 rounded-full flex items-center justify-center ${iconBg}`}>
                                          <IconeLigacao className={`w-5 h-5 ${iconColor}`} />
                                        </div>
                                        <div className="flex-1 min-w-0">
                                          <div className={`text-sm font-medium ${isOutbound ? "text-white" : "text-slate-900"}`}>
                                            {titulo}
                                          </div>
                                          <div className={`text-xs ${isOutbound ? "text-white/70" : "text-slate-500"}`}>
                                            {status}
                                          </div>
                                        </div>
                                      </div>
                                    )
                                  }
                                  return (
                                    <>
                                      {isImage && url && (
                                        <a href={url} target="_blank" rel="noopener noreferrer">
                                          <img
                                            src={url}
                                            alt="Imagem"
                                            className="rounded max-h-64 w-auto mb-1"
                                          />
                                        </a>
                                      )}
                                      {isAudio && url && (
                                        <audio controls src={url} className="max-w-full mb-1" />
                                      )}
                                      {isVideo && url && (
                                        <video controls src={url} className="rounded max-h-64 w-auto mb-1" />
                                      )}
                                      {url && !isImage && !isAudio && !isVideo && (
                                        <a
                                          href={url}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className={`text-xs underline break-all ${isOutbound ? "text-white" : "text-primary"}`}
                                        >
                                          📎 Abrir arquivo
                                        </a>
                                      )}
                                      {m.content && (
                                        <p className="text-sm whitespace-pre-wrap break-words">{m.content}</p>
                                      )}
                                    </>
                                  )
                                })()}
                                <div
                                  className={`flex items-center justify-end gap-1 mt-1 text-[10px] ${
                                    isOutbound ? "text-emerald-100" : "text-muted-foreground"
                                  }`}
                                >
                                  <span>{formatTime(m.sent_at)}</span>
                                  {isOutbound && renderStatusIcon(m.status)}
                                </div>
                              </div>
                            </div>
                          </div>
                        )
                      })
                    )}
                  </div>

                  {/* Input para responder */}
                  <div className="shrink-0 p-3 border-t bg-card flex items-end gap-2">
                    {/* Botao anexo (📎) — abre file picker. Aceita imagem,
                        audio, video e documento comum. Ao selecionar, faz
                        upload e envio via api.chat.sendMedia. Requer Baileys
                        conectado (Cloud API atualmente nao aceita midia). */}
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*,audio/*,video/*,.pdf,.doc,.docx,.xls,.xlsx"
                      className="hidden"
                      onChange={handleMediaFilePick}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={sending}
                      title="Anexar imagem, audio, video ou documento"
                    >
                      <Paperclip className="w-4 h-4" />
                    </Button>
                    {/* Emoji picker — insere no cursor do textarea */}
                    <Popover open={emojiOpen} onOpenChange={setEmojiOpen}>
                      <PopoverTrigger asChild>
                        <Button type="button" size="sm" variant="outline" title="Inserir emoji">
                          <Smile className="w-4 h-4" />
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent align="start" side="top" className="w-80 p-2 max-h-80 overflow-y-auto">
                        <div className="space-y-3">
                          {EMOJI_GROUPS.map((g) => (
                            <div key={g.label}>
                              <div className="text-[10px] uppercase text-muted-foreground mb-1 px-1">{g.label}</div>
                              <div className="grid grid-cols-8 gap-0.5">
                                {g.emojis.map((e, i) => (
                                  <button
                                    key={`${g.label}-${i}`}
                                    type="button"
                                    onClick={() => insertEmoji(e)}
                                    className="text-xl leading-none p-1 rounded hover:bg-muted transition-colors"
                                    aria-label={e}
                                  >
                                    {e}
                                  </button>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      </PopoverContent>
                    </Popover>
                    {/* Ligacao pelo WhatsApp — abre a conversa do cliente no
                        WhatsApp; o corretor toca em ligar la dentro. (Nao existe
                        link publico que ja inicie a chamada.) O registro e
                        automatico: o Baileys captura a ligacao e cria o card. */}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        const url = whatsappChatUrl(currentConversation?.contact_phone)
                        if (url) window.open(url, "_blank", "noopener,noreferrer")
                      }}
                      disabled={!whatsappChatUrl(currentConversation?.contact_phone)}
                      title={t("whatsappCall")}
                      aria-label={t("whatsappCall")}
                    >
                      <PhoneCall className="w-4 h-4" />
                    </Button>
                    <Textarea
                      ref={textareaRef}
                      rows={1}
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault()
                          handleSendMessage()
                        }
                      }}
                      placeholder={t("typeAMessage")}
                      className="flex-1 resize-none h-9 min-h-9 max-h-[120px] py-1 md:h-auto md:min-h-[40px] md:py-2"
                      disabled={sending}
                    />
                    <Button
                      type="button"
                      size="sm"
                      onClick={handleSendMessage}
                      disabled={!draft.trim() || sending}
                    >
                      <Send className="w-4 h-4" />
                    </Button>
                  </div>
                </>
              ) : (
                /* Sem conversa selecionada */
                <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground gap-3">
                  <MessageCircle className="w-12 h-12 opacity-30" />
                  <p className="text-sm">{t("selectConversation")}</p>
                </div>
              )}
            </div>
          </div>
        </Card>
      </div>

      <WhatsAppConnectDialog
        open={isConnectOpen}
        onOpenChange={setIsConnectOpen}
        session={session}
        onSaved={() => {
          fetchSession()
          setIsConnectOpen(false)
        }}
        onDisconnected={() => {
          fetchSession()
          setIsConnectOpen(false)
        }}
      />

      <NewConversationDialog
        open={isNewConversationOpen}
        onOpenChange={setIsNewConversationOpen}
        onCreated={(conversationId) => {
          setIsNewConversationOpen(false)
          setSelectedId(conversationId)
          fetchConversations()
        }}
      />

      {/* Dialog de registro de ligacao — grava msg no historico sem enviar
          nada pro WhatsApp (so BRM). Content prefixa 📞 pro frontend ja
          renderizar com icone de telefone. */}
      <Dialog open={callLogOpen} onOpenChange={setCallLogOpen}>
        <DialogContent className="sm:max-w-[420px] max-h-[90vh] flex flex-col">
          <DialogHeader>
            <DialogTitle>Registrar ligação</DialogTitle>
          </DialogHeader>
          <div className="flex-1 overflow-y-auto p-1 space-y-4">
            <div className="space-y-2">
              <Label>Tipo</Label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setCallDirection("outbound")}
                  className={`flex items-center justify-center gap-2 px-3 py-2 rounded border text-sm transition-colors ${
                    callDirection === "outbound" ? "border-primary bg-primary/10 text-primary" : "border-border hover:bg-muted"
                  }`}
                >
                  <PhoneOutgoing className="w-4 h-4" />
                  Fiz ligação
                </button>
                <button
                  type="button"
                  onClick={() => setCallDirection("inbound")}
                  className={`flex items-center justify-center gap-2 px-3 py-2 rounded border text-sm transition-colors ${
                    callDirection === "inbound" ? "border-primary bg-primary/10 text-primary" : "border-border hover:bg-muted"
                  }`}
                >
                  <PhoneIncoming className="w-4 h-4" />
                  Recebi ligação
                </button>
              </div>
            </div>
            <div className="space-y-2">
              <Label>Resultado</Label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setCallAnswered(true)}
                  className={`flex items-center justify-center gap-2 px-3 py-2 rounded border text-sm transition-colors ${
                    callAnswered ? "border-emerald-500 bg-emerald-50 text-emerald-700" : "border-border hover:bg-muted"
                  }`}
                >
                  ✅ Atendida
                </button>
                <button
                  type="button"
                  onClick={() => setCallAnswered(false)}
                  className={`flex items-center justify-center gap-2 px-3 py-2 rounded border text-sm transition-colors ${
                    !callAnswered ? "border-red-500 bg-red-50 text-red-700" : "border-border hover:bg-muted"
                  }`}
                >
                  ❌ Não atendida
                </button>
              </div>
            </div>
            {callAnswered && (
              <div className="space-y-2">
                <Label htmlFor="call-duration">Duração (segundos)</Label>
                <Input
                  id="call-duration"
                  type="number"
                  min={0}
                  value={callDuration}
                  onChange={(e) => setCallDuration(e.target.value)}
                  placeholder="Ex: 180 (3 minutos)"
                />
                <p className="text-xs text-muted-foreground">
                  Ligação com mais de 2 segundos conta como 1 atendimento no gráfico (se o contato tem Deal cadastrado).
                </p>
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="call-notes">Notas (opcional)</Label>
              <Textarea
                id="call-notes"
                rows={3}
                value={callNotes}
                onChange={(e) => setCallNotes(e.target.value)}
                placeholder="O que foi conversado?"
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setCallLogOpen(false)} disabled={loggingCall}>
              Cancelar
            </Button>
            <Button type="button" onClick={handleLogCall} disabled={loggingCall}>
              {loggingCall ? "Salvando…" : "Registrar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <DeleteDealDialog
        dealId={dealParaExcluir?.id ?? null}
        dealName={dealParaExcluir?.client}
        open={dealParaExcluir !== null}
        onOpenChange={(aberto) => {
          if (!aberto) setDealParaExcluir(null)
        }}
        onDeleted={() => {
          // Recarrega a conversa pra o selo e o menu refletirem a exclusao.
          if (selectedId != null) void fetchConversation(selectedId)
        }}
      />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Diálogo de conexão / desconexão do WhatsApp
// ---------------------------------------------------------------------------

interface WhatsAppConnectDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  session: WhatsAppSession | null
  onSaved: () => void
  onDisconnected: () => void
}

function WhatsAppConnectDialog({
  open,
  onOpenChange,
  session,
  onSaved,
  onDisconnected,
}: WhatsAppConnectDialogProps) {
  const { t } = useTranslation()
  const { toast } = useToast()

  // Estado vindo do backend (provider Baileys). O usuário aciona "start", o
  // backend abre o socket e nós fazemos polling até receber QR ou conectar.
  const [providerState, setProviderState] = useState<WhatsAppProviderState>({ status: 'idle' })
  const [starting, setStarting] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // Inicia o pareamento ao abrir o dialog (apenas se ainda não há sessão).
  useEffect(() => {
    if (!open) {
      stopPolling()
      setProviderState({ status: 'idle' })
      return
    }
    if (session?.status === 'connected') {
      setProviderState({ status: 'connected', phoneNumber: session.phone_number, displayName: session.display_name })
      return
    }
    // Sem sessão conectada → dispara start e começa polling
    startPairing()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, session?.status])

  // Encerra polling ao desmontar
  useEffect(() => () => stopPolling(), [])

  function stopPolling() {
    if (pollRef.current) {
      clearInterval(pollRef.current)
      pollRef.current = null
    }
  }

  async function startPairing() {
    try {
      setStarting(true)
      const result = await api.whatsapp.start()
      setProviderState(result.data)
      // Polling a cada 2s; para quando conectar
      stopPolling()
      pollRef.current = setInterval(async () => {
        try {
          const next = await api.whatsapp.getState()
          setProviderState(next.data)
          if (next.data.status === 'connected') {
            stopPolling()
            toast({ title: t('success'), description: t('whatsappConnectedSuccess') })
            onSaved()
          }
        } catch (error) {
          console.error('Polling whatsapp state failed:', error)
        }
      }, 2000)
    } catch (error) {
      toast({
        title: t('error'),
        description: t('whatsappConnectError'),
        variant: 'destructive',
      })
    } finally {
      setStarting(false)
    }
  }

  async function handleDisconnect() {
    if (!confirm(t('confirmDisconnectWhatsapp'))) return
    try {
      setDisconnecting(true)
      await api.whatsapp.disconnect()
      stopPolling()
      toast({ title: t('success'), description: t('whatsappDisconnectedSuccess') })
      onDisconnected()
    } catch (error) {
      toast({
        title: t('error'),
        description: t('whatsappDisconnectError'),
        variant: 'destructive',
      })
    } finally {
      setDisconnecting(false)
    }
  }

  const isConnected = providerState.status === 'connected' || session?.status === 'connected'
  const phoneShown = providerState.phoneNumber || session?.phone_number || ''

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px] max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>{isConnected ? t('manageWhatsapp') : t('connectWhatsapp')}</DialogTitle>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto p-1">
          {/* Já conectado — independente do provider, mostra resumo + opção desconectar */}
          {isConnected ? (
            <div className="space-y-4">
              <div className="flex flex-col items-center gap-2 py-4">
                <div className="w-12 h-12 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center">
                  <LinkIcon className="w-6 h-6" />
                </div>
                <p className="text-sm font-medium">{t('whatsappConnectedSuccess')}</p>
                {phoneShown && <p className="text-xs text-muted-foreground">{phoneShown}</p>}
                {session?.provider === 'cloud_api' && (
                  <Badge variant="secondary">Cloud API (Meta)</Badge>
                )}
              </div>
            </div>
          ) : (
            // Nao conectado — 2 opcoes:
            //  1) WhatsApp Web (Baileys): parear com QR code, funciona hoje
            //  2) Cloud API (Meta): oficial, requer aprovacao da Meta
            <Tabs defaultValue="baileys" className="w-full">
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="baileys">
                  <span className="flex items-center gap-1.5">
                    WhatsApp Web
                    <Badge variant="secondary" className="text-[10px] h-4 px-1">Rápido</Badge>
                  </span>
                </TabsTrigger>
                <TabsTrigger value="cloud_api">Cloud API (Meta)</TabsTrigger>
              </TabsList>

              {/* Baileys (WhatsApp Web via QR) — padrao pra ativacao imediata */}
              <TabsContent value="baileys" className="space-y-3 pt-4">
                <div className="rounded-md border bg-muted/30 p-3 text-xs space-y-1">
                  <p className="font-medium">Conectar seu WhatsApp em 3 passos:</p>
                  <ol className="list-decimal pl-4 space-y-0.5 text-muted-foreground">
                    <li>Abra o WhatsApp no seu celular</li>
                    <li>Toque em <strong>Configurações → Aparelhos conectados → Conectar aparelho</strong></li>
                    <li>Aponte a câmera pro QR code abaixo</li>
                  </ol>
                </div>
                {providerState.status === 'pending_qr' && providerState.qrCode ? (
                  <div className="flex flex-col items-center gap-3 py-2">
                    <img
                      src={providerState.qrCode}
                      alt="QR Code WhatsApp"
                      className="w-60 h-60 border rounded"
                    />
                    <p className="text-xs text-muted-foreground text-center max-w-[300px]">
                      Aguardando leitura… assim que escanear, a conexão é automática.
                    </p>
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-2 py-8">
                    <div className="w-8 h-8 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin" />
                    <p className="text-xs text-muted-foreground">
                      {starting || providerState.status === 'idle'
                        ? 'Preparando o QR code…'
                        : 'Conectando ao WhatsApp…'}
                    </p>
                  </div>
                )}
                <div className="text-[11px] text-muted-foreground border-t pt-2">
                  <strong>Dica:</strong> mantenha o celular ligado com internet. Se cair, as
                  mensagens ficam pendentes no WhatsApp e chegam automaticamente quando
                  reconectar — nenhum histórico se perde (fica no banco do BRM).
                </div>
              </TabsContent>

              {/* Cloud API (Meta oficial — requer aprovacao) */}
              <TabsContent value="cloud_api" className="space-y-3 pt-4">
                <div className="rounded-md border bg-amber-50 border-amber-200 p-2 text-[11px] text-amber-900">
                  Requer aprovação da Meta (2-5 dias) + número comercial próprio.
                  Use enquanto isso a aba <strong>WhatsApp Web</strong> ao lado.
                </div>
                <CloudApiForm
                  onSaved={() => {
                    onSaved()
                  }}
                />
              </TabsContent>
            </Tabs>
          )}
        </div>

        <DialogFooter className="gap-2">
          {isConnected && (
            <Button
              variant="outline"
              onClick={handleDisconnect}
              disabled={disconnecting}
              className="text-red-600 hover:text-red-700"
            >
              {t('disconnect')}
            </Button>
          )}
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// Sub-form da Cloud API — coleta as 6 credenciais BYOK e chama /connect.
// ---------------------------------------------------------------------------

function CloudApiForm({ onSaved }: { onSaved: () => void }) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const [saving, setSaving] = useState(false)
  const [form, setForm] = useState({
    phone_number: '',
    display_name: '',
    phone_number_id: '',
    access_token: '',
    app_secret: '',
    verify_token: '',
    business_account_id: '',
  })

  // URL do webhook que o usuário deve colar no Meta Business Manager
  const webhookUrl = `${window.location.origin}/api/whatsapp/webhook`

  async function handleConnect() {
    if (!form.phone_number || !form.phone_number_id || !form.access_token || !form.app_secret || !form.verify_token) {
      toast({ title: t('error'), description: 'Preencha os campos obrigatórios (*)', variant: 'destructive' })
      return
    }
    try {
      setSaving(true)
      await api.whatsapp.cloudApiConnect({
        phone_number: form.phone_number.trim(),
        display_name: form.display_name.trim() || null,
        phone_number_id: form.phone_number_id.trim(),
        access_token: form.access_token.trim(),
        app_secret: form.app_secret.trim(),
        verify_token: form.verify_token.trim(),
        business_account_id: form.business_account_id.trim() || null,
      })
      toast({ title: t('success'), description: 'WhatsApp Cloud API conectado' })
      onSaved()
    } catch (error) {
      toast({
        title: t('error'),
        description: error instanceof Error ? error.message : 'Erro ao conectar',
        variant: 'destructive',
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-3">
      <div className="rounded-md border bg-muted/30 p-3 text-xs space-y-1">
        <p className="font-medium">Antes de conectar, configure o webhook na Meta:</p>
        <p>
          <span className="text-muted-foreground">URL do webhook:</span>{' '}
          <code className="bg-background px-1 py-0.5 rounded text-[11px]">{webhookUrl}</code>
        </p>
        <p>
          <span className="text-muted-foreground">Verify Token:</span> qualquer string que você escolher (cole abaixo
          também).
        </p>
        <p className="text-muted-foreground">
          Inscreva-se nos eventos: <code>messages</code>.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div>
          <Label className="text-xs">Telefone (E.164) *</Label>
          <Input
            placeholder="+554799887766"
            value={form.phone_number}
            onChange={(e) => setForm({ ...form, phone_number: e.target.value })}
          />
        </div>
        <div>
          <Label className="text-xs">Nome de exibição</Label>
          <Input
            placeholder="Imobiliária X"
            value={form.display_name}
            onChange={(e) => setForm({ ...form, display_name: e.target.value })}
          />
        </div>
      </div>

      <div>
        <Label className="text-xs">Phone Number ID *</Label>
        <Input
          placeholder="123456789012345"
          value={form.phone_number_id}
          onChange={(e) => setForm({ ...form, phone_number_id: e.target.value })}
        />
      </div>

      <div>
        <Label className="text-xs">Access Token (permanente) *</Label>
        <Textarea
          rows={3}
          placeholder="EAAG..."
          value={form.access_token}
          onChange={(e) => setForm({ ...form, access_token: e.target.value })}
          className="font-mono text-xs"
        />
      </div>

      <div>
        <Label className="text-xs">App Secret *</Label>
        <Input
          type="password"
          placeholder="********"
          value={form.app_secret}
          onChange={(e) => setForm({ ...form, app_secret: e.target.value })}
          className="font-mono text-xs"
        />
      </div>

      <div>
        <Label className="text-xs">Verify Token (mesma string usada no webhook) *</Label>
        <Input
          placeholder="meu_token_secreto_2026"
          value={form.verify_token}
          onChange={(e) => setForm({ ...form, verify_token: e.target.value })}
        />
      </div>

      <div>
        <Label className="text-xs">Business Account ID (opcional)</Label>
        <Input
          placeholder="123456789012345"
          value={form.business_account_id}
          onChange={(e) => setForm({ ...form, business_account_id: e.target.value })}
        />
      </div>

      <Button onClick={handleConnect} disabled={saving} className="w-full">
        {saving ? 'Conectando...' : 'Conectar Cloud API'}
      </Button>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Diálogo para iniciar uma conversa nova
// ---------------------------------------------------------------------------

interface NewConversationDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: (conversationId: number) => void
}

function NewConversationDialog({ open, onOpenChange, onCreated }: NewConversationDialogProps) {
  const { t } = useTranslation()
  const { toast } = useToast()

  const [contactPhone, setContactPhone] = useState("")
  const [contactName, setContactName] = useState("")
  const [message, setMessage] = useState("")
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open) {
      setContactPhone("")
      setContactName("")
      setMessage("")
    }
  }, [open])

  const handleStart = async () => {
    if (!contactPhone.trim()) {
      toast({ title: t("error"), description: t("phoneRequired"), variant: "destructive" })
      return
    }
    if (!message.trim()) {
      toast({ title: t("error"), description: t("messageRequired"), variant: "destructive" })
      return
    }
    try {
      setSaving(true)
      const result = await api.chat.startConversation({
        contact_phone: contactPhone.trim(),
        contact_name: contactName.trim() || null,
        message: message.trim(),
      })
      toast({ title: t("success"), description: t("chatStartedSuccess") })
      onCreated(result.conversation.id)
    } catch (error) {
      toast({
        title: t("error"),
        description: t("chatStartError"),
        variant: "destructive",
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[460px] max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>{t("newConversation")}</DialogTitle>
        </DialogHeader>
        <div className="flex-1 overflow-y-auto p-1 space-y-4">
          <div className="space-y-2">
            <Label htmlFor="contact_phone">
              {t("contactPhone")} <span className="text-red-500">*</span>
            </Label>
            <Input
              id="contact_phone"
              value={contactPhone}
              onChange={(e) => setContactPhone(e.target.value)}
              placeholder="+55 48 9 9999-9999"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="contact_name">{t("contactName")}</Label>
            <Input
              id="contact_name"
              value={contactName}
              onChange={(e) => setContactName(e.target.value)}
              placeholder={t("optional")}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="message">
              {t("firstMessage")} <span className="text-red-500">*</span>
            </Label>
            <Textarea
              id="message"
              rows={3}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder={t("typeAMessage")}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("cancel")}
          </Button>
          <Button onClick={handleStart} disabled={saving}>
            {saving ? t("saving") : t("start")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
