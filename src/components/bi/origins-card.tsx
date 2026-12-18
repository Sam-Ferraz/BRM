import { useTranslation } from "react-i18next"
import type { BiOverview } from "@/lib/api-client"
import { BiCard, BigNumber, EmptyState, Hint } from "./bi-ui"
import { ORIGIN_I18N_KEYS, fmtInt, pct } from "./bi-format"

export function OriginsCard({ origins }: { origins: BiOverview["origins"] }) {
  const { t } = useTranslation()
  const { total, previousTotal, rows } = origins
  const max = rows.reduce((m, r) => Math.max(m, r.leads), 0)
  const delta = previousTotal > 0 ? Math.round(((total - previousTotal) / previousTotal) * 100) : null

  const label = (origin: string) => (ORIGIN_I18N_KEYS[origin] ? t(ORIGIN_I18N_KEYS[origin]) : "Sem origem")

  return (
    <BiCard
      title="Novos clientes"
      subtitle="Por origem do lead"
      aside={
        <BigNumber
          value={fmtInt(total)}
          caption={
            delta === null ? undefined : delta === 0 ? (
              "igual ao período anterior"
            ) : (
              <Hint content={`No período anterior, de mesmo tamanho, foram ${fmtInt(previousTotal)} novos clientes.`} className="inline-block">
                <span className={delta > 0 ? "font-medium text-emerald-700 dark:text-emerald-400" : "font-medium text-red-600 dark:text-red-400"}>
                  {delta > 0 ? "▲" : "▼"} {Math.abs(delta)}% vs. período anterior
                </span>
              </Hint>
            )
          }
        />
      }
    >
      {total === 0 ? (
        <EmptyState>Nenhum cliente novo no período.</EmptyState>
      ) : (
        <div className="flex flex-col gap-2">
          {rows.map((row) => (
            <Hint
              key={row.origin}
              content={`${fmtInt(row.leads)} novos clientes, ${pct(row.leads, total)}% do total. ${
                row.sold === 1 ? "1 já virou venda." : row.sold > 1 ? `${fmtInt(row.sold)} já viraram venda.` : "Nenhum virou venda ainda."
              }`}
            >
              <div className="flex flex-col gap-0.5">
                <span className="text-[13px] text-slate-600 dark:text-slate-300">{label(row.origin)}</span>
                <div className="flex items-center gap-2">
                  <div
                    className="h-3.5 shrink-0 rounded-r bg-[#257de0]"
                    style={{ width: `${max ? (row.leads / max) * 84 : 0}%`, minWidth: 4 }}
                  />
                  <span className="text-[13px] font-semibold tabular-nums">{fmtInt(row.leads)}</span>
                </div>
              </div>
            </Hint>
          ))}
        </div>
      )}
    </BiCard>
  )
}
