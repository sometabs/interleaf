import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let userData: string
const { decoded, empty } = vi.hoisted(() => ({ decoded: vi.fn(), empty: new Set<string>() }))

// Every decode is counted; a cover whose bytes are listed in `empty` decodes to nothing.
vi.mock('electron', () => ({
  app: { getPath: () => userData },
  nativeImage: {
    createFromBuffer: (bytes: Buffer) => {
      decoded(bytes.toString())
      const pixels = Buffer.alloc(24 * 32 * 4)
      for (let i = 0; i < pixels.length; i += 4) pixels.set([40, 90, 160, 255], i)
      return {
        isEmpty: () => empty.has(bytes.toString()),
        resize: () => ({ toBitmap: () => pixels, getSize: () => ({ width: 24, height: 32 }) })
      }
    }
  }
}))

async function load(): Promise<typeof import('../src/main/services/spineColors')> {
  vi.resetModules()
  return import('../src/main/services/spineColors')
}

function addCover(name: string): void {
  writeFileSync(join(userData, 'covers', name), name)
}

const saved = (): { version: number; colors: Record<string, unknown> } =>
  JSON.parse(readFileSync(join(userData, 'spine-colors.json'), 'utf8'))

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'spine-colors-'))
  mkdirSync(join(userData, 'covers'))
  decoded.mockReset()
  empty.clear()
})

afterEach(() => rmSync(userData, { recursive: true, force: true }))

describe('spine colours across launches', () => {
  it('works each cover out once and reads it back after a restart', async () => {
    addCover('book-1-11.jpg')
    addCover('book-2-22.jpg')
    const first = await (await load()).getSpineColors(['book-1-11.jpg', 'book-2-22.jpg'])
    expect(decoded).toHaveBeenCalledTimes(2)

    decoded.mockReset()
    const again = await (await load()).getSpineColors(['book-1-11.jpg', 'book-2-22.jpg'])
    expect(decoded).not.toHaveBeenCalled()
    expect(again).toEqual(first)
  })

  it('decodes only a cover it has not seen before', async () => {
    addCover('book-1-11.jpg')
    await (await load()).getSpineColors(['book-1-11.jpg'])
    addCover('book-2-22.jpg')
    decoded.mockReset()

    const colors = await (await load()).getSpineColors(['book-1-11.jpg', 'book-2-22.jpg'])
    expect(decoded.mock.calls).toEqual([['book-2-22.jpg']])
    expect(Object.keys(colors).sort()).toEqual(['book-1-11.jpg', 'book-2-22.jpg'])
  })

  it('works colours out again from a damaged or outdated file', async () => {
    addCover('book-1-11.jpg')
    for (const file of [
      'not json',
      JSON.stringify({
        version: 0,
        colors: { 'book-1-11.jpg': { cover: '#000000', ink: '#000000', detail: '#000000' } }
      })
    ]) {
      writeFileSync(join(userData, 'spine-colors.json'), file)
      decoded.mockReset()
      const colors = await (await load()).getSpineColors(['book-1-11.jpg'])
      expect(decoded).toHaveBeenCalledTimes(1)
      expect(colors['book-1-11.jpg'].cover).not.toBe('#000000')
    }
  })

  it('keeps only covers still in use in the saved file', async () => {
    addCover('book-1-11.jpg')
    addCover('book-2-22.jpg')
    await (await load()).getSpineColors(['book-1-11.jpg', 'book-2-22.jpg'])
    addCover('book-3-33.jpg')

    await (await load()).getSpineColors(['book-1-11.jpg', 'book-3-33.jpg'])
    expect(Object.keys(saved().colors).sort()).toEqual(['book-1-11.jpg', 'book-3-33.jpg'])
  })

  it('tries an unreadable cover again on the next launch', async () => {
    addCover('book-1-11.jpg')
    empty.add('book-1-11.jpg')
    expect(await (await load()).getSpineColors(['book-1-11.jpg'])).toEqual({})

    empty.clear()
    decoded.mockReset()
    const colors = await (await load()).getSpineColors(['book-1-11.jpg'])
    expect(decoded).toHaveBeenCalledTimes(1)
    expect(colors['book-1-11.jpg']).toBeDefined()
  })
})
