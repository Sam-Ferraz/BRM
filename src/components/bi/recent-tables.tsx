import { Link } from "react-router-dom"
import type { BiOverview } from "@/lib/api-client"
import { BiCard, EmptyState, ToneChip } from "./bi-ui"
import { PROPOSAL_STATUS, daysBetween, fmtDayMonth, fmtMoneyShort, visitOutcome } from "./bi-format"

function SeeAll({ to }: { to: string }) {
  return (
    <Link to={to} className="text-[13px] font-medium text-blue-700 hover:underline dark:text-blue-400">
      Ver todas
    </Link>
  )
}

function ClientCell({ name, detail }: { name: string | null; detail: string }) {
  return (
    <>
      <div className="truncate text-[13px] font-medium leading-snug">{name || "Cliente sem nome"}</div>
      <div className="truncate text-xs leading-snug text-muted-foreground">{detail}</div>
    </>
  )
}

const th = "pb-1 text-xs font-medium text-muted-foreground"
const td = "border-t py-1.5 align-middle"

export function ProposalsCard({ proposals }: { proposals: BiOverview["proposals"] }) {
  return (
    <BiCard title="Propostas" subtitle="Mais recentes do período" aside={<SeeAll to="/proposals" />}>
      {proposals.length === 0 ? (
        <EmptyState>Nenhuma proposta no período.</EmptyState>
      ) : (
        <table className="w-full table-fixed border-separate border-spacing-0">
          <thead>
            <tr>
              <th scope="col" className={`${th} w-[48%] text-left`}>Cliente</th>
              <th scope="col" className={`${th} w-[24%] text-right`}>Valor</th>
              <th scope="col" className={`${th} w-[28%] text-right`}>Status</th>
            </tr>
          </thead>
          <tbody>
            {proposals.map((p) => {
              const status = PROPOSAL_STATUS[p.status] ?? { label: p.status, tone: "gray" as const }
              const detail = [p.property_name, p.user_name?.split(" ")[0]].filter(Boolean).join(" · ") || fmtDayMonth(p.date)
              return (
                <tr key={p.id}>
                  <th scope="row" className={`${td} pr-2 text-left font-normal`}>
                    <ClientCell name={p.client} detail={detail} />
                  </th>
                  <td className={`${td} whitespace-nowrap pl-2 text-right text-[13px] font-semibold tabular-nums`}>{fmtMoneyShort(p.value)}</td>
                  <td className={`${td} pl-2 text-right`}><ToneChip tone={status.tone}>{status.label}</ToneChip></td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </BiCard>
  )
}

export function VisitsCard({ visits, todayIso }: { visits: BiOverview["visits"]; todayIso: string }) {
  const when = (localAt: string) => {
    const n = daysBetween(localAt.slice(0, 10), todayIso)
    if (n <= 0) return "Hoje"
    if (n === 1) return "Ontem"
    return fmtDayMonth(localAt)
  }
  return (
    <BiCard title="Últimas visitas" subtitle="Situação do cliente depois da visita" aside={<SeeAll to="/appointments" />}>
      {visits.length === 0 ? (
        <EmptyState>Nenhuma visita realizada no período.</EmptyState>
      ) : (
        <table className="w-full table-fixed border-separate border-spacing-0">
          <thead>
            <tr>
              <th scope="col" className={`${th} w-[47%] text-left`}>Cliente</th>
              <th scope="col" className={`${th} w-[18%] text-right`}>Quando</th>
              <th scope="col" className={`${th} w-[35%] text-right`}>Situação</th>
            </tr>
          </thead>
          <tbody>
            {visits.map((v) => {
              const outcome = visitOutcome(v.deal_status)
              const detail = [v.property_name, v.user_name?.split(" ")[0]].filter(Boolean).join(" · ") || "—"
              return (
                <tr key={v.id}>
                  <th scope="row" className={`${td} pr-2 text-left font-normal`}>
                    <ClientCell name={v.client} detail={detail} />
                  </th>
                  <td className={`${td} whitespace-nowrap pl-2 text-right text-[13px] tabular-nums text-slate-600 dark:text-slate-300`}>{when(v.local_at)}</td>
                  <td className={`${td} pl-2 text-right`}><ToneChip tone={outcome.tone}>{outcome.label}</ToneChip></td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </BiCard>
  )
}
