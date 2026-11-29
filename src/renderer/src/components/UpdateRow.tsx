import type { ReleaseNoteLine } from '@shared/api'
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'

import { useUpdateState } from '../lib/updates'

// The .exe and AppImage fetch only what changed, usually in seconds; only a slow download is worth showing.
const SLOW_DOWNLOAD_MS = 3000

function Glyph({
  children,
  className = ''
}: {
  children: ReactNode
  className?: string
}): ReactNode {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 ${className}`}
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

const downloadGlyph = (
  <Glyph>
    <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
  </Glyph>
)

const readyGlyph = (
  <Glyph className="text-accent">
    <circle cx="12" cy="12" r="9" />
    <path d="M12 16V8M8.5 11.5 12 8l3.5 3.5" />
  </Glyph>
)

export default function UpdateRow({ collapsed = false }: { collapsed?: boolean }): ReactNode {
  const state = useUpdateState()
  const [slowVersion, setSlowVersion] = useState<string | null>(null)
  const [notesAt, setNotesAt] = useState<{ left: number; bottom: number } | null>(null)
  const [restarting, setRestarting] = useState(false)
  const rowRef = useRef<HTMLDivElement>(null)

  const downloadingVersion = state.kind === 'downloading' ? state.version : null
  useEffect(() => {
    if (!downloadingVersion) return
    const timer = window.setTimeout(() => setSlowVersion(downloadingVersion), SLOW_DOWNLOAD_MS)
    return () => window.clearTimeout(timer)
  }, [downloadingVersion])

  function restart(): void {
    setRestarting(true)
    void window.interleaf.restartToUpdate()
  }

  if (state.kind === 'downloading' && slowVersion === state.version) {
    const label = `Downloading update ${state.version}, ${state.percent}%`
    if (collapsed) {
      return (
        <span
          role="status"
          title={label}
          aria-label={label}
          className="sidebar-icon-button flex size-9 items-center justify-center text-ink-faint"
        >
          {downloadGlyph}
        </span>
      )
    }
    return (
      <div
        role="status"
        aria-label={label}
        className="relative flex items-center gap-2.5 overflow-hidden rounded-card px-2.5 py-2 ring-1 ring-hairline ring-inset"
      >
        <span className="text-ink-faint">{downloadGlyph}</span>
        <span className="min-w-0 leading-tight">
          <span className="block text-[13px] text-ink-muted">Downloading update</span>
          <span className="mt-0.5 block text-[12px] tabular-nums text-ink-faint">
            {state.version} · {state.percent}%
          </span>
        </span>
        <span
          aria-hidden="true"
          className="absolute bottom-0 left-0 h-0.5 bg-accent transition-[width] duration-300"
          style={{ width: `${state.percent}%` }}
        />
      </div>
    )
  }

  if (state.kind !== 'ready') return null

  if (collapsed) {
    return (
      <button
        type="button"
        title={`Restart to update to ${state.version}`}
        aria-label={`Restart to update to ${state.version}`}
        disabled={restarting}
        onClick={restart}
        className="sidebar-icon-button btn btn-ghost size-9 px-0"
      >
        {readyGlyph}
      </button>
    )
  }

  return (
    <>
      <div
        ref={rowRef}
        className="flex items-center gap-2.5 rounded-card bg-accent-soft px-2.5 py-2 ring-1 ring-accent/25 ring-inset"
      >
        {readyGlyph}
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block text-[13px] font-medium">Update ready</span>
          <span className="mt-0.5 block text-[12px] text-ink-faint">
            {state.version} ·{' '}
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={notesAt !== null}
              className="text-accent underline underline-offset-2 hover:no-underline"
              onClick={() => {
                const box = rowRef.current?.getBoundingClientRect()
                setNotesAt(
                  notesAt || !box
                    ? null
                    : {
                        left: box.right + 16,
                        bottom: Math.max(16, window.innerHeight - box.bottom)
                      }
                )
              }}
            >
              What’s new
            </button>
          </span>
        </span>
        <button
          type="button"
          className="btn btn-primary shrink-0 px-2.5 py-1 text-[12px]"
          disabled={restarting}
          onClick={restart}
        >
          {restarting ? 'Restarting…' : 'Restart'}
        </button>
      </div>
      {notesAt && (
        <WhatsNew
          version={state.version}
          notes={state.notes}
          at={notesAt}
          anchor={rowRef}
          restarting={restarting}
          onRestart={restart}
          onClose={() => setNotesAt(null)}
        />
      )}
    </>
  )
}

function WhatsNew({
  version,
  notes,
  at,
  anchor,
  restarting,
  onRestart,
  onClose
}: {
  version: string
  notes: ReleaseNoteLine[]
  at: { left: number; bottom: number }
  anchor: RefObject<HTMLElement | null>
  restarting: boolean
  onRestart: () => void
  onClose: () => void
}): ReactNode {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    ref.current?.focus()
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      onClose()
    }
    const onPointer = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!ref.current?.contains(target) && !anchor.current?.contains(target)) onClose()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onPointer, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', onPointer, true)
    }
  }, [anchor, onClose])

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={`What’s new in ${version}`}
      tabIndex={-1}
      className="fixed z-50 flex max-h-[min(480px,calc(100vh-48px))] w-[min(340px,calc(100vw-48px))] flex-col rounded-card border border-hairline bg-surface text-ink shadow-pop outline-none"
      style={at}
    >
      <header className="flex items-baseline justify-between gap-3 px-4 pt-3.5">
        <span className="flex items-baseline gap-2">
          <span className="text-[15px] font-semibold">What’s new</span>
          <span className="text-[12px] text-ink-faint">Interleaf {version}</span>
        </span>
        <button
          type="button"
          aria-label="Close"
          className="btn btn-ghost -mr-1.5 rounded-control px-1.5 py-0.5 text-ink-faint"
          onClick={onClose}
        >
          ×
        </button>
      </header>
      <div className="min-h-0 overflow-y-auto px-4 pb-1">
        {notes.length > 0 ? (
          <Notes lines={notes} />
        ) : (
          <p className="mt-3 text-[13px] text-ink-muted">This release came without notes.</p>
        )}
      </div>
      <footer className="mt-3 flex justify-end border-t border-hairline px-4 py-3">
        <button type="button" className="btn btn-primary" disabled={restarting} onClick={onRestart}>
          {restarting ? 'Restarting…' : 'Restart now'}
        </button>
      </footer>
    </div>
  )
}

function Notes({ lines }: { lines: ReleaseNoteLine[] }): ReactNode {
  const groups: { heading: string | null; items: string[] }[] = []
  for (const line of lines) {
    if (line.heading || groups.length === 0) {
      groups.push({ heading: line.heading ? line.text : null, items: [] })
    }
    if (!line.heading) groups[groups.length - 1].items.push(line.text)
  }

  return (
    <div className="mt-1">
      {groups.map((group, index) => (
        <div key={index} className="mt-2.5">
          {group.heading && (
            <h3 className="text-[11px] font-semibold tracking-wider text-ink-faint uppercase">
              {group.heading}
            </h3>
          )}
          {group.items.length > 0 && (
            <ul className="mt-1 list-disc space-y-1 pl-4 text-[13.5px] leading-snug">
              {group.items.map((item, itemIndex) => (
                <li key={itemIndex}>{item}</li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  )
}
