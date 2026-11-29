import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, type RenderResult } from '@testing-library/react'
import type { ReactElement, ReactNode } from 'react'
import { vi } from 'vitest'

import type {
  Book,
  InterleafApi,
  InterleafBridge,
  HarvestProgress,
  MetadataRefreshProgress,
  ReadingGoal,
  UpdateState,
  SemanticProgress,
  Note
} from '../../src/shared/api'
import { EMPTY_BOOKSHELF_LAYOUT, type BookshelfLayout } from '../../src/shared/bookshelf'
import type { ReaderLook } from '../../src/shared/readerLook'
import { fail } from '../../src/renderer/src/lib/feedback'
import { SettingsProvider } from '../../src/renderer/src/lib/settings'
import { ViewProvider, type View } from '../../src/renderer/src/lib/view'

export function makeBook(overrides: Partial<Book> = {}): Book {
  return {
    id: 1,
    title: 'The Dispossessed',
    author: 'Ursula K. Le Guin',
    isbn: null,
    editionOlid: null,
    olid: null,
    coverPath: null,
    pageCount: null,
    publishedYear: null,
    status: 'want',
    rating: null,
    startedAt: null,
    finishedAt: null,
    priorityPosition: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

export function makeNote(overrides: Partial<Note> = {}): Note {
  return {
    id: 10,
    bookId: null,
    kind: 'thought',
    title: 'On walls',
    bodyMd: 'The wall was ambiguous.',
    createdAt: 0,
    updatedAt: Math.floor(Date.now() / 1000),
    tag: null,
    location: null,
    ...overrides
  }
}

// A fake preload bridge over in-memory arrays: writes are visible to the next
// read, as they are in the real repositories.
export interface FakeBridge {
  books: Book[]
  notes: Note[]
  bookshelf: BookshelfLayout | null
  readerLook: ReaderLook | null
  goals: ReadingGoal[]
  created: unknown[]
  deleted: number[]
  emitHarvestProgress: (progress: HarvestProgress) => void
  emitMetadataRefreshProgress: (progress: MetadataRefreshProgress) => void
  emitSemanticProgress: (progress: SemanticProgress) => void
  emitUpdateState: (state: UpdateState) => void
}

export function installBridge(
  initial: {
    books?: Book[]
    notes?: Note[]
    bookshelf?: BookshelfLayout
    readerLook?: ReaderLook
    goals?: ReadingGoal[]
  } = {},
  overrides: Partial<InterleafApi> = {}
): FakeBridge {
  const listeners = new Set<(progress: HarvestProgress) => void>()
  const metadataListeners = new Set<(progress: MetadataRefreshProgress) => void>()
  const semanticListeners = new Set<(progress: SemanticProgress) => void>()
  const updateListeners = new Set<(state: UpdateState) => void>()

  const state: FakeBridge = {
    books: initial.books ?? [],
    notes: initial.notes ?? [],
    bookshelf: initial.bookshelf ?? null,
    readerLook: initial.readerLook ?? null,
    goals: initial.goals ?? [],
    created: [],
    deleted: [],
    emitHarvestProgress: (progress) => {
      for (const listener of listeners) listener(progress)
    },
    emitMetadataRefreshProgress: (progress) => {
      for (const listener of metadataListeners) listener(progress)
    },
    emitSemanticProgress: (progress) => {
      for (const listener of semanticListeners) listener(progress)
    },
    emitUpdateState: (update) => {
      for (const listener of updateListeners) listener(update)
    }
  }
  let nextId = 90

  const bridge: Partial<InterleafBridge> = {
    onHarvestProgress: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    onMetadataRefreshProgress: (listener) => {
      metadataListeners.add(listener)
      return () => metadataListeners.delete(listener)
    },
    onSemanticProgress: (listener) => {
      semanticListeners.add(listener)
      return () => semanticListeners.delete(listener)
    },
    onUpdateState: (listener) => {
      updateListeners.add(listener)
      return () => updateListeners.delete(listener)
    },
    getUpdateState: async () => ({ kind: 'idle' }),
    checkForUpdates: async () => ({ kind: 'checking' }),
    restartToUpdate: async () => {},

    listBooks: async () => state.books.map((book) => ({ ...book })),
    getBookshelfLayout: async () => state.bookshelf ?? EMPTY_BOOKSHELF_LAYOUT,
    getReaderLook: async () => state.readerLook,
    saveReaderLook: async (look) => {
      state.readerLook = look
      return look
    },
    listReadingGoals: async () => state.goals.map((goal) => ({ ...goal })),
    listBookFiles: async () => [],
    recentReading: async () => [],
    readingTimeSummary: async () => ({
      anySessions: false,
      yearSeconds: 0,
      weekSeconds: 0,
      usualSessionSeconds: null,
      weeks: [],
      topBooks: []
    }),
    bookReadingTime: async () => ({ seconds: 0, sessions: 0 }),
    recordReadingSession: async () => {},
    getBackupStatus: async () => ({ folder: 'C:/backups', isDefault: true, latestAt: null }),
    getReadingPosition: async () => null,
    setReadingGoal: async (year, books) => {
      state.goals = state.goals.filter((goal) => goal.year !== year)
      if (books !== null) state.goals.push({ year, books })
    },
    saveBookshelfLayout: async (layout) => {
      state.bookshelf = layout
      return layout
    },
    listNotes: async (bookId?: number | null) =>
      state.notes
        .filter((note) => bookId === undefined || note.bookId === bookId)
        .map((note) => ({ ...note })),
    getNote: async (id: number) => state.notes.find((note) => note.id === id) ?? null,
    getBookMetadata: async () => null,
    getAppDiagnostics: async () => ({
      version: 'test',
      schemaVersion: 0,
      dataDirectory: '',
      advancedModelInstalled: false
    }),
    search: async () => [],
    getRecommendations: async () => [],
    refreshAllMetadata: async () => ({
      refreshed: state.books.length,
      failures: [],
      cancelled: false,
      offline: false
    }),
    retryMetadataRefresh: async (bookIds) => ({
      refreshed: bookIds.length,
      failures: [],
      cancelled: false,
      offline: false
    }),
    cancelMetadataRefresh: async () => {},

    createBook: async (input) => {
      const status = input.status ?? 'want'
      const book = makeBook({
        ...input,
        id: nextId++,
        status,
        priorityPosition:
          status === 'want'
            ? Math.max(0, ...state.books.map((candidate) => candidate.priorityPosition ?? 0)) + 1
            : null
      })
      state.books.push(book)
      state.created.push(input)
      return book
    },
    updateBook: async (id, patch) => {
      const index = state.books.findIndex((book) => book.id === id)
      if (index === -1) return null
      state.books[index] = { ...state.books[index], ...patch }
      if (patch.status === 'want' && state.books[index].priorityPosition === null) {
        state.books[index].priorityPosition =
          Math.max(0, ...state.books.map((candidate) => candidate.priorityPosition ?? 0)) + 1
      } else if (patch.status !== undefined && patch.status !== 'want') {
        state.books[index].priorityPosition = null
      }
      return { ...state.books[index] }
    },
    reorderPriority: async (bookIds) => {
      bookIds.forEach((id, index) => {
        const book = state.books.find((candidate) => candidate.id === id)
        if (book) book.priorityPosition = index + 1
      })
    },
    deleteBook: async (id) => {
      state.deleted.push(id)
      state.books = state.books.filter((book) => book.id !== id)
    },
    createNote: async (input) => {
      const note = makeNote({
        id: nextId++,
        bookId: input.bookId ?? null,
        kind: input.kind ?? 'thought',
        title: input.title ?? '',
        bodyMd: input.bodyMd ?? '',
        location: input.location ?? null
      })
      state.notes.push(note)
      state.created.push(input)
      return note
    },
    updateNote: async (id, patch) => {
      const index = state.notes.findIndex((note) => note.id === id)
      if (index === -1) return null
      state.notes[index] = { ...state.notes[index], ...patch }
      return { ...state.notes[index] }
    },
    deleteNote: async (id) => {
      state.deleted.push(id)
      state.notes = state.notes.filter((note) => note.id !== id)
    },
    deleteBookNotes: async (bookId, kind) => {
      const before = state.notes.length
      state.notes = state.notes.filter((note) => note.bookId !== bookId || note.kind !== kind)
      return before - state.notes.length
    },

    ...overrides
  }

  vi.stubGlobal('window', window)
  ;(window as unknown as { interleaf: unknown }).interleaf = bridge
  return state
}

function Providers({
  children,
  initialView
}: {
  children: ReactNode
  initialView?: View
}): ReactNode {
  const client = new QueryClient({
    mutationCache: undefined,
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: 0 },
      mutations: { retry: false, onError: (error) => fail(error) }
    }
  })

  return (
    <QueryClientProvider client={client}>
      <ViewProvider initial={initialView}>
        <SettingsProvider>{children}</SettingsProvider>
      </ViewProvider>
    </QueryClientProvider>
  )
}

export function renderApp(ui: ReactElement, initialView?: View): RenderResult {
  return render(ui, {
    wrapper: ({ children }) => <Providers initialView={initialView}>{children}</Providers>
  })
}
