"use client"

import { useState, useEffect } from "react"
import { format } from "date-fns"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog"
import { ChevronDown, Trash2 } from "lucide-react"
import { api, type CalendarEvent, type CalendarEventStatus } from "@/lib/api-client"
import { useToast } from "@/hooks/use-toast"
import { useAuth } from "@/hooks/use-auth"
import { ColleagueAvailability } from "@/components/colleague-availability"

interface EventFormProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  eventId?: number | null
  initialDate?: Date | null
  onSaved: () => void
}

const COLOR_OPTIONS = [
  { value: "#3b82f6", label: "Azul" },
  { value: "#10b981", label: "Verde" },
  { value: "#f59e0b", label: "Âmbar" },
  { value: "#ef4444", label: "Vermelho" },
  { value: "#8b5cf6", label: "Roxo" },
  { value: "#ec4899", label: "Rosa" },
  { value: "#6b7280", label: "Cinza" },
]

const STATUS_OPTIONS: { value: CalendarEventStatus; label: string }[] = [
  { value: "scheduled", label: "Agendado" },
  { value: "completed", label: "Concluído" },
  { value: "cancelled", label: "Cancelado" },
]

const PRIVACY_OPTIONS = [
  { hide: false, label: "Nome do evento à vista", hint: "Eles veem o nome e o horário." },
  { hide: true, label: "Nome do evento oculto", hint: "Eles veem só “Ocupado” nesse horário." },
]

const toDateInput = (d: Date) => format(d, "yyyy-MM-dd")
const toTimeInput = (d: Date) => format(d, "HH:mm")
const toMinutes = (time: string) => {
  const [h, m] = time.split(":").map(Number)
  return h * 60 + m
}

/**
 * EventForm — cria/edita compromissos manuais (calendar_events).
 * Follow-ups NÃO passam por aqui — abrem no módulo Follow-ups.
 */
