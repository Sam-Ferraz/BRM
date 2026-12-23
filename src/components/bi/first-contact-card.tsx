import type { BiOverview } from "@/lib/api-client"
import { BiCard, EmptyState } from "./bi-ui"
import { fmtShortDuration } from "./bi-format"

/** SLA de primeiro atendimento: mínimo, médio e máximo, com o usuário de cada um. */
export function FirstContactCard({ firstContact }: { firstContact: BiOverview["firstContact"] }) {
  const { min, max, avg_seconds, scope } = firstContact
  const rows = [
    { label: "Mínimo", who: min?.user_name, seconds: min?.seconds, color: "#16a34a" },
    { label: "Médio", who: scope === "team" ? "Time todo" : min?.user_name, seconds: avg_seconds, color: "#257de0" },
    { label: "Máximo", who: max?.user_name, seconds: max?.seconds, color: "#dc3c3d" },
  ]

  return (
    <BiCard
      title="SLA Primeiro atendimento"
      info={`Tempo entre a chegada do lead de marketing e o primeiro contato da equipe (mensagem ou ligação pelo WhatsApp do BRM, ou atendimento registrado no negócio). Conta 24 horas por dia. ${
        scope === "team"
          ? "Mínimo e máximo: usuários com a menor e a maior média. Médio: todos os atendimentos do time."
          : "Mínimo, média e máximo dos atendimentos deste usuário."
      } Só entram negócios cadastrados no dia em que o lead chegou.`}
    >
      {!min || !max || avg_seconds === null ? (
        <EmptyState>Nenhum primeiro atendimento de lead de marketing no período.</EmptyState>
      ) : (
        <div className="flex flex-1 flex-col divide-y">
          {rows.map((row) => (
            <div key={row.label} className="flex flex-1 items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: row.color }} />
                  {row.label}
                </div>
                <div className="mt-0.5 truncate text-[15px] font-semibold leading-snug">{row.who}</div>
              </div>
              <div className="shrink-0 whitespace-nowrap text-[26px] font-semibold leading-none tracking-tight tabular-nums">
                {fmtShortDuration(row.seconds)}
              </div>
            </div>
          ))}
        </div>
      )}
    </BiCard>
  )
}
