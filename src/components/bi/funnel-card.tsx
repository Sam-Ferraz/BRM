import { Fragment } from "react"
import type { BiOverview } from "@/lib/api-client"
import { cn } from "@/lib/utils"
import { BiCard, BigNumber, EmptyState, Hint } from "./bi-ui"
import { fmtDec, fmtInt, pct } from "./bi-format"

const STEPS = [
  { key: "leads", label: "Leads" },
  { key: "attended", label: "Atendimentos" },
  { key: "scheduled", label: "Agendamentos" },
  { key: "visited", label: "Visitas" },
  { key: "proposals", label: "Propostas" },
  { key: "sold", label: "Vendas" },
] as const

/** Frase simples para cada passagem do funil (pensada pra quem não lida com estatística). */
const STEP_SENTENCE = [
  (n: number) => `De cada 100 leads, ${n} foram atendidos.`,
  (n: number) => `De cada 100 atendidos, ${n} agendaram.`,
  (n: number) => `De cada 100 que agendaram, ${n} visitaram.`,
  (n: number) => `De cada 100 que visitaram, ${n} fizeram proposta.`,
  (n: number) => `De cada 100 propostas, ${n} viraram venda.`,
]

/** Base mínima para apontar gargalo — evita acusar etapa com 1 ou 2 negócios. */
const MIN_BASE_FOR_BOTTLENECK = 5

export function FunnelCard({ funnel }: { funnel: BiOverview["funnel"] }) {
  const values = STEPS.map((s) => funnel[s.key])
  const leads = funnel.leads
  const conversions = values.slice(0, -1).map((v, i) => pct(values[i + 1], v))

  let bottleneck = -1
  conversions.forEach((c, i) => {
    if (c === null || values[i] < MIN_BASE_FOR_BOTTLENECK) return
    if (bottleneck === -1 || c < (conversions[bottleneck] ?? Infinity)) bottleneck = i
  })

  const overall = leads ? (funnel.sold / leads) * 100 : null
  const perSale = funnel.sold ? Math.round(leads / funnel.sold) : null

  return (
    <BiCard
      title="Funil de vendas"
      subtitle="Negócios que entraram no período"
      info="Cada negócio conta na etapa mais avançada que alcançou, pelo status ou pelos registros (atendimento respondido, agendamento, visita feita, proposta, venda). Descartados contam até onde chegaram."
      aside={
        leads > 0 && (
          <BigNumber
            value={overall === null ? "—" : `${fmtDec(overall)}%`}
            caption={perSale ? `1 venda a cada ${fmtInt(perSale)} leads` : "nenhuma venda ainda"}
          />
        )
      }
    >
      {leads === 0 ? (
        <EmptyState>Nenhum negócio entrou no período.</EmptyState>
      ) : (
        <div className="flex flex-col gap-0.5">
          {STEPS.map((step, i) => {
            const value = values[i]
            const width = leads ? (value / leads) * 100 : 0
            const isLast = i === STEPS.length - 1
            return (
              <Fragment key={step.key}>
                <div className="grid h-[22px] grid-cols-[104px_minmax(0,1fr)_44px] items-center gap-3">
                  <span className={cn("text-[13px] text-slate-600 dark:text-slate-300", isLast && "font-semibold text-foreground")}>
                    {step.label}
                  </span>
                  <div className="flex justify-center">
                    {value > 0 && (
                      <div
                        className="h-5 rounded bg-[#257de0]"
                        style={{ width: `${width}%`, minWidth: 6 }}
                      />
                    )}
                  </div>
                  <span className={cn("text-right text-sm font-semibold tabular-nums", isLast && "font-bold")}>
                    {fmtInt(value)}
                  </span>
                </div>
                {!isLast && (
                  <div className="grid h-[18px] grid-cols-[104px_minmax(0,1fr)_44px] items-center gap-3">
                    <span />
                    <div className="flex justify-center">
                      <Hint
                        content={
                          conversions[i] === null
                            ? "Sem base para calcular."
                            : `${STEP_SENTENCE[i](conversions[i]!)}${i === bottleneck ? " É a etapa que mais perde clientes." : ""}`
                        }
                      >
                        <span
                          className={cn(
                            "inline-flex h-[18px] items-center gap-1.5 whitespace-nowrap rounded-full px-2 text-xs font-semibold tabular-nums",
                            i === bottleneck
                              ? "bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-300"
                              : "bg-slate-100 text-slate-600 dark:bg-slate-500/15 dark:text-slate-300"
                          )}
                        >
                          ↓ {conversions[i] === null ? "—" : `${conversions[i]}%`}
                          {i === bottleneck && <span className="font-medium">gargalo</span>}
                        </span>
                      </Hint>
                    </div>
                    <span />
                  </div>
                )}
              </Fragment>
            )
          })}
        </div>
      )}
    </BiCard>
  )
}
