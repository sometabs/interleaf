import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import App from '../src/renderer/src/App'
import { installBridge, renderApp } from './helpers/render'

const DIAGNOSTICS = {
  version: '1.8.8',
  dataDirectory: 'C:\\Users\\reader\\Interleaf',
  schemaVersion: 19,
  advancedModelInstalled: true
}

describe('About & diagnostics', () => {
  it('checks Open Library only after opening and reuses the recent result', async () => {
    const checkOpenLibrary = vi.fn().mockResolvedValue(true)
    installBridge(
      {},
      {
        getAppDiagnostics: async () => DIAGNOSTICS,
        checkOpenLibrary
      }
    )
    renderApp(<App />)
    const user = userEvent.setup()

    expect(checkOpenLibrary).not.toHaveBeenCalled()
    await user.click(await screen.findByRole('button', { name: 'About & diagnostics' }))

    expect(await screen.findByText('Available')).toBeDefined()
    expect(screen.getByText('1.8.8')).toBeDefined()
    expect(screen.queryByText('Recommendation model')).toBeNull()
    expect(checkOpenLibrary).toHaveBeenCalledOnce()

    await user.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'About & diagnostics' })).toBeNull()
    )
    await user.click(screen.getByRole('button', { name: 'About & diagnostics' }))
    await screen.findByText('Available')
    expect(checkOpenLibrary).toHaveBeenCalledOnce()

    await user.click(screen.getByRole('button', { name: 'Check again' }))
    await waitFor(() => expect(checkOpenLibrary).toHaveBeenCalledTimes(2))
  })

  it('does not contact Open Library when the device reports being offline', async () => {
    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
    const checkOpenLibrary = vi.fn().mockResolvedValue(true)
    installBridge(
      {},
      {
        getAppDiagnostics: async () => DIAGNOSTICS,
        checkOpenLibrary
      }
    )
    renderApp(<App />)
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'About & diagnostics' }))

    expect(await screen.findByText('Not checked, offline')).toBeDefined()
    expect(checkOpenLibrary).not.toHaveBeenCalled()
  })

  it('checks for updates on request and answers in a toast, leaving nothing behind', async () => {
    const checkForUpdates = vi.fn(async () => ({ kind: 'checking' }) as const)
    const bridge = installBridge(
      {},
      {
        getAppDiagnostics: async () => DIAGNOSTICS,
        checkOpenLibrary: async () => true,
        checkForUpdates
      }
    )
    renderApp(<App />)
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'About & diagnostics' }))
    await user.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(screen.getByRole('button', { name: 'Checking…' })).toHaveProperty('disabled', true)
    act(() => bridge.emitUpdateState({ kind: 'current', checkedAt: Date.now() }))

    expect(await screen.findByText('You’re on the latest version.')).toBeDefined()
    expect(screen.getByRole('button', { name: 'Check for updates' })).toHaveProperty(
      'disabled',
      false
    )
    expect(checkForUpdates).toHaveBeenCalledOnce()
    expect(screen.queryByText('Up to date')).toBeNull()
  })

  it('points to the sidebar when an update is found', async () => {
    installBridge(
      {},
      {
        getAppDiagnostics: async () => DIAGNOSTICS,
        checkOpenLibrary: async () => true,
        checkForUpdates: async () => ({ kind: 'downloading', version: '1.33.0', percent: 0 })
      }
    )
    renderApp(<App />)
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'About & diagnostics' }))
    await user.click(screen.getByRole('button', { name: 'Check for updates' }))

    expect(
      await screen.findByText('Interleaf 1.33.0 is downloading. Progress shows in the sidebar.')
    ).toBeDefined()
  })

  it('shows a failed check as an error, and copies its detail with the diagnostics', async () => {
    const failed = {
      kind: 'failed',
      message: 'Couldn’t check for updates.',
      detail: 'Cannot find latest-linux.yml',
      checkedAt: Date.now()
    } as const
    installBridge(
      {},
      {
        getAppDiagnostics: async () => DIAGNOSTICS,
        checkOpenLibrary: async () => true,
        getUpdateState: async () => failed,
        checkForUpdates: async () => failed
      }
    )
    renderApp(<App />)
    const user = userEvent.setup()
    const writeText = vi.spyOn(navigator.clipboard, 'writeText')

    await user.click(await screen.findByRole('button', { name: 'About & diagnostics' }))
    await screen.findByText('1.8.8')
    expect(screen.queryByText('Cannot find latest-linux.yml')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(await screen.findByText('Couldn’t check for updates.')).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Copy diagnostics' }))

    expect(writeText.mock.calls[0][0]).toContain(
      'Updates: Couldn’t check for updates. (Cannot find latest-linux.yml)'
    )
    expect(screen.queryByText('Cannot find latest-linux.yml')).toBeNull()
  })

  it('says updates only work in the installed app when running from source', async () => {
    installBridge(
      {},
      {
        getAppDiagnostics: async () => DIAGNOSTICS,
        checkOpenLibrary: async () => true,
        getUpdateState: async () => ({ kind: 'unsupported' }),
        checkForUpdates: async () => ({ kind: 'unsupported' })
      }
    )
    renderApp(<App />)
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'About & diagnostics' }))
    await user.click(screen.getByRole('button', { name: 'Check for updates' }))

    expect(await screen.findByText('Updates work only in the installed app.')).toBeDefined()
  })
})
