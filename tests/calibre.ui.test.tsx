import type { HighlightImportPlan } from '@shared/api'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import App from '../src/renderer/src/App'
import HighlightImport from '../src/renderer/src/components/HighlightImport'
import { resetMessages } from '../src/renderer/src/lib/feedback'
import { installBridge, makeBook, renderApp } from './helpers/render'

afterEach(() => resetMessages())

const SHELLEY = makeBook({ id: 1, title: 'Frankenstein', author: 'Mary Shelley' })
const MEDITATIONS = makeBook({ id: 2, title: 'Meditations', author: 'Marcus Aurelius' })

function plan(overrides: Partial<HighlightImportPlan['books'][number]> = {}): HighlightImportPlan {
  return {
    filePath: 'C:/exports/annotations.json',
    source: 'calibre',
    books: [
      {
        sourceKey: '42',
        sourceTitle: 'Calibre book 42',
        sourceAuthor: null,
        bookId: null,
        newHighlights: 2,
        knownHighlights: 0,
        samples: ['Nothing is so painful to the human mind as a great and sudden change.'],
        ...overrides
      }
    ]
  }
}

function bridge(
  overrides = {},
  books = [SHELLEY, MEDITATIONS]
): Record<string, ReturnType<typeof vi.fn>> {
  const spies = {
    readHighlightExport: vi.fn(async () => plan()),
    importHighlights: vi.fn(async () => ({ imported: 2, skipped: 0, books: 1 }))
  }
  const merged = { ...spies, ...overrides }
  installBridge({ books }, merged)
  return merged
}

function kindlePlan(...books: [title: string, author: string | null][]): HighlightImportPlan {
  return {
    filePath: 'D:/documents/My Clippings.txt',
    source: 'kindle',
    books: books.map(([sourceTitle, sourceAuthor], index) => ({
      sourceKey: `kindle-${index}`,
      sourceTitle,
      sourceAuthor,
      bookId: null,
      newHighlights: 2,
      knownHighlights: 0,
      samples: ['A passage.']
    }))
  }
}

// The picker's button names its row and the book chosen for it.
async function choose(
  user: ReturnType<typeof userEvent.setup>,
  row: string,
  book: RegExp
): Promise<void> {
  await user.click(await screen.findByRole('button', { name: new RegExp(`^Book for ${row},`) }))
  await user.click(await screen.findByRole('option', { name: book }))
}

describe('starting an import from Data', () => {
  it('asks which book an unmatched Calibre book is', async () => {
    bridge()
    renderApp(<App />, { kind: 'data' })
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Choose file' }))

    expect(await screen.findByRole('heading', { name: 'Import highlights' })).toBeTruthy()
  })

  it('imports without asking when every book was matched before', async () => {
    const spies = bridge({ readHighlightExport: vi.fn(async () => plan({ bookId: 1 })) })
    renderApp(<App />, { kind: 'data' })
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Choose file' }))

    await waitFor(() =>
      expect(spies.importHighlights).toHaveBeenCalledWith('C:/exports/annotations.json', [
        { sourceKey: '42', bookId: 1 }
      ])
    )
    expect(await screen.findByText('Imported 2 highlights into 1 book')).toBeTruthy()
    // Nothing to decide, so the matching screen never appears.
    expect(screen.queryByRole('heading', { name: 'Import highlights', level: 1 })).toBeNull()
  })

  it('keeps the Calibre steps out of the way until they are asked for', async () => {
    bridge()
    renderApp(<App />, { kind: 'data' })
    const user = userEvent.setup()

    const steps = await screen.findByText('Where do I get that file?')
    expect(steps.closest('details')?.open).toBe(false)

    await user.click(steps)

    expect(steps.closest('details')?.open).toBe(true)
    expect(screen.getByText(/Browse annotations/)).toBeTruthy()
    expect(screen.getByText(/My Clippings\.txt/)).toBeTruthy()
  })

  it('still asks when the only matches are suggestions', async () => {
    const spies = bridge({
      readHighlightExport: vi.fn(async () => kindlePlan(['Frankenstein', 'Mary Shelley']))
    })
    renderApp(<App />, { kind: 'data' })
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Choose file' }))

    expect(await screen.findByRole('heading', { name: 'Import highlights' })).toBeTruthy()
    expect(spies.importHighlights).not.toHaveBeenCalled()
  })

  it('does nothing when the file picker is cancelled', async () => {
    const spies = bridge({ readHighlightExport: vi.fn(async () => null) })
    renderApp(<App />, { kind: 'data' })
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Choose file' }))

    await waitFor(() => expect(spies.readHighlightExport).toHaveBeenCalled())
    expect(spies.importHighlights).not.toHaveBeenCalled()
    expect(screen.queryByRole('heading', { name: 'Import highlights', level: 1 })).toBeNull()
  })

  it('says so when the file holds no highlights', async () => {
    bridge({
      readHighlightExport: vi.fn(async () => ({
        filePath: 'C:/empty.json',
        source: 'calibre',
        books: []
      }))
    })
    renderApp(<App />, { kind: 'data' })
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Choose file' }))

    expect(await screen.findByText('No highlights in that file')).toBeTruthy()
  })
})

