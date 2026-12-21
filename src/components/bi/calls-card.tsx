import type { BiOverview } from "@/lib/api-client"
import { BiCard, BigNumber, EmptyState, Hint } from "./bi-ui"
import { fmtInt, pct } from "./bi-format"

const ATENDIDA = "#257de0"
const PERDIDA = "#dc3c3d"

/**
 * Ligações do WhatsApp no período.
 *
 * Só entram as que o WhatsApp registrou — ligação feita pelo celular por
 * fora do app não chega ao BRM, e o `info` do card diz isso para o número
 * não ser lido como "todas as ligações da equipe".
 */
export function CallsCard({ calls }: { calls: BiOverview["calls"] }) {
  const { received, answered, missed, answered_minutes: minutos } = calls
  const taxa = pct(answered, received)
  const larguraAtendidas = received > 0 ? (answered / received) * 100 : 0

  return (
    <BiCard
      title="Ligações"
      subtitle={minutos > 0 ? `${fmtInt(minutos)} min em chamadas atendidas` : "Chamadas recebidas no WhatsApp"}
      info="Ligações recebidas no WhatsApp conectado ao BRM, registradas automaticamente na conversa do contato. Ligações feitas ou recebidas fora do WhatsApp não entram aqui."
      aside={received > 0 && <BigNumber value={taxa === null ? "—" : `${taxa}%`} caption="atendidas" />}
    >
      {received === 0 ? (
        <EmptyState>Nenhuma ligação no período.</EmptyState>
      ) : (
        <>
          <div className="flex flex-col gap-1.5">
            <div className="flex h-3.5 overflow-hidden rounded bg-slate-100 dark:bg-slate-800">
              <Hint content={`${fmtInt(answered)} de ${fmtInt(received)} ligações foram atendidas.`}>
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

          <div className="mt-auto grid grid-cols-3 border-t pt-2.5">
            <Hint content="Total de ligações que chegaram pelo WhatsApp no período.">
              <div className="pr-2">
                <div className="text-[17px] font-semibold leading-tight">{fmtInt(received)}</div>
                <div className="text-xs text-muted-foreground">recebidas</div>
              </div>
            </Hint>
            <Hint content="Ligações que alguém atendeu — essas são conversa, não tentativa.">
              <div className="border-l px-2">
                <div className="text-[17px] font-semibold leading-tight">{fmtInt(answered)}</div>
                <div className="text-xs text-muted-foreground">atendidas</div>
              </div>
            </Hint>
            <Hint content="Ligações que tocaram e ninguém atendeu. Cada uma é um cliente esperando retorno.">
              <div className="border-l pl-2">
                <div className="text-[17px] font-semibold leading-tight">{fmtInt(missed)}</div>
                <div className="text-xs text-muted-foreground">não atendidas</div>
              </div>
            </Hint>
          </div>
        </>
      )}
    </BiCard>
  )
}
