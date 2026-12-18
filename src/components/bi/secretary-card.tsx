import type { BiOverview } from "@/lib/api-client"
import { BiCard, BigNumber, EmptyState } from "./bi-ui"
import { fmtDuration, fmtInt } from "./bi-format"

const AI_COLOR = "#257de0"
const SDR_COLOR = "#f47230"
const OTHERS_COLOR = "#c9ced6"

export function SecretaryCard({ secretary, filteredByUser }: { secretary: BiOverview["secretary"]; filteredByUser: boolean }) {
  const s = secretary
  const hasAi = s.ai_enabled
  const hasSdr = s.sdr_users > 0
  const generated = (hasAi ? s.ai_schedules : 0) + (hasSdr ? s.sdr_schedules : 0)
  const others = Math.max(s.schedules_total - generated, 0)

  const cell = (enabled: boolean, value: string) => (enabled ? value : "—")
  const rows = [
    { label: "Conversas", ai: fmtInt(s.ai_conversations), sdr: fmtInt(s.sdr_conversations) },
    { label: "1ª resposta", ai: fmtDuration(s.ai_first_reply_sec), sdr: fmtDuration(s.sdr_first_reply_sec) },
    { label: "Repasses", ai: fmtInt(s.ai_handoffs), sdr: fmtInt(s.sdr_transfers) },
    { label: "Agendamentos", ai: fmtInt(s.ai_schedules), sdr: fmtInt(s.sdr_schedules) },
  ]

  return (
    <BiCard
      title="Secretaria"
      subtitle={filteredByUser ? "IA e SDR · visão da conta" : "IA de pré-atendimento e SDR"}
      info="IA: conversas do WhatsApp atendidas pelo agente de pré-atendimento; repasse = quando passou a conversa para um humano. SDR: usuários com perfil SDR; repasse = negócio transferido para um corretor. 1ª resposta = tempo médio até a primeira mensagem enviada depois que o cliente escreveu."
      aside={(hasAi || hasSdr) && <BigNumber value={fmtInt(generated)} caption="agendamentos" />}
    >
      {!hasAi && !hasSdr ? (
        <EmptyState>
          Ative a IA de pré-atendimento ou cadastre um usuário com perfil SDR para ver os números da secretaria.
        </EmptyState>
      ) : (
        <>
          <table className="w-full border-separate border-spacing-0 text-[13px]">
            <thead>
              <tr>
                <th scope="col" className="w-[46%] pb-1.5 text-left font-normal"><span className="sr-only">Indicador</span></th>
                <th scope="col" className="w-[27%] pb-1.5 text-right font-semibold">
                  <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm" style={{ background: AI_COLOR }} />IA</span>
                </th>
                <th scope="col" className="w-[27%] pb-1.5 text-right font-semibold">
                  <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm" style={{ background: SDR_COLOR }} />SDR</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.label}>
                  <th scope="row" className="border-t py-2 text-left font-normal text-slate-600 dark:text-slate-300">{row.label}</th>
                  <td className="border-t py-2 pl-2 text-right font-semibold tabular-nums">{cell(hasAi, row.ai)}</td>
                  <td className="border-t py-2 pl-2 text-right font-semibold tabular-nums">{cell(hasSdr, row.sdr)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {(!hasAi || !hasSdr) && (
            <p className="text-xs text-muted-foreground">
              {!hasAi ? "IA de pré-atendimento não está ativada." : "Nenhum usuário com perfil SDR."}
            </p>
          )}
          <div className="mt-auto flex flex-col gap-1.5">
            <div className="text-xs text-muted-foreground">Quem gerou os {fmtInt(s.schedules_total)} agendamentos</div>
            {s.schedules_total > 0 ? (
              <div role="img" aria-label={`IA ${s.ai_schedules}, SDR ${s.sdr_schedules}, corretores ${others}`} className="flex h-2 gap-0.5">
                {hasAi && s.ai_schedules > 0 && <div className="rounded-l" style={{ flex: s.ai_schedules, background: AI_COLOR }} />}
                {hasSdr && s.sdr_schedules > 0 && <div style={{ flex: s.sdr_schedules, background: SDR_COLOR }} />}
                {others > 0 && <div className="rounded-r" style={{ flex: others, background: OTHERS_COLOR }} />}
              </div>
            ) : (
              <div className="h-2 rounded bg-slate-100 dark:bg-slate-800" />
            )}
            <div className="flex flex-wrap gap-x-3.5 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
              {hasAi && <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm" style={{ background: AI_COLOR }} />IA {fmtInt(s.ai_schedules)}</span>}
              {hasSdr && <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm" style={{ background: SDR_COLOR }} />SDR {fmtInt(s.sdr_schedules)}</span>}
              <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm" style={{ background: OTHERS_COLOR }} />Corretores {fmtInt(others)}</span>
            </div>
          </div>
        </>
      )}
    </BiCard>
  )
}
