/**
 * Confirmacao de exclusao de Negocio — usada no card do Kanban e na conversa
 * do WhatsApp.
 *
 * Por que nao um confirm() generico: o DELETE em deals CASCATEIA. Propostas,
 * VENDAS, contratos, etiquetas e historico de transferencia somem junto, sem
 * aviso do banco. Apagar um negocio fechado sem dizer que a venda vai junto e
 * apagar historico financeiro em silencio.
 *
 * Por isso o dialog consulta GET /deals/:id/delete-impact antes de liberar o
 * botao e lista o que sera destruido. Quando ha venda ou contrato, o usuario
 * ainda precisa digitar EXCLUIR pra confirmar — e o unico caso em que o
 * estrago nao tem volta pela tela.
 */
import { useEffect, useState } from "react"
import { AlertTriangle, Loader2, Trash2 } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { api, type DealDeleteImpact } from "@/lib/api-client"
import { useToast } from "@/hooks/use-toast"

interface DeleteDealDialogProps {
  /** Negocio a excluir. null mantem o dialog fechado. */
  dealId: number | null
  /** Nome do cliente, so pra o texto da confirmacao. */
  dealName?: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Chamado depois do DELETE dar certo — a tela decide o que recarregar. */
  onDeleted?: (dealId: number) => void
}

const PALAVRA_CONFIRMACAO = "EXCLUIR"

export function DeleteDealDialog({
  dealId,
  dealName,
  open,
  onOpenChange,
  onDeleted,
}: DeleteDealDialogProps) {
  const { toast } = useToast()
  const [impacto, setImpacto] = useState<DealDeleteImpact | null>(null)
  const [carregando, setCarregando] = useState(false)
  const [excluindo, setExcluindo] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [textoDigitado, setTextoDigitado] = useState("")

  useEffect(() => {
    if (!open || dealId == null) {
      setImpacto(null)
      setErro(null)
      setTextoDigitado("")
      return
    }
    let cancelado = false
    setCarregando(true)
    setErro(null)
    api.deals
      .getDeleteImpact(dealId)
      .then((r) => {
        if (!cancelado) setImpacto(r)
      })
      .catch((e: unknown) => {
        if (cancelado) return
        setErro(e instanceof Error ? e.message : "Nao foi possivel checar o que sera excluido")
      })
      .finally(() => {
        if (!cancelado) setCarregando(false)
      })
    return () => {
      cancelado = true
    }
  }, [open, dealId])

  // Itens que CASCATEIAM (somem de vez) vs. os que so perdem o vinculo.
  const destruidos = impacto
    ? [
        { n: impacto.vendas, label: impacto.vendas === 1 ? "venda" : "vendas", grave: true },
        { n: impacto.contratos, label: impacto.contratos === 1 ? "contrato" : "contratos", grave: true },
        { n: impacto.propostas, label: impacto.propostas === 1 ? "proposta" : "propostas", grave: false },
        { n: impacto.etiquetas, label: impacto.etiquetas === 1 ? "etiqueta" : "etiquetas", grave: false },
      ].filter((i) => i.n > 0)
    : []

  const desvinculados = impacto
    ? [
        { n: impacto.atendimentos, label: impacto.atendimentos === 1 ? "atendimento" : "atendimentos" },
        { n: impacto.eventosAgenda, label: impacto.eventosAgenda === 1 ? "compromisso na agenda" : "compromissos na agenda" },
      ].filter((i) => i.n > 0)
    : []

  const exigeDigitar = destruidos.some((i) => i.grave)
  const podeExcluir =
    !carregando &&
    !excluindo &&
    !erro &&
    impacto != null &&
    (!exigeDigitar || textoDigitado.trim().toUpperCase() === PALAVRA_CONFIRMACAO)

  const handleExcluir = async () => {
    if (dealId == null || !podeExcluir) return
    setExcluindo(true)
    try {
      await api.deals.delete(dealId)
      toast({ title: "Negocio excluido" })
      onOpenChange(false)
      onDeleted?.(dealId)
    } catch (e) {
      toast({
        title: "Nao foi possivel excluir",
        description: e instanceof Error ? e.message : "Tente novamente",
        variant: "destructive",
      })
    } finally {
      setExcluindo(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-red-600" />
            Excluir negocio?
          </DialogTitle>
          <DialogDescription>
            {dealName ? (
              <>
                O negocio de <span className="font-medium text-foreground">{dealName}</span> sera
                apagado. Esta acao nao pode ser desfeita.
              </>
            ) : (
              "O negocio sera apagado. Esta acao nao pode ser desfeita."
            )}
          </DialogDescription>
        </DialogHeader>

        {carregando && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground py-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            Checando o que sera excluido...
          </div>
        )}

        {erro && (
          <div className="rounded-md border border-red-200 bg-red-50 dark:bg-red-950/30 dark:border-red-900 p-3 text-sm text-red-700 dark:text-red-300">
            {erro}
          </div>
        )}

        {impacto && !erro && (
          <div className="space-y-3 text-sm">
            {destruidos.length > 0 ? (
              <div className="rounded-md border border-red-200 bg-red-50 dark:bg-red-950/30 dark:border-red-900 p-3">
                <p className="font-medium text-red-700 dark:text-red-300 mb-1">
                  Isto tambem sera apagado:
                </p>
                <ul className="list-disc pl-5 text-red-700 dark:text-red-300 space-y-0.5">
                  {destruidos.map((i) => (
                    <li key={i.label}>
                      {i.n} {i.label}
                      {i.grave && " — inclusive o registro financeiro"}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="text-muted-foreground">
                Nenhuma proposta, venda ou contrato vinculado a este negocio.
              </p>
            )}

            {desvinculados.length > 0 && (
              <p className="text-muted-foreground">
                Continuam existindo, apenas sem o vinculo:{" "}
                {desvinculados.map((i) => `${i.n} ${i.label}`).join(", ")}.
              </p>
            )}

            {exigeDigitar && (
              <div className="space-y-1.5">
                <p className="text-foreground">
                  Para confirmar, digite <span className="font-mono font-semibold">EXCLUIR</span>:
                </p>
                <Input
                  value={textoDigitado}
                  onChange={(e) => setTextoDigitado(e.target.value)}
                  placeholder="EXCLUIR"
                  autoComplete="off"
                />
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={excluindo}>
            Cancelar
          </Button>
          <Button variant="destructive" onClick={handleExcluir} disabled={!podeExcluir}>
            {excluindo ? (
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
            ) : (
              <Trash2 className="w-4 h-4 mr-2" />
            )}
            Excluir negocio
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
