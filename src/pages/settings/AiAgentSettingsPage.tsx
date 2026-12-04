import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Switch } from "@/components/ui/switch"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { ArrowLeft, Bot, CheckCircle2, Loader2 } from "lucide-react"
import { api, type AiAgentConfig } from "@/lib/api-client"
import { useToast } from "@/hooks/use-toast"

/**
 * Configuracao do agente IA de Pre-Atendimento.
 *
 * Estados:
 *   - loading: buscando config inicial
 *   - null: modulo nao bootstrapado (botao "Ativar" dispara bootstrap)
 *   - config: form editavel (prompt, horario, modelo, temperatura)
 *
 * Ao salvar cada campo entra em dirty — botao "Salvar alteracoes"
 * roda PATCH com apenas o diff. Toggle enabled e separado (post /toggle).
 */
export default function AiAgentSettingsPage() {
  const { toast } = useToast()
  const [config, setConfig] = useState<AiAgentConfig | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [bootstrapping, setBootstrapping] = useState(false)

  // Dirty-tracking: so envia os campos que o usuario tocou.
  const [draft, setDraft] = useState<Partial<AiAgentConfig>>({})

  useEffect(() => {
    api.aiAgentConfig
      .get()
      .then(({ data }) => setConfig(data))
      .catch((err) => {
        console.error('Falha ao buscar config IA:', err)
        toast({ title: 'Erro ao carregar', description: String(err), variant: 'destructive' })
      })
      .finally(() => setLoading(false))
  }, [toast])

  const handleBootstrap = async () => {
    try {
      setBootstrapping(true)
      const { data } = await api.aiAgentConfig.bootstrap()
      setConfig(data)
      toast({ title: 'Agente criado', description: 'Agora configure o prompt e ative quando estiver pronto.' })
    } catch (err) {
      toast({ title: 'Erro', description: err instanceof Error ? err.message : 'Falha no bootstrap', variant: 'destructive' })
    } finally {
      setBootstrapping(false)
    }
  }

  const handleToggle = async (enabled: boolean) => {
    if (!config) return
    try {
      await api.aiAgentConfig.toggle(enabled)
      setConfig({ ...config, enabled })
      toast({ title: enabled ? 'IA ativada' : 'IA pausada' })
    } catch (err) {
      toast({ title: 'Erro', description: String(err), variant: 'destructive' })
    }
  }

  const handleSave = async () => {
    if (!config || Object.keys(draft).length === 0) return
    try {
      setSaving(true)
      const { data } = await api.aiAgentConfig.update(draft)
      setConfig(data)
      setDraft({})
      toast({ title: 'Salvo' })
    } catch (err) {
      toast({ title: 'Erro ao salvar', description: err instanceof Error ? err.message : String(err), variant: 'destructive' })
    } finally {
      setSaving(false)
    }
  }

  const field = <K extends keyof AiAgentConfig>(key: K): AiAgentConfig[K] | undefined => {
    const v = draft[key]
    if (v !== undefined) return v as AiAgentConfig[K]
    return config?.[key]
  }

  const setField = <K extends keyof AiAgentConfig>(key: K, value: AiAgentConfig[K]) =>
    setDraft((d) => ({ ...d, [key]: value }))

  if (loading) {
    return (
      <div className="flex items-center justify-center p-12">
        <Loader2 className="h-6 w-6 animate-spin" />
      </div>
    )
  }

  return (
    <div className="max-w-4xl mx-auto p-6 space-y-6">
      <div className="flex items-center gap-3">
        <Link to="/configuracoes">
          <Button variant="ghost" size="sm">
            <ArrowLeft className="h-4 w-4 mr-1" /> Voltar
          </Button>
        </Link>
        <Bot className="h-6 w-6 text-primary" />
        <h1 className="text-2xl font-semibold">IA de Pré-Atendimento</h1>
      </div>

      {!config && (
        <Card>
          <CardHeader>
            <CardTitle>Módulo não ativado</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">
              O módulo de IA de Pré-Atendimento está disponível mas ainda não foi inicializado para esta conta.
              Clique abaixo pra criar o agente virtual e começar a configurar.
            </p>
            <Button onClick={handleBootstrap} disabled={bootstrapping}>
              {bootstrapping ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null}
              Ativar módulo
            </Button>
          </CardContent>
        </Card>
      )}

      {config && (
        <>
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <div>
                <CardTitle className="flex items-center gap-2">
                  Status
                  {config.enabled && <CheckCircle2 className="h-4 w-4 text-green-600" />}
                </CardTitle>
                <p className="text-sm text-muted-foreground mt-1">
                  {config.enabled ? 'IA respondendo leads automaticamente' : 'IA pausada — mensagens ficam sem resposta'}
                </p>
              </div>
              <Switch checked={config.enabled} onCheckedChange={handleToggle} />
            </CardHeader>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Identidade do agente</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label>Nome do agente</Label>
                <Input
                  value={String(field('agent_name') ?? '')}
                  onChange={(e) => setField('agent_name', e.target.value)}
                  placeholder="Atendente, Ana, Suporte..."
                  maxLength={50}
                />
                <p className="text-xs text-muted-foreground">
                  Como o agente se apresenta ao cliente. Evite "Bot" ou "IA" — o cliente percebe melhor.
                </p>
              </div>

              <div className="space-y-2">
                <Label>Prompt do sistema (instruções principais)</Label>
                <Textarea
                  value={String(field('system_prompt') ?? '')}
                  onChange={(e) => setField('system_prompt', e.target.value)}
                  rows={12}
                  className="font-mono text-xs"
                />
                <p className="text-xs text-muted-foreground">
                  Define personalidade, objetivos, regras e tom do agente. Edite com cuidado — mudanças afetam todas as conversas novas.
                </p>
              </div>

              <div className="space-y-2">
                <Label>Contexto do negócio</Label>
                <Textarea
                  value={String(field('business_context') ?? '')}
                  onChange={(e) => setField('business_context', e.target.value)}
                  rows={5}
                  placeholder="Imobiliária XPTO. Atuamos em Porto Alegre zonas sul e central. Imóveis de R$ 300k a R$ 1.2M. Diferencial: atendimento 24/7 e..."
                />
                <p className="text-xs text-muted-foreground">
                  Informações injetadas no prompt pra IA conhecer sua imobiliária.
                </p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Modelo e criatividade</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label>Modelo</Label>
                <Select
                  value={String(field('model') ?? 'claude-haiku-5-5')}
                  onValueChange={(v) => setField('model', v)}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="claude-haiku-5-5">Claude Haiku 5.5 (rápido, barato — recomendado)</SelectItem>
                    <SelectItem value="claude-sonnet-5-5">Claude Sonnet 5.5 (mais caro, melhor tool use)</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label>Criatividade (temperature): {field('temperature') ?? 0.7}</Label>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.1"
                  value={Number(field('temperature') ?? 0.7)}
                  onChange={(e) => setField('temperature', Number(e.target.value))}
                  className="w-full"
                />
                <p className="text-xs text-muted-foreground">
                  0 = respostas idênticas pra perguntas iguais. 1 = mais variação. Recomendado: 0.5–0.7.
                </p>
              </div>
            </CardContent>
          </Card>

          <div className="flex justify-end gap-2 sticky bottom-4 bg-background/80 backdrop-blur p-3 rounded-lg border">
            <Button
              variant="outline"
              onClick={() => setDraft({})}
              disabled={Object.keys(draft).length === 0 || saving}
            >
              Descartar
            </Button>
            <Button
              onClick={handleSave}
              disabled={Object.keys(draft).length === 0 || saving}
            >
              {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Salvar alterações
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
