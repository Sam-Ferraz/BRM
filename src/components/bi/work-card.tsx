import type { BiOverview } from "@/lib/api-client"
import { BiCard, GoalIcon, Hint } from "./bi-ui"
import { GOAL_FILL, fmtInt, goalStatus } from "./bi-format"

/** A barra vai até 120% da meta; a marca da meta fica em 1/1,2 ≈ 83%. */
const SCALE = 1.2

interface Row {
  label: string
  done: number
  goal: number | null
  noun: string
}

export function WorkCard({ work }: { work: BiOverview["work"] }) {
  const rows: Row[] = [
    { label: "Atendimentos", done: work.done.appointments, goal: work.goals.appointments, noun: "atendimentos" },
    { label: "Agendamentos", done: work.done.schedules, goal: work.goals.schedules, noun: "agendamentos" },
    { label: "Visitas", done: work.done.visits, goal: work.goals.visits, noun: "visitas" },
    { label: "Propostas", done: work.done.proposals, goal: null, noun: "propostas" },
    { label: "Vendas", done: work.done.sales, goal: null, noun: "vendas" },
  ]

  return (
    <BiCard
      title="Trabalhos"
      subtitle="Realizado × meta no período"
      info="Metas mensais cadastradas em Usuários (atendimentos, agendamentos e visitas), somadas da equipe ou do corretor escolhido e rateadas pelos dias úteis do período."
    >
      <div className="flex flex-col gap-2.5">
        {rows.map((row) => {
          const hasGoal = row.goal !== null && row.goal > 0
          const percent = hasGoal ? Math.round((row.done / row.goal!) * 100) : null
          const status = percent !== null ? goalStatus(percent) : null
          const width = hasGoal ? Math.min(row.done / (row.goal! * SCALE), 1) * 100 : 0
          const missing = hasGoal ? Math.max(row.goal! - row.done, 0) : 0
          const sentence = hasGoal
            ? `${fmtInt(row.done)} ${row.noun} para uma meta de ${fmtInt(row.goal)}. ${missing > 0 ? `Faltam ${fmtInt(missing)}.` : "Meta batida."}`
            : `${fmtInt(row.done)} ${row.noun} no período. Não há meta cadastrada para este item.`
          return (
            <Hint key={row.label} content={sentence}>
              <div className="grid grid-cols-[116px_minmax(0,1fr)_72px] items-center gap-3.5">
                <div className="min-w-0">
                  <div className={row.label === "Vendas" ? "text-[13px] font-semibold" : "text-[13px] font-medium"}>{row.label}</div>
                  <div className="text-xs tabular-nums text-muted-foreground">
                    {hasGoal ? `${fmtInt(row.done)} / meta ${fmtInt(row.goal)}` : `${fmtInt(row.done)} · sem meta`}
                  </div>
                </div>
                {hasGoal ? (
                  <div className="relative h-3.5 rounded bg-slate-100 dark:bg-slate-800">
                    <div
                      className="h-full rounded-r"
                      style={{ width: `${width}%`, backgroundColor: GOAL_FILL[status!] }}
                    />
                    <div
                      aria-hidden="true"
                      className="absolute -bottom-1 -top-1 w-0.5 rounded bg-slate-500 dark:bg-slate-400"
                      style={{ left: `${100 / SCALE}%` }}
                    />
                  </div>
                ) : (
                  <div className="h-3.5 rounded border border-dashed border-slate-200 dark:border-slate-700" />
                )}
                <div className="flex items-center justify-end gap-1.5">
                  {status ? (
                    <>
                      <GoalIcon status={status} />
                      <span className="text-[15px] font-semibold tabular-nums">{percent}%</span>
                    </>
                  ) : (
                    <span className="text-[15px] font-semibold tabular-nums">{fmtInt(row.done)}</span>
                  )}
                </div>
              </div>
            </Hint>
          )
        })}
      </div>
      <div className="mt-auto flex flex-wrap gap-x-4 gap-y-1.5 pt-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5"><GoalIcon status="good" className="h-3.5 w-3.5" />Meta batida</span>
        <span className="inline-flex items-center gap-1.5"><GoalIcon status="warning" className="h-3.5 w-3.5" />De 80% a 99%</span>
        <span className="inline-flex items-center gap-1.5"><GoalIcon status="critical" className="h-3.5 w-3.5" />Abaixo de 80%</span>
        <span className="inline-flex items-center gap-1.5"><span className="inline-block h-3 w-0.5 rounded bg-slate-500" />Meta</span>
      </div>
    </BiCard>
  )
}
