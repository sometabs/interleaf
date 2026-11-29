import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  checkForUpdates,
  installReadyUpdate,
  releaseNoteLines,
  updateState,
  watchForUpdates,
  type Updater
} from '../src/main/services/updates'

type FakeUpdater = EventEmitter &
  Updater & {
    checkForUpdates: ReturnType<typeof vi.fn>
    quitAndInstall: ReturnType<typeof vi.fn>
  }

function fakeUpdater(check: () => Promise<unknown> = () => Promise.resolve(null)): FakeUpdater {
  return Object.assign(new EventEmitter(), {
    checkForUpdates: vi.fn(check),
    quitAndInstall: vi.fn()
  }) as FakeUpdater
}

describe('watching for updates', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('does nothing in a build that is not installed', () => {
    const announce = vi.fn()
    watchForUpdates(null, announce)

    expect(checkForUpdates()).toEqual({ kind: 'unsupported' })
    expect(announce).not.toHaveBeenCalled()
  })

  it('checks once when started, and again only when asked', () => {
    const updater = fakeUpdater()
    watchForUpdates(updater, vi.fn())
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(updateState()).toEqual({ kind: 'checking' })

    updater.emit('update-not-available', { version: '1.31.0' })
    expect(updateState().kind).toBe('current')
    vi.advanceTimersByTime(24 * 60 * 60 * 1000)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)

    checkForUpdates()
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)
  })

  it('reports each step from finding an update to having it ready', () => {
    const updater = fakeUpdater()
    const announce = vi.fn()
    watchForUpdates(updater, announce)

    updater.emit('update-available', { version: '1.32.0' })
    updater.emit('download-progress', { percent: 12.4 })
    updater.emit('download-progress', { percent: 12.9 })
    updater.emit('download-progress', { percent: 45.2 })
    updater.emit('update-downloaded', {
      version: '1.32.0',
      releaseNotes: '<h2>Fixed</h2><ul><li>Empty notes can no longer be saved.</li></ul>'
    })

    expect(announce.mock.calls.map(([state]) => state)).toEqual([
      { kind: 'checking' },
      { kind: 'downloading', version: '1.32.0', percent: 0 },
      { kind: 'downloading', version: '1.32.0', percent: 12 },
      { kind: 'downloading', version: '1.32.0', percent: 45 },
      {
        kind: 'ready',
        version: '1.32.0',
        notes: [
          { heading: true, text: 'Fixed' },
          { heading: false, text: 'Empty notes can no longer be saved.' }
        ]
      }
    ])
  })

  it('starts no second check while one runs or an update is on its way', () => {
    const updater = fakeUpdater()
    watchForUpdates(updater, vi.fn())

    checkForUpdates()
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)

    updater.emit('update-available', { version: '1.32.0' })
    expect(checkForUpdates().kind).toBe('downloading')
    updater.emit('update-downloaded', { version: '1.32.0' })

    expect(checkForUpdates().kind).toBe('ready')
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)
  })

  it('lets a new check through when the last one never answered', () => {
    const updater = fakeUpdater(() => new Promise(() => {}))
    watchForUpdates(updater, vi.fn())

    vi.advanceTimersByTime(3 * 60 * 1000)
    checkForUpdates()

    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)
  })

  it('explains a failed check in plain words and keeps the error for diagnostics', async () => {
    const offline = new Error('net::ERR_INTERNET_DISCONNECTED')
    const updater = fakeUpdater(() => Promise.reject(offline))
    watchForUpdates(updater, vi.fn())

    expect(() => updater.emit('error', offline)).not.toThrow()
    await vi.runAllTicks()

    expect(updateState()).toMatchObject({
      kind: 'failed',
      message: 'Couldn’t reach GitHub. Check your connection and try again.',
      detail: 'net::ERR_INTERNET_DISCONNECTED'
    })
  })

  it('reports a rejected check even without an error event', async () => {
    const updater = fakeUpdater(() => Promise.reject(new Error('Cannot find latest-linux.yml')))
    watchForUpdates(updater, vi.fn())
    await Promise.resolve()
    await Promise.resolve()

    expect(updateState()).toMatchObject({
      kind: 'failed',
      message: 'Couldn’t check for updates.',
      detail: 'Cannot find latest-linux.yml'
    })
  })

  it('says a download stopped, and lets it be checked again', () => {
    const updater = fakeUpdater()
    watchForUpdates(updater, vi.fn())
    updater.emit('update-available', { version: '1.32.0' })

    updater.emit('error', new Error('sha512 checksum mismatch'))
    expect(updateState()).toMatchObject({
      kind: 'failed',
      message: 'The download stopped. Check again to retry.'
    })
    checkForUpdates()

    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)
  })

  it('keeps a downloaded update when a later error arrives', () => {
    const updater = fakeUpdater()
    watchForUpdates(updater, vi.fn())
    updater.emit('update-downloaded', { version: '1.32.0' })

    updater.emit('error', new Error('net::ERR_NETWORK_CHANGED'))

    expect(updateState().kind).toBe('ready')
  })

  it('restarts into the update silently and reopens the app', () => {
    const updater = fakeUpdater()
    watchForUpdates(updater, vi.fn())
    updater.emit('update-downloaded', { version: '1.21.0' })

    installReadyUpdate()

    expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true)
  })

  it('ignores a restart request when nothing has downloaded', () => {
    const updater = fakeUpdater()
    watchForUpdates(updater, vi.fn())

    installReadyUpdate()

    expect(updater.quitAndInstall).not.toHaveBeenCalled()
  })

  it('takes the notes of the downloaded version from a full changelog', () => {
    const updater = fakeUpdater()
    watchForUpdates(updater, vi.fn())

    updater.emit('update-downloaded', {
      version: '1.23.0',
      releaseNotes: [
        { version: '1.22.0', note: '<p>Older</p>' },
        { version: '1.23.0', note: '<p>Newer</p>' }
      ]
    })

    expect(updateState()).toMatchObject({ notes: [{ heading: false, text: 'Newer' }] })
  })
})

describe('release note lines', () => {
  it('keeps headings and list items in order', () => {
    const html = `<h3>New</h3>
<ul>
<li>Rate books in <strong>half</strong> stars</li>
</ul>
<h3>Fixed</h3>
<ul>
<li><p>Typing is saved on close</p></li>
</ul>`

    expect(releaseNoteLines(html)).toEqual([
      { heading: true, text: 'New' },
      { heading: false, text: 'Rate books in half stars' },
      { heading: true, text: 'Fixed' },
      { heading: false, text: 'Typing is saved on close' }
    ])
  })

  it('turns markup in the notes into inert text', () => {
    const html = '<li>Use &lt;script&gt; &amp; &#39;quotes&#39;<img src=x onerror=alert(1)></li>'

    expect(releaseNoteLines(html)).toEqual([{ heading: false, text: "Use <script> & 'quotes'" }])
  })

  it('reads plain text notes line by line', () => {
    expect(releaseNoteLines('- Rate books in half stars\n- Bigger stars')).toEqual([
      { heading: false, text: 'Rate books in half stars' },
      { heading: false, text: 'Bigger stars' }
    ])
  })

  it('gives nothing for empty notes', () => {
    expect(releaseNoteLines('')).toEqual([])
  })
})