describe('the matching screen', () => {
  it('shows Kindle title and author without guessing a match', async () => {
    bridge()
    const kindle: HighlightImportPlan = {
      filePath: 'D:/documents/My Clippings.txt',
      source: 'kindle',
      books: [
        {
          sourceKey: 'kindle-book-key',
          sourceTitle: "The Clockmaker's Map: A Field Guide",
          sourceAuthor: 'Mira Vale, Jon Bell',
          bookId: null,
          newHighlights: 2,
          knownHighlights: 0,
          samples: ['The brass compass pointed toward the mountains.']
        }
      ]
    }

    renderApp(<HighlightImport plan={kindle} />, { kind: 'import', plan: kindle })

    expect(await screen.findByText("The Clockmaker's Map: A Field Guide")).toBeTruthy()
    expect(screen.getByText('Mira Vale, Jon Bell')).toBeTruthy()
    expect(
      screen.getByRole('button', {
        name: "Book for The Clockmaker's Map: A Field Guide, Skip this one"
      })
    ).toBeTruthy()
    expect(screen.queryByText('Suggested')).toBeNull()
  })

  it('suggests the library book with the same title and author', async () => {
    const spies = bridge()
    const kindle = kindlePlan(['FRANKENSTEIN', 'Shelley, Mary'])
    renderApp(<HighlightImport plan={kindle} />, { kind: 'import', plan: kindle })
    const user = userEvent.setup()

    expect(
      await screen.findByRole('button', { name: 'Book for FRANKENSTEIN, Frankenstein' })
    ).toBeTruthy()
    expect(screen.getByText('Suggested')).toBeTruthy()
    expect(screen.getByText(/1 of 1 matched by the same title and author/)).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Import highlights' }))
    await waitFor(() =>
      expect(spies.importHighlights).toHaveBeenCalledWith('D:/documents/My Clippings.txt', [
        { sourceKey: 'kindle-0', bookId: 1 }
      ])
    )
  })

  it('suggests nothing for a near match or a title two library books share', async () => {
    bridge({}, [
      SHELLEY,
      MEDITATIONS,
      makeBook({ id: 3, title: 'Dracula', author: 'Bram Stoker' }),
      makeBook({ id: 4, title: 'Dracula', author: 'Bram Stoker' })
    ])
    const kindle = kindlePlan(
      ['Frankenstein: or, The Modern Prometheus', 'Mary Shelley'],
      ['Meditations', 'Aurelius'],
      ['Dracula', 'Bram Stoker'],
      ['Frankenstein', null]
    )
    renderApp(<HighlightImport plan={kindle} />, { kind: 'import', plan: kindle })

    expect(await screen.findAllByRole('button', { name: /, Skip this one$/ })).toHaveLength(4)
    expect(screen.queryByText('Suggested')).toBeNull()
  })

  it('lets you change a suggestion, which then stops being marked as one', async () => {
    const spies = bridge()
    const kindle = kindlePlan(['Frankenstein', 'Mary Shelley'])
    renderApp(<HighlightImport plan={kindle} />, { kind: 'import', plan: kindle })
    const user = userEvent.setup()

    await choose(user, 'Frankenstein', /Meditations/)

    expect(screen.queryByText('Suggested')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Import highlights' }))
    await waitFor(() =>
      expect(spies.importHighlights).toHaveBeenCalledWith('D:/documents/My Clippings.txt', [
        { sourceKey: 'kindle-0', bookId: 2 }
      ])
    )
  })

  it('shows the passages, since the export names no book', async () => {
    bridge()
    renderApp(<HighlightImport plan={plan()} />, { kind: 'import', plan: plan() })

    expect(await screen.findByText(/a great and sudden change/)).toBeTruthy()
    expect(screen.getByText('Calibre book 42')).toBeTruthy()
    expect(screen.getByText('2 new')).toBeTruthy()
  })

  it('imports nothing until a book is chosen', async () => {
    bridge()
    renderApp(<HighlightImport plan={plan()} />, { kind: 'import', plan: plan() })

    expect(
      (await screen.findByRole('button', { name: 'Import highlights' })).hasAttribute('disabled')
    ).toBe(true)
  })

  it('sends the book you chose', async () => {
    const spies = bridge()
    renderApp(<HighlightImport plan={plan()} />, { kind: 'import', plan: plan() })
    const user = userEvent.setup()

    await choose(user, 'Calibre book 42', /Meditations/)
    await user.click(screen.getByRole('button', { name: 'Import highlights' }))

    await waitFor(() =>
      expect(spies.importHighlights).toHaveBeenCalledWith('C:/exports/annotations.json', [
        { sourceKey: '42', bookId: 2 }
      ])
    )
  })

  it('leaves a book you skipped out of the import', async () => {
    const spies = bridge()
    const both: HighlightImportPlan = {
      filePath: 'C:/exports/annotations.json',
      source: 'calibre',
      books: [
        ...plan().books,
        {
          sourceKey: '21',
          sourceTitle: 'Calibre book 21',
          sourceAuthor: null,
          bookId: null,
          newHighlights: 1,
          knownHighlights: 0,
          samples: ['Very little is needed to make a happy life.']
        }
      ]
    }
    renderApp(<HighlightImport plan={both} />, { kind: 'import', plan: both })
    const user = userEvent.setup()

    await choose(user, 'Calibre book 42', /Shelley/)
    await user.click(screen.getByRole('button', { name: 'Import highlights' }))

    await waitFor(() =>
      expect(spies.importHighlights).toHaveBeenCalledWith('C:/exports/annotations.json', [
        { sourceKey: '42', bookId: 1 }
      ])
    )
  })

  it('starts from the match made on an earlier import', async () => {
    bridge()
    const known = plan({ bookId: 2, knownHighlights: 3 })
    renderApp(<HighlightImport plan={known} />, { kind: 'import', plan: known })

    expect(
      await screen.findByRole('button', { name: 'Book for Calibre book 42, Meditations' })
    ).toBeTruthy()
    expect(screen.getByText('2 new, 3 already imported')).toBeTruthy()
    // A match from an earlier import is not a guess.
    expect(screen.queryByText('Suggested')).toBeNull()
  })
})
