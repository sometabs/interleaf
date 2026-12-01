import type { Note } from '@shared/api'
import { NOTE_TAGS } from '@shared/noteTags'
import { toPlainText } from '@shared/plaintext'
import { useState, type ReactNode } from 'react'

import { relativeDate } from '../lib/dates'
import { useBooks, useNotes } from '../lib/queries'
import { useView } from '../lib/view'
import Empty from './Empty'
import FilterPicker from './FilterPicker'

/** The filter value standing for "has none of these" rather than "any". */
const NONE = 'none'

export default function Notes(): ReactNode {
  const { navigate } = useView()
  const { data: all = [], isPending } = useNotes()
  const { data: books = [] } = useBooks()

  // Reviews and quotes are notes too, and each has its own screen.
  const notes = all.filter((note) => note.kind === 'thought')
  const noteBookIds = new Set(notes.flatMap((note) => (note.bookId === null ? [] : [note.bookId])))
  const filterBooks = books.filter((book) => noteBookIds.has(book.id))
  const [filter, setFilter] = useState('')

  // `''` is "everything", `NONE` the absence of the thing. Not remembered
  // between visits: a stale filter is how a list looks empty for no reason.
  const [bookFilter, setBookFilter] = useState('')
  const [tagFilter, setTagFilter] = useState('')

  function newNote(): void {
    navigate({ kind: 'new-note' })
  }

  const titlesById = new Map(books.map((book) => [book.id, book.title]))

  function bookTitle(note: Note): string | null {
    if (note.bookId === null) return null
    return titlesById.get(note.bookId) ?? null
  }

  // In memory rather than through the FTS index, so it answers on the keystroke.
  const query = filter.trim().toLowerCase()

  const matching = notes.filter((note) => {
    if (
      bookFilter === NONE ? note.bookId !== null : bookFilter && note.bookId !== Number(bookFilter)
    )
      return false
    if (tagFilter === NONE ? note.tag !== null : tagFilter && note.tag !== tagFilter) return false
    if (!query) return true

    return [note.title, toPlainText(note.bodyMd), bookTitle(note) ?? '', note.tag ?? '']
      .join('\n')
      .toLowerCase()
      .includes(query)
  })

  const narrowed = query !== '' || bookFilter !== '' || tagFilter !== ''

  if (isPending) return <div className="h-full" />

  return (
    <div className="h-full overflow-y-auto px-8 pt-7 pb-16">
      <div className="mx-auto max-w-3xl">
        <header className="mb-6 flex items-center justify-between gap-4">
          <div>
            <h1 className="text-[22px]">Notes</h1>
            <p className="mt-0.5 text-[13px] text-ink-muted">
              {narrowed
                ? `${matching.length} of ${notes.length} ${notes.length === 1 ? 'note' : 'notes'}`
                : `${notes.length} ${notes.length === 1 ? 'note' : 'notes'} across your library`}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {notes.length > 0 && (
              <input
                className="field max-w-56"
                type="search"
                placeholder="Search notes…"
                aria-label="Search notes"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />
            )}
            <button type="button" className="btn btn-outline shrink-0" onClick={newNote}>
              New note
            </button>
          </div>
        </header>

        {notes.length > 0 && (
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <FilterPicker
              label="Filter by book"
              searchLabel="Search books"
              value={bookFilter}
              onChange={setBookFilter}
              active={bookFilter !== ''}
              options={[
                { value: '', label: 'All books' },
                { value: NONE, label: 'No book' },
                ...filterBooks.map((book) => ({
                  value: String(book.id),
                  label: book.title,
                  detail: book.author
                }))
              ]}
            />

            <FilterPicker
              label="Filter by tag"
              value={tagFilter}
              onChange={setTagFilter}
              active={tagFilter !== ''}
              options={[
                { value: '', label: 'All tags' },
                { value: NONE, label: 'Untagged' },
                ...NOTE_TAGS.map((name) => ({ value: name, label: name }))
              ]}
            />

            {narrowed && (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setFilter('')
                  setBookFilter('')
                  setTagFilter('')
                }}
              >
                Clear
              </button>
            )}
          </div>
        )}

        {notes.length === 0 ? (
          <Empty
            title="No notes yet"
            action={
              <button type="button" className="btn btn-primary" onClick={newNote}>
                Write your first note
              </button>
            }
          />
        ) : matching.length === 0 ? (
          <p className="py-8 text-center text-ink-muted">
            {query ? `Nothing matches “${filter.trim()}”.` : 'No notes match these filters.'}
          </p>
        ) : (
          <div className="flex flex-col divide-y divide-hairline">
            {matching.map((note) => (
              // The divider sits on this wrapper: on the rounded row it would curve at the ends.
              <div key={note.id} className="py-1">
                <button
                  type="button"
                  data-testid="note-row"
                  onClick={() => navigate({ kind: 'note', id: note.id })}
                  className="flex w-full flex-col gap-1 rounded-card px-3 py-2.5 text-left hover:bg-hover"
                >
                  <span className="flex items-baseline justify-between gap-3">
                    <span className={`truncate font-medium ${note.title ? '' : 'text-ink-faint'}`}>
                      {toPlainText(note.title) || 'Untitled'}
                    </span>
                    <span className="shrink-0 text-[11px] text-ink-faint">
                      {relativeDate(note.updatedAt)}
                    </span>
                  </span>

                  <span
                    className={`line-clamp-2 min-w-0 wrap-anywhere text-[13px] leading-snug ${
                      note.bodyMd.trim() ? 'text-ink-muted' : 'italic text-ink-faint'
                    }`}
                  >
                    {note.bodyMd.trim() ? toPlainText(note.bodyMd).slice(0, 200) : 'Empty note'}
                  </span>

                  <span className="flex items-center gap-2 text-[11px] text-ink-faint">
                    {bookTitle(note) && <span className="truncate">{bookTitle(note)}</span>}
                    {/* `ml-auto` rather than `justify-between`: the row is empty for an
                      untagged note with no book. */}
                    {note.tag && (
                      <span className="chip ml-auto shrink-0 text-[10px] tracking-wide">
                        {note.tag}
                      </span>
                    )}
                  </span>
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
