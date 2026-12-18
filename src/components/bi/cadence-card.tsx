import type { BiOverview } from "@/lib/api-client"
import { BiCard, BigNumber, EmptyState, Hint } from "./bi-ui"
import { fmtDec, fmtInt, pct } from "./bi-format"

const PLOT_PX = 76

export function CadenceCard({ cadence }: { cadence: BiOverview["cadence"] }) {
  const sla = cadence.slaDays
  const buckets = [
    { label: "0–2 d", value: cadence.d0_2, inSla: true, text: "até 2 dias" },
    { label: "3–5 d", value: cadence.d3_5, inSla: true, text: "de 3 a 5 dias" },
    { label: `6–${sla} d`, value: cadence.d6_sla, inSla: true, text: `de 6 a ${sla} dias` },
    { label: `${sla + 1}–14 d`, value: cadence.dsla_14, inSla: false, text: `de ${sla + 1} a 14 dias` },
    { label: "15+ d", value: cadence.d15_plus, inSla: false, text: "15 dias ou mais" },
  ]
  const max = buckets.reduce((m, b) => Math.max(m, b.value), 0)
  const withinSla = cadence.d0_2 + cadence.d3_5 + cadence.d6_sla
  const closed = cadence.answered + cadence.no_return
  const inSlaPct = pct(withinSla, closed)

  return (
    <BiCard
      title="SLA de cadência"
      info={`Cadência é o período em que o corretor envia mensagens e o cliente ainda não respondeu. Vale para leads de Marketing (anúncios). Prazo: até ${sla} dias em carteira, a mesma regra do indicador de cadência dos Negócios.`}
      subtitle={cadence.avg_days === null ? "Leads de marketing do período" : `Média de ${fmtDec(cadence.avg_days)} dias até responder`}
      aside={cadence.total > 0 && <BigNumber value={inSlaPct === null ? "—" : `${inSlaPct}%`} caption="no prazo" />}
    >
      {cadence.total === 0 ? (
        <EmptyState>Nenhum lead de marketing entrou no período.</EmptyState>
      ) : (
        <>
          <div className="flex flex-col gap-1">
            <div className="grid grid-cols-[3fr_2fr] text-xs text-muted-foreground">
              <span className="inline-flex items-center justify-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-[#257de0]" />No prazo</span>
              <span className="inline-flex items-center justify-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-[#dc3c3d]" />Fora do prazo</span>
            </div>
            <div className="relative grid grid-cols-5 items-end border-b border-slate-300 dark:border-slate-600" style={{ height: PLOT_PX + 22 }}>
              {buckets.map((b) => (
                <Hint
                  key={b.label}
                  className="flex h-full flex-col items-center justify-end gap-1"
                  content={`${fmtInt(b.value)} ${b.value === 1 ? "cliente respondeu" : "clientes responderam"} em ${b.text}${b.inSla ? "." : " — fora do prazo."}`}
                >
                  <span className="text-xs font-semibold tabular-nums">{fmtInt(b.value)}</span>
                  <div
                    className="w-6 rounded-t"
                    style={{
                      height: max ? Math.max((b.value / max) * PLOT_PX, b.value > 0 ? 3 : 0) : 0,
                      backgroundColor: b.inSla ? "#257de0" : "#dc3c3d",
                    }}
                  />
                </Hint>
              ))}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute bottom-0 top-0 left-[60%] w-[1.5px] -ml-[0.75px]"
                style={{ background: "repeating-linear-gradient(to bottom, #6b7280 0 6px, transparent 6px 10px)" }}
              />
            </div>
            <div className="grid grid-cols-5 text-center text-xs text-muted-foreground">
              {buckets.map((b) => (
                <span key={b.label}>{b.label}</span>
              ))}
            </div>
          </div>
          <div className="mt-auto grid grid-cols-3 border-t pt-2.5">
            <Hint content="Leads que responderam ao corretor (primeiro atendimento respondido).">
              <div className="pr-2">
                <div className="text-[17px] font-semibold leading-tight">{fmtInt(cadence.answered)}</div>
                <div className="text-xs text-muted-foreground">retornaram</div>
              </div>
            </Hint>
            <Hint
              content={`Ainda dentro dos ${sla} dias, sem resposta.${
                cadence.overdue_now > 0 ? ` Agora, ${fmtInt(cadence.overdue_now)} estão com a cadência atrasada (menos tentativas que dias em carteira).` : ""
              }`}
            >
              <div className="border-l px-2">
                <div className="text-[17px] font-semibold leading-tight">{fmtInt(cadence.in_cadence)}</div>
                <div className="text-xs text-muted-foreground">em cadência</div>
              </div>
            </Hint>
            <Hint content={`Passaram de ${sla} dias sem responder ou foram descartados sem retorno.`}>
              <div className="border-l pl-2">
                <div className="text-[17px] font-semibold leading-tight">{fmtInt(cadence.no_return)}</div>
                <div className="text-xs text-muted-foreground">sem retorno</div>
              </div>
            </Hint>
          </div>
        </>
      )}
    </BiCard>
  )
}
