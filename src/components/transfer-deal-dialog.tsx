import { useEffect, useState } from "react"
import { ArrowRightLeft, Loader2 } from "lucide-react"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { api, type Deal, type DealTransfer } from "@/lib/api-client"
import { useAuth } from "@/hooks/use-auth"
import { useToast } from "@/hooks/use-toast"

interface TransferDealDialogProps {
  deal: Deal | null
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Chamado após transferir com sucesso — a lista precisa recarregar. */
  onTransferred: () => void
}

/**
 * Passa o Negócio pra outra pessoa da equipe. É o fluxo do SDR: ele qualifica
 * o cliente e entrega pro corretor fechar.
 *
 * O Negócio some da carteira de quem transferiu e aparece na de quem recebeu
 * — a listagem filtra por dono. Por isso o aviso em tela: quem clica precisa
 * saber que está abrindo mão do cliente, não compartilhando.
 */
export function TransferDealDialog({
  deal,
  open,
  onOpenChange,
  onTransferred,
}: TransferDealDialogProps) {
  const { user } = useAuth()
  const { toast } = useToast()

  const [usuarios, setUsuarios] = useState<{ id: number; name: string }[]>([])
  const [destino, setDestino] = useState<string>("")
  const [observacao, setObservacao] = useState("")
  const [salvando, setSalvando] = useState(false)
  const [historico, setHistorico] = useState<DealTransfer[]>([])

  useEffect(() => {
    if (!open) return
    setDestino("")
    setObservacao("")
    setHistorico([])

    let ativo = true
    api.users
      .list()
      .then((lista) => {
        if (!ativo) return
        // Não faz sentido oferecer "transferir pra mim mesmo" quando já sou
        // o dono — o backend trata, mas a opção na tela só confunde.
        setUsuarios(lista.filter((u) => u.id !== deal?.user_id))
      })
      .catch(() => {
        if (ativo) setUsuarios([])
      })

    if (deal) {
      api.deals
        .getTransfers(deal.id)
        .then((res) => {
          if (ativo) setHistorico(res.data ?? [])
        })
        .catch(() => {
          if (ativo) setHistorico([])
        })
    }

    return () => {
      ativo = false
    }
  }, [open, deal])

  const handleTransferir = async () => {
    if (!deal || !destino) return
    setSalvando(true)
    try {
      await api.deals.transfer(deal.id, Number(destino), observacao.trim() || undefined)
      const nome = usuarios.find((u) => u.id === Number(destino))?.name ?? "corretor"
      toast({
        title: "Cliente transferido",
        description: `${deal.client} agora está com ${nome}.`,
      })
      onOpenChange(false)
      onTransferred()
    } catch (error) {
      toast({
        title: "Não foi possível transferir",
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      })
    } finally {
      setSalvando(false)
    }
  }

  const souODono = deal?.user_id === user?.id

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowRightLeft className="w-4 h-4" />
            Transferir cliente
          </DialogTitle>
          <DialogDescription>
            {deal ? (
              <>
                <span className="font-medium text-foreground">{deal.client}</span>{" "}
                passa a ser do corretor escolhido.{" "}
                {souODono
                  ? "O cliente sai da sua carteira."
                  : "O cliente sai da carteira do dono atual."}
              </>
            ) : null}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="transfer-destino">Transferir para *</Label>
            <Select value={destino} onValueChange={setDestino}>
              <SelectTrigger id="transfer-destino">
                <SelectValue placeholder="Escolha o corretor" />
              </SelectTrigger>
              <SelectContent>
                {usuarios.map((u) => (
                  <SelectItem key={u.id} value={String(u.id)}>
                    {u.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="transfer-obs">Observação para o corretor</Label>
            <Textarea
              id="transfer-obs"
              rows={3}
              placeholder="O que ele precisa saber antes de ligar. Ex: procura 2 dormitórios até 450 mil, prefere contato à noite."
              value={observacao}
              onChange={(e) => setObservacao(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Fica gravada no histórico da transferência.
            </p>
          </div>

          {historico.length > 0 && (
            <div className="pt-3 border-t space-y-2">
              <p className="text-xs font-medium text-muted-foreground">
                Transferências anteriores
              </p>
              <ul className="space-y-1.5 max-h-32 overflow-y-auto">
                {historico.map((h) => (
                  <li key={h.id} className="text-xs text-muted-foreground">
                    <span className="text-foreground">
                      {h.from_user_name ?? "—"} → {h.to_user_name ?? "—"}
                    </span>{" "}
                    em {new Date(h.created_at).toLocaleDateString("pt-BR")}
                    {h.note ? <span className="block italic">"{h.note}"</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={salvando}>
            Cancelar
          </Button>
          <Button onClick={handleTransferir} disabled={!destino || salvando}>
            {salvando && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
            Transferir
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
