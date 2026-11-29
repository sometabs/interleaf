import type { ReleaseNoteLine, UpdateState } from '../../shared/api'

interface UpdateInfo {
  version: string
  releaseNotes?: string | Array<{ version: string; note: string | null }> | null
}

export interface Updater {
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'checking-for-update', listener: () => void): unknown
  on(event: 'update-available', listener: (info: UpdateInfo) => void): unknown
  on(event: 'update-not-available', listener: (info: UpdateInfo) => void): unknown
  on(event: 'download-progress', listener: (progress: { percent: number }) => void): unknown
  on(event: 'update-downloaded', listener: (info: UpdateInfo) => void): unknown
  checkForUpdates(): Promise<unknown>
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
}

// A check that never answers must not block the next one forever.
const STALLED_CHECK_MS = 2 * 60 * 1000

const OFFLINE =
  /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|net::ERR_|socket hang up/i

let updater: Updater | null = null
let state: UpdateState = { kind: 'unsupported' }
let publish: (state: UpdateState) => void = () => {}
let checkStartedAt = 0

function set(next: UpdateState): void {
  state = next
  publish(next)
}

// An update nobody restarts for installs when the app quits.
export function watchForUpdates(
  source: Updater | null,
  announce: (state: UpdateState) => void
): void {
  updater = source
  publish = announce
  state = source ? { kind: 'idle' } : { kind: 'unsupported' }
  if (!source) return

  source.on('update-not-available', () => set({ kind: 'current', checkedAt: Date.now() }))
  source.on('update-available', (info) =>
    set({ kind: 'downloading', version: info.version, percent: 0 })
  )
  source.on('download-progress', ({ percent }) => {
    if (state.kind !== 'downloading') return
    const whole = Math.min(99, Math.floor(percent))
    if (whole !== state.percent) set({ ...state, percent: whole })
  })
  source.on('update-downloaded', (info) =>
    set({ kind: 'ready', version: info.version, notes: releaseNoteLines(notesFor(info)) })
  )
  source.on('error', (error) => failed(error))

  checkForUpdates()
}

function failed(error: unknown): void {
  const raw = error instanceof Error ? error.message : String(error)
  console.warn(`[updates] ${raw}`)
  // A later check failing does not take away an update that is already downloaded.
  if (state.kind === 'ready') return
  const message = OFFLINE.test(raw)
    ? 'Couldn’t reach GitHub. Check your connection and try again.'
    : state.kind === 'downloading'
      ? 'The download stopped. Check again to retry.'
      : 'Couldn’t check for updates.'
  set({ kind: 'failed', message, detail: raw.split('\n')[0].slice(0, 200), checkedAt: Date.now() })
}

export function checkForUpdates(): UpdateState {
  const source = updater
  if (!source) return state
  const busy =
    state.kind === 'downloading' ||
    state.kind === 'ready' ||
    (state.kind === 'checking' && Date.now() - checkStartedAt < STALLED_CHECK_MS)
  if (busy) return state
  checkStartedAt = Date.now()
  set({ kind: 'checking' })
  source.checkForUpdates().catch((error: unknown) => {
    if (state.kind === 'checking') failed(error)
  })
  return state
}

export function updateState(): UpdateState {
  return state
}

export function installReadyUpdate(): void {
  if (state.kind === 'ready') updater?.quitAndInstall(true, true)
}

function notesFor({ version, releaseNotes }: UpdateInfo): string {
  if (!releaseNotes) return ''
  if (typeof releaseNotes === 'string') return releaseNotes
  const entry = releaseNotes.find((release) => release.version === version) ?? releaseNotes[0]
  return entry?.note ?? ''
}

const BLOCK = /<(h[1-6]|li|p)\b[^>]*>([\s\S]*?)<\/\1>/gi

// GitHub sends the notes as HTML; only their text reaches the window.
export function releaseNoteLines(html: string): ReleaseNoteLine[] {
  const lines: ReleaseNoteLine[] = []
  for (const [, tag, inner] of html.matchAll(BLOCK)) {
    const text = plainText(inner)
    if (text) lines.push({ heading: tag[0].toLowerCase() === 'h', text })
  }
  if (lines.length > 0) return lines
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .split('\n')
    .map(plainText)
    .filter(Boolean)
    .map((text) => ({ heading: false, text }))
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' '
}

function plainText(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
      if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? whole
      const point =
        code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : Number(code.slice(1))
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : whole
    })
    .replace(/^\s*[-*•]\s+/, '')
    .replace(/\s+/g, ' ')
    .trim()
}
