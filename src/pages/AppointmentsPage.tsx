import { useState, useEffect, useCallback } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { TableScrollBar } from "@/components/table-scroll-bar"
import { NewRecordMenu } from "@/components/new-record-menu"
import { Badge } from "@/components/ui/badge"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { ArrowLeft, Plus, Pencil, Trash2, Search, Clock, User, HeadphonesIcon, Mic } from "lucide-react"
import { api, type Appointment } from "@/lib/api-client"
import { AppointmentForm } from "@/components/forms/appointment-form"
import { useToast } from "@/hooks/use-toast"
import { ReactiveDateTime } from "@/components/reactive-datetime"

export default function AppointmentsPage() {
  const { t } = useTranslation()
  const [searchParams, setSearchParams] = useSearchParams()
  const [appointments, setAppointments] = useState<Appointment[]>([])
  const [loading, setLoading] = useState(true)
  const [formLoading, setFormLoading] = useState(false)
  const [searchTerm, setSearchTerm] = useState("")
  const [typeFilter, setTypeFilter] = useState("Todos")
  const [sortBy, setSortBy] = useState("")
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("asc")
  
  const [isFormOpen, setIsFormOpen] = useState(false)
  const [editingAppointment, setEditingAppointment] = useState<Appointment | undefined>()
  // Pre-seleciona tipo do atendimento quando o usuario chega via
  // submenu "Registrar" da HomePage (?new=true&type=schedule|visit).
  const [defaultType, setDefaultType] = useState<"chat" | "call" | "in_person" | "visit" | "schedule" | undefined>(undefined)

  const { toast } = useToast()

  // Check for auto-open dialog from FAB
  useEffect(() => {
    if (searchParams.get('new') === 'true') {
      const rawType = searchParams.get('type')
      const validTypes = ['chat', 'call', 'in_person', 'visit', 'schedule'] as const
      const dType = validTypes.includes(rawType as any) ? (rawType as typeof validTypes[number]) : undefined
      setDefaultType(dType)
      setIsFormOpen(true)
      setEditingAppointment(undefined)
      // Remove the query parameters after opening
      const newParams = new URLSearchParams(searchParams)
      newParams.delete('new')
      newParams.delete('type')
      setSearchParams(newParams, { replace: true })
    }
  }, [searchParams, setSearchParams])

  const fetchAppointments = useCallback(async () => {
    try {
      setLoading(true)
      const filters: any = {}
      
      if (searchTerm) filters.search = searchTerm
      if (typeFilter && typeFilter !== "Todos") filters.type = typeFilter
      if (sortBy) {
        filters.sortBy = sortBy
        filters.sortOrder = sortOrder
      }
      
      const result = await api.appointments.getAll(filters)
      setAppointments(result.data)
    } catch (error) {
      toast({
        title: t('error'),
        description: t('serviceLoadError'),
        variant: "destructive",
      })
    } finally {
      setLoading(false)
    }
  }, [searchTerm, typeFilter, sortBy, sortOrder, toast, t])

  useEffect(() => {
    fetchAppointments()
  }, [fetchAppointments])

  const handleCreate = async (data: Omit<Appointment, "id">, followUpData?: { next_action: string; next_action_date: string }) => {
    let stage: 'appointment' | 'follow_up' = 'appointment'
    try {
      setFormLoading(true)
      const createdAppointment = await api.appointments.create(data)

      // If follow-up data is provided, create the follow-up.
      // O backend exige client_name desde o refactor que tornou os follow-ups
      // independentes de appointment_id — reaproveitamos o cliente do atendimento.
      if (followUpData && createdAppointment.id) {
        stage = 'follow_up'
        await api.followUps.create({
          appointment_id: createdAppointment.id,
          client_name: data.client,
          next_action: followUpData.next_action,
          next_action_date: followUpData.next_action_date,
          completed: false,
        })
      }

      toast({
        title: t('success'),
        description: followUpData
          ? t('serviceAndFollowUpCreatedSuccess')
          : t('serviceCreatedSuccess'),
      })
      setIsFormOpen(false)
      fetchAppointments()
    } catch (error) {
      // Log no console pra debug + mostra a mensagem real do backend no toast
      console.error(`Falha ao criar ${stage}:`, error)
      const backendMessage = error instanceof Error ? error.message : ''
      toast({
        title: t('error'),
        description: backendMessage
          ? `[${stage}] ${backendMessage}`
          : t('serviceCreateError'),
        variant: 'destructive',
      })
    } finally {
      setFormLoading(false)
    }
  }

  const handleUpdate = async (data: Partial<Appointment>, followUpData?: { next_action: string; next_action_date: string }) => {
    if (!editingAppointment) return

    try {
      setFormLoading(true)
      await api.appointments.update(editingAppointment.id, data)
      toast({
        title: t('success'),
        description: t('serviceUpdatedSuccess'),
      })
      setIsFormOpen(false)
      setEditingAppointment(undefined)
      fetchAppointments()
    } catch (error) {
      toast({
        title: t('error'),
        description: t('serviceUpdateError'),
        variant: "destructive",
      })
    } finally {
      setFormLoading(false)
    }
  }

  const handleDelete = async (id: number) => {
    if (!confirm(t('confirmDeleteService'))) return

    try {
      await api.appointments.delete(id)
      toast({
        title: t('success'),
        description: t('serviceDeletedSuccess'),
      })
      fetchAppointments()
    } catch (error) {
      toast({
        title: t('error'),
        description: t('serviceDeleteError'),
        variant: "destructive",
      })
    }
  }

  const handleSort = (field: string) => {
    if (sortBy === field) {
      setSortOrder(sortOrder === "asc" ? "desc" : "asc")
    } else {
      setSortBy(field)
      setSortOrder("asc")
    }
  }

  const getTipoBadgeVariant = (tipo: string) => {
    switch (tipo) {
      case "chat":
        return "destructive"
      case "call":
        return "default"
      case "in_person":
        return "secondary"
      case "visit":
        return "outline"
      case "schedule":
        return "default"
      default:
        return "outline"
    }
  }

  // Translate appointment types
  const getAppointmentTypeTranslation = (type: string) => {
    switch (type) {
      case 'chat':
        return t('chatType')
      case 'call':
        return t('callType')
      case 'in_person':
        return t('inPersonType')
      case 'visit':
        return t('visitType')
      case 'schedule':
        return t('scheduleType')
      default:
        return type
    }
  }

  return (
    <div className="min-h-screen bg-background">
      <header className="bg-card shadow-sm border-b">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-16">
            <Button variant="outline" size="sm" asChild>
              <Link to="/dashboard">
                <ArrowLeft className="w-4 h-4 mr-2" />
                {t('backButton')}
              </Link>
            </Button>
            <Button onClick={() => setIsFormOpen(true)}>
              <Plus className="w-4 h-4 mr-2" />
              {t('newService')}
            </Button>
          </div>
        </div>
      </header>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <HeadphonesIcon className="w-5 h-5" />
              {t('servicesTitle')}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-col sm:flex-row gap-4">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder={t('searchServices')}
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="pl-9"
                />
              </div>
              <Select value={typeFilter} onValueChange={setTypeFilter}>
                <SelectTrigger className="w-full sm:w-40">
                  <SelectValue placeholder={t('type')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="Todos">{t('allTypes')}</SelectItem>
                  <SelectItem value="chat">{t('chatType')}</SelectItem>
                  <SelectItem value="call">{t('callType')}</SelectItem>
                  <SelectItem value="in_person">{t('inPersonType')}</SelectItem>
                  <SelectItem value="visit">{t('visitType')}</SelectItem>
                  <SelectItem value="schedule">{t('scheduleType')}</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {loading ? (
              <div className="text-center py-8">{t('loadingServices')}</div>
            ) : (
              <>
                <TableScrollBar />
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead 
                        className="cursor-pointer" 
                        onClick={() => handleSort("client")}
                      >
                        {t('client')} {sortBy === "client" && (sortOrder === "asc" ? "↑" : "↓")}
                      </TableHead>
                      <TableHead>{t('type')}</TableHead>
                      <TableHead>{t('product')}</TableHead>
                      <TableHead>{t('answeredStatus')}</TableHead>
                      <TableHead 
                        className="cursor-pointer" 
                        onClick={() => handleSort("scheduled_datetime")}
                      >
                        {t('dateTime')} {sortBy === "scheduled_datetime" && (sortOrder === "asc" ? "↑" : "↓")}
                      </TableHead>
                      <TableHead>{t('description')}</TableHead>
                      <TableHead className="text-right">{t('actions')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {appointments.map((appointment) => (
                      <TableRow 
                        key={appointment.id}
                        className="cursor-pointer hover:bg-muted/50"
                        onClick={() => {
                          setEditingAppointment(appointment)
                          setIsFormOpen(true)
                        }}
                      >
                        <TableCell className="font-medium">
                          <div className="flex items-center gap-2">
                            <User className="h-4 w-4 text-muted-foreground" />
                            {appointment.client}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge variant={getTipoBadgeVariant(appointment.type)}>
                            {getAppointmentTypeTranslation(appointment.type)}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          {appointment.property_name ? (
                            <span className="text-sm text-muted-foreground truncate max-w-32 block">
                              {appointment.property_name}
                            </span>
                          ) : (
                            "-"
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge 
                            variant={appointment.answered ? "default" : "destructive"}
                            className={appointment.answered ? "bg-green-600 hover:bg-green-700" : ""}
                          >
                            {appointment.answered ? t('answered') : t('notAnswered')}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <Clock className="h-4 w-4 text-muted-foreground" />
                            <ReactiveDateTime 
                              value={appointment.scheduled_datetime}
                              type="datetime"
                            />
                          </div>
                        </TableCell>
                        <TableCell>
                          {appointment.description ? (
                            <span className="text-sm text-muted-foreground truncate max-w-32 block">
                              {appointment.description}
                            </span>
                          ) : (
                            "-"
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-2">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={(e) => {
                                e.stopPropagation()
                                setEditingAppointment(appointment)
                                setIsFormOpen(true)
                              }}
                            >
                              <Pencil className="w-4 h-4" />
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={(e) => {
                                e.stopPropagation()
                                handleDelete(appointment.id)
                              }}
                              className="text-red-600 hover:text-red-700"
                            >
                              <Trash2 className="w-4 h-4" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                    {appointments.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={7} className="text-center py-8 text-muted-foreground">
                          {t('noServicesFound')}
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <AppointmentForm
        appointment={editingAppointment}
        open={isFormOpen}
        onOpenChange={(open) => {
          setIsFormOpen(open)
          if (!open) {
            setEditingAppointment(undefined)
            setDefaultType(undefined)
          }
        }}
        onSubmit={editingAppointment ? handleUpdate : handleCreate}
        loading={formLoading}
        defaultType={defaultType}
      />

      {/* FAB de microfone: agora abre o mesmo AppointmentForm (que já tem o
          gravador embutido no topo). Assim o fluxo é único — sem modal duplicado. */}
      <button
        type="button"
        onClick={() => {
          setEditingAppointment(undefined)
          setIsFormOpen(true)
        }}
        aria-label="Gravar atendimento por áudio"
        className="fixed bottom-48 right-5 z-30 h-14 w-14 rounded-full bg-red-600 text-white shadow-lg hover:bg-red-700 focus-visible:ring-2 focus-visible:ring-red-400 focus-visible:ring-offset-2 flex items-center justify-center transition-colors sm:right-4 sm:h-16 sm:w-16"
      >
        <Mic className="w-6 h-6 sm:w-7 sm:h-7" />
      </button>

      <div className="fixed bottom-32 right-6 z-30">
        <NewRecordMenu />
      </div>
    </div>
  )
}
