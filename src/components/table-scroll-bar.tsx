import { useEffect, useRef, useState } from "react"
import type { PointerEvent } from "react"

/**
 * TableScrollBar — barra de percurso logo abaixo dos titulos de uma <Table>,
 * no mesmo visual da barra do quadro de Negocios (KanbanScrollCursor).
 *
 * Uso: ultima linha dentro do <TableHeader>. O container rolavel e a div que o
 * componente Table ja cria em volta da <table>. So aparece quando a tabela e
 * mais larga que a tela. Usa pointer events, entao funciona com mouse e toque.
 */
export function TableScrollBar({ colSpan }: { colSpan: number }) {
  const rowRef = useRef<HTMLTableRowElement | null>(null)
  const grabOffsetRef = useRef<number | null>(null)
  const [metrics, setMetrics] = useState({ width: 0, thumb: 0, left: 0, needsBar: false })

  const getScroller = () => rowRef.current?.closest("table")?.parentElement ?? null

  useEffect(() => {
    const el = getScroller()
    const table = rowRef.current?.closest("table")
    if (!el || !table) return
    const update = () => {
      const total = el.scrollWidth
      const visible = el.clientWidth
      if (total <= visible + 1) {
        setMetrics((m) => (m.needsBar ? { ...m, needsBar: false } : m))
        return
      }
      setMetrics({
        width: visible,
        thumb: (visible / total) * visible,
        left: (el.scrollLeft / total) * visible,
        needsBar: true,
      })
    }
    update()
    el.addEventListener("scroll", update, { passive: true })
    const ro = new ResizeObserver(update)
    ro.observe(el)
    ro.observe(table)
    return () => {
      el.removeEventListener("scroll", update)
      ro.disconnect()
    }
  }, [])

  const scrollToPointer = (e: PointerEvent<HTMLDivElement>) => {
    const el = getScroller()
    if (!el || grabOffsetRef.current === null) return
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left
    el.scrollLeft = ((x - grabOffsetRef.current) / metrics.width) * el.scrollWidth
  }

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left
    const onThumb = x >= metrics.left && x <= metrics.left + metrics.thumb
    // No thumb: arrasta a partir do ponto agarrado. No trilho: centraliza ali.
    grabOffsetRef.current = onThumb ? x - metrics.left : metrics.thumb / 2
    scrollToPointer(e)
  }

  const handlePointerEnd = () => {
    grabOffsetRef.current = null
  }

  return (
    <tr ref={rowRef} aria-hidden="true" className={metrics.needsBar ? "" : "hidden"}>
      <td colSpan={colSpan} className="p-0">
        {/* py-2 aumenta a area de toque sem engrossar a barra */}
        <div
          onPointerDown={handlePointerDown}
          onPointerMove={scrollToPointer}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          className="sticky left-0 py-2 cursor-pointer touch-none"
          style={{ width: metrics.width }}
        >
          <div className="relative h-2 rounded-full bg-muted/50">
            <div
              className="absolute top-0 h-full rounded-full bg-foreground/40"
              style={{ width: metrics.thumb, left: metrics.left }}
            />
          </div>
        </div>
      </td>
    </tr>
  )
}
