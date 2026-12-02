import { describe, expect, it } from 'vitest'

import { closeFoliateView, stopFoliateRedraws } from '../src/renderer/src/lib/foliate'

function fakeView(): {
  view: object
  calls: string[]
  onContainerResize: () => void
} {
  const calls: string[] = []
  let pageRemoved = false
  const renderer = {
    render(): void {
      if (pageRemoved)
        throw new TypeError("Cannot read properties of null (reading 'documentElement')")
    }
  }
  const onContainerResize = (): void => renderer.render()
  const view = {
    renderer,
    book: { destroy: () => calls.push('destroy book') },
    close: () => {
      pageRemoved = true
      calls.push('close')
    },
    remove: () => calls.push('remove')
  }
  return { view, calls, onContainerResize }
}

describe('closing the reader', () => {
  it('lets the page go even if foliate resizes it after closing', () => {
    const { view, calls, onContainerResize } = fakeView()
    closeFoliateView(view as unknown as Parameters<typeof closeFoliateView>[0])

    expect(onContainerResize).not.toThrow()
    expect(calls).toEqual(['close', 'destroy book', 'remove'])
  })

  it('closes a view whose book never opened', () => {
    const { view, calls } = fakeView()
    const unopened = { ...view, book: undefined }
    closeFoliateView(unopened as unknown as Parameters<typeof closeFoliateView>[0])

    expect(calls).toEqual(['close', 'remove'])
  })

  it('stops redraws as soon as the page leaves, before the view is closed', () => {
    const { view, calls, onContainerResize } = fakeView()
    stopFoliateRedraws(view as unknown as Parameters<typeof stopFoliateRedraws>[0])
    ;(view as { close: () => void }).close()

    expect(onContainerResize).not.toThrow()
    expect(calls).toEqual(['close'])
    expect(() => stopFoliateRedraws(null)).not.toThrow()
  })
})
