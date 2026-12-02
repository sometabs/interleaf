import { app, nativeImage } from 'electron'
import { readFileSync } from 'fs'
import { readFile, writeFile } from 'fs/promises'
import { join } from 'path'

import type { SpineColors } from '../../shared/api'
import { resolveCoverPath } from './covers'

// Bump when colorsFromBitmap changes, so saved colours are worked out again.
const CACHE_VERSION = 1
const HEX = /^#[0-9a-f]{6}$/

interface Color {
  red: number
  green: number
  blue: number
}

interface ColorSample extends Color {
  weight: number
}

function hex({ red, green, blue }: Color): string {
  return (
    '#' +
    [red, green, blue].map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')
  )
}

function brightness({ red, green, blue }: Color): number {
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

function chroma({ red, green, blue }: Color): number {
  return Math.max(red, green, blue) - Math.min(red, green, blue)
}

function mutedTone(color: Color, tone: number): string {
  const gray = brightness(color)
  return hex({
    red: tone + (color.red - gray) * 0.27,
    green: tone + (color.green - gray) * 0.27,
    blue: tone + (color.blue - gray) * 0.27
  })
}

function colorsFromBitmap(bitmap: Buffer, width: number): SpineColors | null {
  const bins = new Map<number, ColorSample>()
  for (let offset = 0; offset < bitmap.length; offset += 4) {
    // Electron returns BGRA pixels with premultiplied alpha.
    const alpha = bitmap[offset + 3] / 255
    if (alpha < 0.8) continue

    const red = bitmap[offset + 2] / alpha
    const green = bitmap[offset + 1] / alpha
    const blue = bitmap[offset] / alpha
    const x = (offset / 4) % width
    // Favor the edges, where the jacket's background is usually visible.
    const weight = x < width / 5 || x >= (4 * width) / 5 ? 3 : 1
    const key = ((red >> 5) * 8 + (green >> 5)) * 8 + (blue >> 5)
    const bin = bins.get(key) ?? { red: 0, green: 0, blue: 0, weight: 0 }
    bin.red += red * weight
    bin.green += green * weight
    bin.blue += blue * weight
    bin.weight += weight
    bins.set(key, bin)
  }

  const ranked = [...bins.values()]
    .sort((a, b) => b.weight - a.weight)
    .map(({ red, green, blue, weight }) => ({
      red: red / weight,
      green: green / weight,
      blue: blue / weight,
      weight
    }))
  const base = ranked[0]
  if (!base) return null

  const accent = ranked.find(
    (color) =>
      Math.abs(color.red - base.red) +
        Math.abs(color.green - base.green) +
        Math.abs(color.blue - base.blue) >=
      120
  )
  // Use a substantial secondary hue when the jacket background is almost gray.
  const hue =
    chroma(base) >= 28
      ? base
      : (ranked.find((color) => chroma(color) >= 42 && color.weight >= base.weight / 8) ?? base)
  const lightness = brightness(base)
  const dark = lightness < 118
  // Keep dark and light cloth tones apart so the spine lettering stays clear.
  const tone = dark ? 69 + (lightness * 37) / 118 : 148 + ((lightness - 118) * 36) / 137
  return {
    cover: mutedTone(hue, tone),
    ink: dark ? '#fffaf2' : '#181615',
    detail: mutedTone(accent ?? hue, tone + (dark ? 52 : -46))
  }
}

function cacheFile(): string {
  return join(app.getPath('userData'), 'spine-colors.json')
}

function isSpineColors(value: unknown): value is SpineColors {
  const colors = value as SpineColors | null
  return (
    typeof colors === 'object' &&
    colors !== null &&
    [colors.cover, colors.ink, colors.detail].every((c) => typeof c === 'string' && HEX.test(c))
  )
}

// A cover's file name changes whenever its image does, so colours saved under a name stay right.
let saved: Map<string, SpineColors> | null = null

function savedColors(): Map<string, SpineColors> {
  if (saved) return saved
  saved = new Map()
  try {
    const raw = JSON.parse(readFileSync(cacheFile(), 'utf8'))
    if (raw?.version === CACHE_VERSION && raw.colors && typeof raw.colors === 'object') {
      for (const [path, colors] of Object.entries(raw.colors)) {
        if (isSpineColors(colors)) saved.set(path, colors)
      }
    }
  } catch {
    // No file yet, or an unreadable one: the colours are worked out again.
  }
  return saved
}

async function colorsOf(file: string): Promise<SpineColors | null> {
  try {
    const image = nativeImage.createFromBuffer(await readFile(file))
    if (image.isEmpty()) return null
    const sample = image.resize({ width: 24, height: 32 })
    return colorsFromBitmap(sample.toBitmap(), sample.getSize().width)
  } catch {
    // A missing or unreadable jacket can still use the generated spine.
    return null
  }
}

export async function getSpineColors(coverPaths: string[]): Promise<Record<string, SpineColors>> {
  const result: Record<string, SpineColors> = {}
  if (!Array.isArray(coverPaths)) return result

  const known = savedColors()
  let added = false
  for (const path of new Set(coverPaths)) {
    if (typeof path !== 'string') continue
    const file = resolveCoverPath(path)
    if (!file) continue

    const colors = known.get(path) ?? (await colorsOf(file))
    if (!colors) continue
    result[path] = colors
    if (!known.has(path)) {
      known.set(path, colors)
      added = true
    }
  }
  if (added) {
    try {
      // Only covers still in use are written, so replaced and deleted ones drop out.
      const inUse = Object.fromEntries([...known].filter(([path]) => path in result))
      await writeFile(cacheFile(), JSON.stringify({ version: CACHE_VERSION, colors: inUse }))
    } catch {
      // Saving is only a shortcut for the next launch.
    }
  }
  return result
}
