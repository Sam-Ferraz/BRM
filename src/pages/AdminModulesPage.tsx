import { useCallback, useEffect, useState } from "react"
import { Link, Navigate } from "react-router-dom"
import { ArrowLeft, Plus, Package, Pencil, Trash2, Check, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useToast } from "@/hooks/use-toast"
import { useAuth } from "@/hooks/use-auth"
import { api, type Module, type ModulePayload } from "@/lib/api-client"

/**
 * AdminModulesPage — gestao do catalogo de modulos vendaveis.
 *
 * Fluxo:
 *   1. Admin edita precos e descricoes aqui
 *   2. LP consome via api.modules.publicList() (so os active)
 *   3. Visitante marca checkboxes na LP, preco atualiza client-side
 *   4. Backend ativa os modulos escolhidos quando a conta e criada
 */

const emptyPayload = (): ModulePayload => ({
  slug: '',
  name: '',
  description: null,
  price_cents: 0,
  is_base: false,
  active: true,
  display_order: 0,
})

function formatBRL(cents: number): string {
  return `R$ ${(cents / 100).toFixed(2).replace('.', ',')}`
}

export default function AdminModulesPage() {
  const { user: currentUser } = useAuth()
  const { toast } = useToast()
  const [modules, setModules] = useState<Module[]>([])
  const [loading, setLoading] = useState(true)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [payload, setPayload] = useState<ModulePayload>(emptyPayload())
  const [saving, setSaving] = useState(false)
  // Edicao inline de preco: {id -> valor em reais string}
  const [priceEdits, setPriceEdits] = useState<Record<number, string>>({})

  const loadAll = useCallback(async () => {
    setLoading(true)
    try {
      const res = await api.modules.list()
      setModules(res.data)
    } catch (err) {
      toast({
        title: 'Erro ao carregar',
        description: err instanceof Error ? err.message : 'Sem permissao ou falha na API',
        variant: 'destructive',
      })
    } finally {
      setLoading(false)
    }
  }, [toast])

  useEffect(() => {
    loadAll()
  }, [loadAll])

  // Gate super-admin
  if (currentUser && (currentUser.account_id !== 1 || currentUser.role !== 'admin')) {
    return <Navigate to="/dashboard" replace />
  }

  const openCreate = () => {
    setEditingId(null)
    setPayload(emptyPayload())
    setDialogOpen(true)
  }

  const openEdit = (m: Module) => {
    setEditingId(m.id)
    setPayload({
      slug: m.slug,
      name: m.name,
      description: m.description,
      price_cents: m.price_cents,
      is_base: m.is_base,
      active: m.active,
      display_order: m.display_order,
    })
    setDialogOpen(true)
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      if (editingId) {
        await api.modules.update(editingId, payload)
      } else {
        await api.modules.create(payload)
      }
      toast({ title: editingId ? 'Modulo atualizado' : 'Modulo criado' })
      setDialogOpen(false)
      loadAll()
    } catch (err) {
      toast({
        title: 'Erro',
        description: err instanceof Error ? err.message : 'Falha ao salvar',
        variant: 'destructive',
      })
    } finally {
      setSaving(false)
    }
  }

  const handleToggleActive = async (m: Module) => {
    try {
      await api.modules.update(m.id, { active: !m.active })
      loadAll()
    } catch (err) {
      toast({ title: 'Erro', description: String(err), variant: 'destructive' })
    }
  }

  const handleDelete = async (m: Module) => {
    if (!confirm(`Excluir modulo "${m.name}"? Essa acao e permanente.`)) return
    try {
      await api.modules.delete(m.id)
      toast({ title: 'Modulo excluido' })
      loadAll()
    } catch (err) {
      toast({ title: 'Erro', description: String(err), variant: 'destructive' })
    }
  }

  // Edicao inline do preco: digita em reais, salva em centavos
  const startPriceEdit = (m: Module) => {
    setPriceEdits({ ...priceEdits, [m.id]: (m.price_cents / 100).toFixed(2) })
  }

  const savePriceEdit = async (m: Module) => {
    const raw = priceEdits[m.id]
    if (raw === undefined) return
    const normalized = raw.replace(',', '.').trim()
    const reais = Number(normalized)
    if (Number.isNaN(reais) || reais < 0) {
      toast({ title: 'Preco invalido', description: 'Use formato 99.00', variant: 'destructive' })
      return
    }
    try {
      await api.modules.update(m.id, { price_cents: Math.round(reais * 100) })
      const next = { ...priceEdits }
      delete next[m.id]
      setPriceEdits(next)
      loadAll()
    } catch (err) {
      toast({ title: 'Erro', description: String(err), variant: 'destructive' })
    }
  }

  const cancelPriceEdit = (m: Module) => {
    const next = { ...priceEdits }
    delete next[m.id]
    setPriceEdits(next)
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50">
      <div className="container mx-auto px-4 py-6 max-w-6xl">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <Link to="/dashboard">
              <Button variant="ghost" size="sm">
                <ArrowLeft className="w-4 h-4 mr-1" />
                Voltar
              </Button>
            </Link>
            <div>
              <h1 className="text-2xl font-bold flex items-center gap-2">
                <Package className="w-6 h-6" />
                Catalogo de modulos
              </h1>
              <p className="text-sm text-muted-foreground">
                Modulos oferecidos na LP. Precos editaveis inline — altere direto na coluna "Preco/mes".
              </p>
            </div>
          </div>
          <Button onClick={openCreate}>
            <Plus className="w-4 h-4 mr-1" />
            Novo modulo
          </Button>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Modulos ({modules.length})</CardTitle>
          </CardHeader>
          <CardContent>
            {loading ? (
              <div className="text-center py-8 text-sm text-muted-foreground">Carregando...</div>
            ) : modules.length === 0 ? (
              <div className="text-center py-12 border-2 border-dashed rounded-lg">
                <p className="text-sm text-muted-foreground">Nenhum modulo cadastrado.</p>
                <Button variant="outline" size="sm" className="mt-3" onClick={openCreate}>
                  <Plus className="w-4 h-4 mr-1" />
                  Criar o primeiro
                </Button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-muted/30">
                      <th className="text-left p-2 font-semibold">Slug / Nome</th>
                      <th className="text-left p-2 font-semibold">Descricao</th>
                      <th className="text-left p-2 font-semibold w-36">Preco/mes</th>
                      <th className="text-center p-2 font-semibold w-20">Base</th>
                      <th className="text-center p-2 font-semibold w-20">Ativo</th>
                      <th className="text-center p-2 font-semibold w-20">Ordem</th>
                      <th className="text-right p-2 font-semibold w-32">Acoes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {modules.map((m) => {
                      const editingPrice = priceEdits[m.id] !== undefined
                      return (
                        <tr key={m.id} className="border-b hover:bg-muted/20">
                          <td className="p-2">
                            <div className="font-medium">{m.name}</div>
                            <code className="text-xs text-muted-foreground">{m.slug}</code>
                          </td>
                          <td className="p-2 text-muted-foreground max-w-md truncate" title={m.description || ''}>
                            {m.description || '—'}
                          </td>
                          <td className="p-2">
                            {editingPrice ? (
                              <div className="flex items-center gap-1">
                                <Input
                                  type="text"
                                  value={priceEdits[m.id]}
                                  onChange={(e) => setPriceEdits({ ...priceEdits, [m.id]: e.target.value })}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') savePriceEdit(m)
                                    if (e.key === 'Escape') cancelPriceEdit(m)
                                  }}
                                  className="h-8 w-24"
                                  autoFocus
                                />
                                <Button size="sm" variant="ghost" className="h-7 w-7 p-0" onClick={() => savePriceEdit(m)}>
                                  <Check className="w-4 h-4 text-green-600" />
                                </Button>
                                <Button size="sm" variant="ghost" className="h-7 w-7 p-0" onClick={() => cancelPriceEdit(m)}>
                                  <X className="w-4 h-4 text-slate-500" />
                                </Button>
                              </div>
                            ) : (
                              <button
                                className="font-mono hover:bg-muted px-2 py-1 rounded cursor-pointer text-left"
                                onClick={() => startPriceEdit(m)}
                                title="Clique pra editar"
                              >
                                {formatBRL(m.price_cents)}
                              </button>
                            )}
                          </td>
                          <td className="p-2 text-center">
                            {m.is_base ? <Badge variant="secondary">Base</Badge> : <span className="text-muted-foreground">—</span>}
                          </td>
                          <td className="p-2 text-center">
                            <Switch checked={m.active} onCheckedChange={() => handleToggleActive(m)} />
                          </td>
                          <td className="p-2 text-center">{m.display_order}</td>
                          <td className="p-2 text-right">
                            <Button variant="ghost" size="sm" onClick={() => openEdit(m)}>
                              <Pencil className="w-4 h-4" />
                            </Button>
                            <Button variant="ghost" size="sm" onClick={() => handleDelete(m)}>
                              <Trash2 className="w-4 h-4 text-red-600" />
                            </Button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-[520px] max-h-[90vh] flex flex-col">
          <DialogHeader>
            <DialogTitle>{editingId ? 'Editar modulo' : 'Novo modulo'}</DialogTitle>
          </DialogHeader>
          <div className="flex-1 overflow-y-auto p-1 space-y-4">
            {!editingId && (
              <div className="space-y-2">
                <Label htmlFor="slug">Slug (identificador tecnico) *</Label>
                <Input
                  id="slug"
                  value={payload.slug}
                  onChange={(e) => setPayload({ ...payload, slug: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '') })}
                  placeholder="whatsapp_premium"
                />
                <p className="text-xs text-muted-foreground">Apenas minusculas, numeros e underscore. Nao pode mudar depois.</p>
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="name">Nome exibido *</Label>
              <Input
                id="name"
                value={payload.name}
                onChange={(e) => setPayload({ ...payload, name: e.target.value })}
                placeholder="Chat WhatsApp Premium"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="description">Descricao (aparece na LP)</Label>
              <Textarea
                id="description"
                value={payload.description || ''}
                onChange={(e) => setPayload({ ...payload, description: e.target.value || null })}
                rows={3}
                placeholder="Breve descricao do que esse modulo entrega..."
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="price">Preco mensal (R$)</Label>
                <Input
                  id="price"
                  type="number"
                  step="0.01"
                  min="0"
                  value={(payload.price_cents / 100).toFixed(2)}
                  onChange={(e) => {
                    const reais = Number(e.target.value)
                    setPayload({ ...payload, price_cents: Math.round(reais * 100) })
                  }}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="order">Ordem</Label>
                <Input
                  id="order"
                  type="number"
                  value={payload.display_order}
                  onChange={(e) => setPayload({ ...payload, display_order: Number(e.target.value) })}
                />
              </div>
            </div>
            <div className="flex items-center gap-4">
              <div className="flex items-center gap-2">
                <Switch
                  id="is_base"
                  checked={payload.is_base}
                  onCheckedChange={(v) => setPayload({ ...payload, is_base: v })}
                />
                <Label htmlFor="is_base" className="cursor-pointer">Pacote base</Label>
              </div>
              <div className="flex items-center gap-2">
                <Switch
                  id="active"
                  checked={payload.active}
                  onCheckedChange={(v) => setPayload({ ...payload, active: v })}
                />
                <Label htmlFor="active" className="cursor-pointer">Ativo</Label>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>Cancelar</Button>
            <Button onClick={handleSave} disabled={saving}>
              {saving ? 'Salvando...' : 'Salvar'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
