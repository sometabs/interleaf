import { act, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import UpdateRow from '../src/renderer/src/components/UpdateRow'
import type { UpdateState } from '../src/shared/api'
import { installBridge, renderApp } from './helpers/render'

const READY: UpdateState = {
  kind: 'ready',
  version: '1.32.0',
  notes: [
    { heading: true, text: 'Improved' },
    { heading: false, text: 'Backups now include your reader settings.' },
    { heading: true, text: 'Fixed' },
    { heading: false, text: 'Empty notes can no longer be saved.' }
  ]
}

const downloading = (percent: number): UpdateState => ({
  kind: 'downloading',
  version: '1.32.0',
  percent
})

describe('the update row in the sidebar', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }))
  afterEach(() => vi.useRealTimers())

  it('shows nothing while there is no update', async () => {
    const bridge = installBridge()
    const { container } = renderApp(<UpdateRow />)
    await act(async () => {})

    for (const state of [
      { kind: 'checking' },
      { kind: 'current', checkedAt: 0 },
      { kind: 'failed', message: 'Couldn’t check for updates.', detail: 'x', checkedAt: 0 }
    ] satisfies UpdateState[]) {
      act(() => bridge.emitUpdateState(state))
      expect(container.textContent).toBe('')
    }
  })

  it('shows a slow download after a few seconds, with its progress', async () => {
    const bridge = installBridge()
    renderApp(<UpdateRow />)
    await act(async () => {})

    act(() => bridge.emitUpdateState(downloading(12)))
    expect(screen.queryByRole('status')).toBeNull()

    act(() => vi.advanceTimersByTime(3000))
    expect(screen.getByRole('status', { name: 'Downloading update 1.32.0, 12%' })).toBeTruthy()

    act(() => bridge.emitUpdateState(downloading(45)))
    expect(screen.getByRole('status', { name: 'Downloading update 1.32.0, 45%' })).toBeTruthy()
  })

  it('never shows a download that finishes quickly', async () => {
    const bridge = installBridge()
    renderApp(<UpdateRow />)
    await act(async () => {})

    act(() => bridge.emitUpdateState(downloading(40)))
    act(() => vi.advanceTimersByTime(1500))
    act(() => bridge.emitUpdateState(READY))

    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByText('Update ready')).toBeTruthy()
  })

  it('restarts from the row, once', async () => {
    const restartToUpdate = vi.fn(async () => {})
    installBridge({}, { getUpdateState: async () => READY, restartToUpdate })
    renderApp(<UpdateRow />)

    fireEvent.click(await screen.findByRole('button', { name: 'Restart' }))
    fireEvent.click(screen.getByRole('button', { name: 'Restarting…' }))

    expect(restartToUpdate).toHaveBeenCalledTimes(1)
  })

  it('shows what changed only when asked, with a way to restart from there', async () => {
    const restartToUpdate = vi.fn(async () => {})
    installBridge({}, { getUpdateState: async () => READY, restartToUpdate })
    renderApp(<UpdateRow />)

    fireEvent.click(await screen.findByRole('button', { name: 'What’s new' }))

    const dialog = screen.getByRole('dialog', { name: 'What’s new in 1.32.0' })
    expect(screen.getByRole('heading', { name: 'Improved' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Fixed' })).toBeTruthy()
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Backups now include your reader settings.',
      'Empty notes can no longer be saved.'
    ])
    expect(dialog.textContent).not.toContain('seconds')

    fireEvent.click(screen.getByRole('button', { name: 'Restart now' }))
    expect(restartToUpdate).toHaveBeenCalledTimes(1)
  })

  it('closes what changed with Escape or a click elsewhere', async () => {
    installBridge({}, { getUpdateState: async () => READY })
    renderApp(<UpdateRow />)

    fireEvent.click(await screen.findByRole('button', { name: 'What’s new' }))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'What’s new' }))
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('offers the restart as an icon when the sidebar is collapsed', async () => {
    const restartToUpdate = vi.fn(async () => {})
    installBridge({}, { getUpdateState: async () => READY, restartToUpdate })
    renderApp(<UpdateRow collapsed />)

    fireEvent.click(await screen.findByRole('button', { name: 'Restart to update to 1.32.0' }))

    expect(restartToUpdate).toHaveBeenCalledTimes(1)
  })
})
