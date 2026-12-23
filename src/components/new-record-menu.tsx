import { useNavigate } from "react-router-dom"
import { Briefcase, CalendarDays, FileSignature, HeadphonesIcon, Key, Package, Users } from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenuPortal,
} from "@/components/ui/dropdown-menu"

/**
 * NewRecordMenu — botão circular com "+" que abre um menu com atalhos
 * pra criação rápida (Início, Negócios e Atendimentos). Cor da marca
 * (#0c343d) preenchida, texto #f3f3f3.
 *
 * Cada opção redireciona pra página do módulo com querystring `?new=true`
 * que as páginas de listagem já sabem interpretar pra abrir o dialog de
 * novo registro.
 */
export function NewRecordMenu() {
  const navigate = useNavigate()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title="Novo cadastro"
          aria-label="Novo cadastro"
          className="w-12 h-12 rounded-full flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 shadow-[0_6px_16px_rgba(12,52,61,0.35),0_2px_6px_rgba(12,52,61,0.2)] hover:shadow-[0_8px_20px_rgba(12,52,61,0.4),0_3px_8px_rgba(12,52,61,0.25)] hover:-translate-y-0.5 transition-all"
          style={{ backgroundColor: "#0c343d", color: "#f3f3f3" }}
        >
          <svg
            viewBox="0 0 24 24"
            width={22}
            height={22}
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuItem onClick={() => navigate("/deals?new=true")}>
          <Briefcase className="w-4 h-4 mr-2" />
          Novo negócio
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => navigate("/products?new=true")}>
          <Package className="w-4 h-4 mr-2" />
          Novo imóvel
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => navigate("/clients?new=true")}>
          <Users className="w-4 h-4 mr-2" />
          Novo cliente
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <HeadphonesIcon className="w-4 h-4 mr-2" />
            Registrar
          </DropdownMenuSubTrigger>
          <DropdownMenuPortal>
            <DropdownMenuSubContent className="w-44">
              <DropdownMenuItem onClick={() => navigate("/appointments?new=true&type=schedule")}>
                <CalendarDays className="w-4 h-4 mr-2" />
                Agendamento
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => navigate("/appointments?new=true&type=visit")}>
                <Key className="w-4 h-4 mr-2" />
                Visita
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => navigate("/proposals?new=true")}>
                <FileSignature className="w-4 h-4 mr-2" />
                Proposta
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuPortal>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
