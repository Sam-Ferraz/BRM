import { ReactNode } from "react"
import { AlertTriangle, ArrowDownCircle, CheckCircle2, Info } from "lucide-react"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import { GoalStatus, TONE_CLASSES, Tone } from "./bi-format"

/** Cartão padrão do BI: título, subtítulo curto e um número de destaque à direita. */
export function BiCard({
  title,
  subtitle,
  info,
  aside,
  className,
  children,
}: {
  title: string
  subtitle?: ReactNode
  info?: string
  aside?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <section className={cn("min-w-0 rounded-2xl border bg-card p-5 text-card-foreground flex flex-col gap-3", className)}>
      <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <h2 className="text-[15px] font-semibold leading-snug">{title}</h2>
            {info && <InfoTip text={info} label={`Sobre ${title}`} />}
          </div>
          {subtitle && <p className="mt-0.5 text-[12.5px] text-muted-foreground">{subtitle}</p>}
        </div>
        {aside && <div className="ml-auto shrink-0 text-right">{aside}</div>}
      </header>
      {children}
    </section>
  )
}

export function BigNumber({ value, caption, captionClassName }: { value: ReactNode; caption?: ReactNode; captionClassName?: string }) {
  return (
    <>
      <div className="text-[26px] font-semibold leading-none tracking-tight">{value}</div>
      {caption && <div className={cn("mt-1 text-xs text-muted-foreground", captionClassName)}>{caption}</div>}
    </>
  )
}

/** Ícone "i" com explicação em linguagem simples. */
export function InfoTip({ text, label }: { text: string; label: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          className="inline-flex rounded text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Info className="h-[15px] w-[15px]" />
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-[260px] text-xs leading-relaxed">{text}</TooltipContent>
    </Tooltip>
  )
}

/** Envolve qualquer bloco num tooltip acessível por teclado. */
export function Hint({ content, children, className }: { content: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          tabIndex={0}
          className={cn("rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring", className)}
        >
          {children}
        </div>
      </TooltipTrigger>
      <TooltipContent className="max-w-[260px] text-xs leading-relaxed">{content}</TooltipContent>
    </Tooltip>
  )
}

export function ToneChip({ tone, children, className }: { tone: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium", TONE_CLASSES[tone], className)}>
      {children}
    </span>
  )
}

export function EmptyState({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
      {children}
    </div>
  )
}

export function GoalIcon({ status, className }: { status: GoalStatus; className?: string }) {
  if (status === "good") return <CheckCircle2 aria-label="Meta batida" className={cn("h-4 w-4 text-emerald-700 dark:text-emerald-400", className)} />
  if (status === "warning") return <AlertTriangle aria-label="Perto da meta" className={cn("h-4 w-4 text-amber-700 dark:text-amber-400", className)} />
  return <ArrowDownCircle aria-label="Abaixo da meta" className={cn("h-4 w-4 text-red-600 dark:text-red-400", className)} />
}
