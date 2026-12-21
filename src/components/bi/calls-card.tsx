import type { BiOverview } from "@/lib/api-client"
import { BiCard, BigNumber, EmptyState, Hint } from "./bi-ui"
import { fmtInt, pct } from "./bi-format"

const ATENDIDA = "#257de0"
const PERDIDA = "#dc3c3d"

/** Um número do card, com explicação no hover. */
function Metrica({ valor, rotulo, ajuda, className }: {
  valor: number
  rotulo: string
  ajuda: string
  className?: string
}) {
  return (
    <Hint content={ajuda}>
      <div className={className}>
        <div className="text-[17px] font-semibold leading-tight tabular-nums">{fmtInt(valor)}</div>
        <div className="text-xs text-muted-foreground">{rotulo}</div>
      </div>
    </Hint>
  )
}

/**
 * Ligações do WhatsApp no período, nos dois sentidos.
 *
 * A primeira linha divide por SENTIDO (quem ligou), a segunda por DESFECHO
 * (deu conversa ou não) — são perguntas diferentes e somá-las numa régua só
 * esconderia as duas.
 */
export function CallsCard({ calls }: { calls: BiOverview["calls"] }) {
  const { total, made, received, answered, missed, answered_minutes: minutos } = calls
  const conversao = pct(answered, total)
  const larguraAtendidas = total > 0 ? (answered / total) * 100 : 0

  return (
    <BiCard
      title="Ligações"
      subtitle={minutos > 0 ? `${fmtInt(minutos)} min em chamadas atendidas` : "Chamadas WhatsApp"}
      info="Ligações feitas e recebidas no WhatsApp conectado ao BRM, registradas automaticamente na conversa do contato. Ligações por fora do WhatsApp não entram aqui. Conversão é a fatia das ligações que alguém atendeu."
      aside={total > 0 && <BigNumber value={conversao === null ? "—" : `${conversao}%`} caption="conversão" />}
    >
      {total === 0 ? (
        <EmptyState>Nenhuma ligação no período.</EmptyState>
      ) : (
        <>
          <div className="flex flex-col gap-1.5">
            <div className="flex h-3.5 overflow-hidden rounded bg-slate-100 dark:bg-slate-800">
              <Hint content={`${fmtInt(answered)} de ${fmtInt(total)} ligações foram atendidas.`}>
                <div style={{ width: `${larguraAtendidas}%`, backgroundColor: ATENDIDA }} className="h-full" />
              </Hint>
              <Hint content={`${fmtInt(missed)} ligações tocaram e não foram atendidas.`}>
                <div style={{ width: `${100 - larguraAtendidas}%`, backgroundColor: PERDIDA }} className="h-full" />
              </Hint>
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: ATENDIDA }} />
                Atendidas
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: PERDIDA }} />
                Não atendidas
              </span>
            </div>
          </div>

          {/* Sentido: quem ligou pra quem. */}
          <div className="mt-auto grid grid-cols-3 border-t pt-2.5">
            <Metrica
              valor={total}
              rotulo="ligações"
              ajuda="Todas as ligações do período, feitas e recebidas."
              className="pr-2"
            />
            <Metrica
              valor={made}
              rotulo="feitas"
              ajuda="Ligações que o corretor fez para o cliente pelo WhatsApp."
              className="border-l px-2"
            />
            <Metrica
              valor={received}
              rotulo="recebidas"
              ajuda="Ligações que o cliente fez para o corretor."
              className="border-l pl-2"
            />
          </div>

          {/* Desfecho: deu conversa ou não. */}
          <div className="grid grid-cols-2 border-t pt-2.5">
            <Metrica
              valor={answered}
              rotulo="atendidas"
              ajuda="Ligações em que as duas pontas se falaram — essas são conversa, não tentativa."
              className="pr-2"
            />
            <Metrica
              valor={missed}
              rotulo="não atendidas"
              ajuda="Tocaram e ninguém atendeu, recusou ou cancelou. Cada uma é um contato que não aconteceu."
              className="border-l pl-2"
            />
          </div>
        </>
      )}
    </BiCard>
  )
}