export function EventForm({ open, onOpenChange, eventId, initialDate, onSaved }: EventFormProps) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const [loading, setLoading] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const [title, setTitle] = useState("")
  const [description, setDescription] = useState("")
  const [location, setLocation] = useState("")
  const [date, setDate] = useState("")
  const [endDate, setEndDate] = useState("")
  const [startTime, setStartTime] = useState("")
  const [endTime, setEndTime] = useState("")
  /** null = compromisso anterior a esta escolha; vale até o dono escolher. */
  const [hideTitle, setHideTitle] = useState<boolean | null>(false)
  const [ownerId, setOwnerId] = useState<number | null>(null)
  const [showMore, setShowMore] = useState(false)
  const { user } = useAuth()
  const [allDay, setAllDay] = useState(false)
  const [color, setColor] = useState("#3b82f6")
  const [status, setStatus] = useState<CalendarEventStatus>("scheduled")

  // Reset/preencher ao abrir
  useEffect(() => {
    if (!open) return

    if (eventId) {
      // Editando: carrega do backend
      setLoading(true)
      api.calendar
        .getEvent(eventId)
        .then(({ data }) => {
          setTitle(data.title || "")
          setDescription(data.description || "")
          setLocation(data.location || "")
          const start = new Date(data.start_at)
          // Sem hora final gravada: sugere 1h
          const end = data.end_at ? new Date(data.end_at) : new Date(start.getTime() + 60 * 60 * 1000)
          setDate(toDateInput(start))
          setStartTime(toTimeInput(start))
          setEndDate(toDateInput(end))
          setEndTime(toTimeInput(end))
          setHideTitle(data.hide_title ?? null)
          setOwnerId(data.user_id)
          setShowMore(
            !!data.all_day || !!data.location || !!data.description ||
            data.status !== "scheduled" || toDateInput(end) !== toDateInput(start)
          )
          setAllDay(!!data.all_day)
          setColor(data.color || "#3b82f6")
          setStatus(data.status || "scheduled")
        })
        .catch((err) => {
          toast({
            title: t("error"),
            description: err instanceof Error ? err.message : "Erro ao carregar compromisso",
            variant: "destructive",
          })
          onOpenChange(false)
        })
        .finally(() => setLoading(false))
    } else {
      // Novo: default 09:00 no dia clicado (ou hoje) + 1h de duração
      const base = initialDate ? new Date(initialDate) : new Date()
      base.setHours(9, 0, 0, 0)
      const end = new Date(base)
      end.setHours(base.getHours() + 1)
      setTitle("")
      setDescription("")
      setLocation("")
      setDate(toDateInput(base))
      setEndDate(toDateInput(end))
      setStartTime(toTimeInput(base))
      setEndTime(toTimeInput(end))
      setHideTitle(false)
      setOwnerId(null)
      setShowMore(false)
      setAllDay(false)
      setColor("#3b82f6")
      setStatus("scheduled")
    }
  }, [open, eventId, initialDate, toast, t, onOpenChange])

  // "Termina em" acompanha a data, a menos que o compromisso atravesse dias
  const changeDate = (next: string) => {
    if (endDate === date || endDate < next) setEndDate(next)
    setDate(next)
  }

  const lastDate = endDate || date
  const invalidTime = allDay
    ? lastDate < date
    : !startTime || !endTime || `${lastDate}T${endTime}` <= `${date}T${startTime}`
  const selection = invalidTime
    ? null
    : allDay
      ? { start: 0, end: 24 * 60 }
      : { start: toMinutes(startTime), end: lastDate > date ? 24 * 60 : toMinutes(endTime) }
  /** Admin editando compromisso de outra pessoa não decide a privacidade dela. */
  const canChoosePrivacy = ownerId === null || ownerId === Number(user?.id)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!title.trim()) {
      toast({ title: "Título obrigatório", variant: "destructive" })
      return
    }
    if (!date || invalidTime) {
      toast({ title: "Confira a data e o horário", variant: "destructive" })
      return
    }

    setLoading(true)
    try {
      // CRITICAL: enviar o datetime-local RAW (sem toISOString) pra evitar o
      // offset de +3h. Fluxo pretendido:
      //   input "10:00" -> payload "2026-10-23T10:00:00" (naive, sem Z) ->
      //   backend grava literal como TIMESTAMP -> getAgenda retorna
      //   "2026-10-23 10:00:00" via ::text -> parseISO no frontend le como
      //   local -> format "HH:mm" exibe 10:00.
      // Antes: new Date(startAt).toISOString() convertia 10:00 SP pra
      // 13:00 UTC, backend gravava literal 13:00, UI mostrava 13:00 (+3h).
      const payload: Partial<CalendarEvent> = {
        title: title.trim(),
        // null limpa o campo ao editar
        description: description.trim() || null,
        location: location.trim() || null,
        start_at: `${date}T${allDay ? "00:00" : startTime.slice(0, 5)}:00`,
        end_at: `${lastDate}T${allDay ? "23:59" : endTime.slice(0, 5)}:00`,
        all_day: allDay,
        color,
        status,
      }
      if (canChoosePrivacy && hideTitle !== null) payload.hide_title = hideTitle

      if (eventId) {
        await api.calendar.updateEvent(eventId, payload)
        toast({ title: "Compromisso atualizado" })
      } else {
        await api.calendar.createEvent(payload)
        toast({ title: "Compromisso criado" })
      }
      onSaved()
    } catch (err) {
      toast({
        title: t("error"),
        description: err instanceof Error ? err.message : "Erro ao salvar",
        variant: "destructive",
      })
    } finally {
      setLoading(false)
    }
  }

  const handleDelete = async () => {
    if (!eventId) return
    if (!confirm("Excluir este compromisso?")) return
    setDeleting(true)
    try {
      await api.calendar.deleteEvent(eventId)
      toast({ title: "Compromisso excluído" })
      onSaved()
    } catch (err) {
      toast({
        title: t("error"),
        description: err instanceof Error ? err.message : "Erro ao excluir",
        variant: "destructive",
      })
    } finally {
      setDeleting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[560px] max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>{eventId ? "Editar compromisso" : "Novo compromisso"}</DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex-1 flex flex-col min-h-0 space-y-4">
          <div className="flex-1 overflow-y-auto p-1 space-y-4">
            <div className="space-y-2">
              <Label htmlFor="event-title">Nome do evento *</Label>
              <Input
                id="event-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ex.: Visita ao Residencial Mar Azul"
                maxLength={255}
                required
              />
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div className="col-span-2 space-y-2 sm:col-span-1">
                <Label htmlFor="event-date">Data *</Label>
                <Input id="event-date" type="date" value={date} onChange={(e) => changeDate(e.target.value)} required />
              </div>
              {!allDay && (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="start-time">Início *</Label>
                    <Input id="start-time" type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} required />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="end-time">Término *</Label>
                    <Input id="end-time" type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} required />
                  </div>
                </>
              )}
            </div>
            {invalidTime && (
              <p role="alert" className="text-sm text-amber-700">O término precisa ser depois do início.</p>
            )}

            <ColleagueAvailability date={date} selection={selection} />

            {canChoosePrivacy && (
              <fieldset className="space-y-2">
                <legend className="mb-2 text-sm font-medium">O que os demais usuários da empresa veem</legend>
                {PRIVACY_OPTIONS.map((opt) => (
                  <label key={String(opt.hide)} className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm">
                    <input
                      type="radio"
                      name="event-privacy"
                      checked={hideTitle === opt.hide}
                      onChange={() => setHideTitle(opt.hide)}
                      className="mt-0.5 shrink-0 accent-[#0c343c]"
                    />
                    <span>
                      <span className="block font-medium">{opt.label}</span>
                      <span className="block text-muted-foreground">{opt.hint}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            )}

            <button
              type="button"
              aria-expanded={showMore}
              onClick={() => setShowMore(!showMore)}
              className="flex items-center gap-1.5 rounded text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ChevronDown className={`h-4 w-4 ${showMore ? "rotate-180" : ""}`} />
              Mais opções
            </button>

            {showMore && (
              <>
            <div className="flex items-center space-x-2">
              <Switch id="all-day" checked={allDay} onCheckedChange={setAllDay} />
              <Label htmlFor="all-day" className="cursor-pointer">Dia todo</Label>
            </div>

            <div className="space-y-2">
              <Label htmlFor="end-date">Termina em</Label>
              <Input id="end-date" type="date" value={endDate} min={date} onChange={(e) => setEndDate(e.target.value)} />
            </div>

            <div className="space-y-2">
              <Label htmlFor="location">Local</Label>
              <Input
                id="location"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="Ex.: Escritório, Zoom, endereço do imóvel"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="description">Descrição</Label>
              <Textarea
                id="description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={3}
                placeholder="Detalhes do compromisso"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="color">Cor</Label>
                <Select value={color} onValueChange={setColor}>
                  <SelectTrigger id="color">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {COLOR_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        <div className="flex items-center gap-2">
                          <span
                            className="inline-block w-3 h-3 rounded-full"
                            style={{ backgroundColor: opt.value }}
                          />
                          {opt.label}
                        </div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="status">Status</Label>
                <Select value={status} onValueChange={(v) => setStatus(v as CalendarEventStatus)}>
                  <SelectTrigger id="status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {STATUS_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
              </>
            )}
          </div>

          <DialogFooter className="flex-col-reverse sm:flex-row sm:justify-between gap-2">
            <div>
              {eventId && (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={handleDelete}
                  disabled={deleting || loading}
                >
                  <Trash2 className="w-4 h-4 mr-2" />
                  Excluir
                </Button>
              )}
            </div>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={loading}
              >
                {t("cancel")}
              </Button>
              <Button type="submit" disabled={loading || invalidTime}>
                {loading ? t("saving") || "Salvando..." : eventId ? t("save") || "Salvar" : "Salvar compromisso"}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
