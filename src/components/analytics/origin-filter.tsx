import { useTranslation } from "react-i18next"
import { Megaphone } from "lucide-react"

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { ORIGIN_I18N_KEYS } from "@/components/bi/bi-format"

/** "all" = todas as origens. */
export type OriginFilterValue = string | "all"

interface OriginFilterProps {
  value: OriginFilterValue
  onChange: (next: OriginFilterValue) => void
  className?: string
}

/**
 * Seletor de origem do cliente do Painel de Gestão.
 *
 * A lista é fixa, a mesma do cadastro de clientes — e a mesma que o backend
 * aceita. Origem fora dela é ignorada no servidor, então o filtro não tem como
 * pedir um recorte que não existe.
 *
 * "Sem origem" ('unknown') é opção de verdade, não lixo: cliente cadastrado
 * sem origem é um buraco de processo que o gestor precisa conseguir enxergar.
 */
export function OriginFilter({ value, onChange, className }: OriginFilterProps) {
  const { t } = useTranslation()

  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className={className ?? "h-9 w-[200px]"}>
        <Megaphone className="mr-1.5 h-4 w-4 shrink-0 text-muted-foreground" />
        <SelectValue placeholder="Todas as origens" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">Todas as origens</SelectItem>
        {Object.entries(ORIGIN_I18N_KEYS).map(([origem, chave]) => (
          <SelectItem key={origem} value={origem}>
            {t(chave)}
          </SelectItem>
        ))}
        <SelectItem value="unknown">Sem origem</SelectItem>
      </SelectContent>
    </Select>
  )
}
