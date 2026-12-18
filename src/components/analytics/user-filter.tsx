import { useEffect, useMemo, useState } from "react"
import { UserRound } from "lucide-react"

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { api } from "@/lib/api-client"
import { useAuth } from "@/hooks/use-auth"

/** "all" = conta inteira (comportamento histórico dos gráficos). */
export type UserFilterValue = number | "all"

interface UserFilterProps {
  value: UserFilterValue
  onChange: (next: UserFilterValue) => void
  className?: string
}

/** Quem enxerga a operação inteira e pode escolher qualquer corretor. */
const ROLES_COM_VISAO_GERAL = new Set(["admin", "manager"])

/**
 * Seletor de corretor dos gráficos do BI.
 *
 * Quem não é admin/gerente vê só duas opções — "Todos" e ele mesmo. Não é
 * só enfeite de tela: o backend aplica a mesma regra (ver resolveUserScope),
 * então mexer na URL na mão também não mostra o número de outro corretor.
 */
export function UserFilter({ value, onChange, className }: UserFilterProps) {
  const { user } = useAuth()
  const [users, setUsers] = useState<{ id: number; name: string }[]>([])

  const podeVerTodos = ROLES_COM_VISAO_GERAL.has(user?.role ?? "")

  useEffect(() => {
    let ativo = true
    api.users
      .list()
      .then((lista) => {
        if (ativo) setUsers(lista)
      })
      .catch(() => {
        // Lista indisponível não pode quebrar a página — o filtro apenas
        // fica com a opção "Todos" e os gráficos seguem como sempre foram.
        if (ativo) setUsers([])
      })
    return () => {
      ativo = false
    }
  }, [])

  const opcoes = useMemo(() => {
    if (podeVerTodos) return users
    // Corretor/SDR: só ele mesmo. Se a lista não carregou, monta a partir
    // do próprio usuário logado pra opção não sumir.
    const eu = users.find((u) => u.id === user?.id)
    if (eu) return [eu]
    return user ? [{ id: user.id, name: user.name }] : []
  }, [podeVerTodos, users, user])

  return (
    <Select
      value={String(value)}
      onValueChange={(v) => onChange(v === "all" ? "all" : Number(v))}
    >
      <SelectTrigger className={className ?? "w-[200px] h-9"}>
        <UserRound className="w-4 h-4 mr-1.5 shrink-0 text-muted-foreground" />
        <SelectValue placeholder="Todos os corretores" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">Todos os corretores</SelectItem>
        {opcoes.map((u) => (
          <SelectItem key={u.id} value={String(u.id)}>
            {u.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
