import type { Book, HighlightImportPlan } from '@shared/api'
import { useMemo, useState, type ReactNode } from 'react'

import { importSummary } from '../lib/highlights'
import { notify } from '../lib/feedback'
import { useBooks, useImportHighlights } from '../lib/queries'
import { SCREEN_NAMES, useView } from '../lib/view'
import Empty from './Empty'
import FilterPicker from './FilterPicker'

const NONE = ''

function words(value: string): string[] {
  return (
    value
      .normalize('NFKD')
      .replace(/\p{Diacritic}/gu, '')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  )
}

// Exact title and author only, ignoring case, accents, punctuation and name order: a wrong
// guess would file highlights under another book, so near misses are left to the reader.
function identity(title: string, author: string | null): string | null {
  const name = words(author ?? '').sort()
  return name.length ? `${words(title).join(' ')}\n${name.join(' ')}` : null
}

function suggestions(plan: HighlightImportPlan, books: Book[]): Map<string, number> {
  const byIdentity = new Map<string, number[]>()
  for (const book of books) {
    const key = identity(book.title, book.author)
    if (key) byIdentity.set(key, [...(byIdentity.get(key) ?? []), book.id])
  }
  const found = new Map<string, number>()
  for (const book of plan.books) {
    const key = book.bookId === null ? identity(book.sourceTitle, book.sourceAuthor) : null
    const matches = key ? byIdentity.get(key) : undefined
    if (matches?.length === 1) found.set(book.sourceKey, matches[0])
  }
  return found
}

interface Props {
  plan: HighlightImportPlan
}

export default function HighlightImport({ plan }: Props): ReactNode {
  const { navigate, previous, back } = useView()
  const { data: books = [] } = useBooks()
  const runImport = useImportHighlights()
  const sourceName = plan.source === 'kindle' ? 'Kindle' : 'Calibre'

  const suggested = useMemo(() => suggestions(plan, books), [plan, books])
  const [picked, setPicked] = useState<Record<string, string>>({})
  const choice = Object.fromEntries(
    plan.books.map((book) => [
      book.sourceKey,
      picked[book.sourceKey] ??
        book.bookId?.toString() ??
        suggested.get(book.sourceKey)?.toString() ??
        NONE
    ])
  )
  const options = useMemo(
    () => [
      { value: NONE, label: 'Skip this one' },
      ...[...books]
        .sort((a, b) => a.title.localeCompare(b.title))
        .map((book) => ({ value: book.id.toString(), label: book.title, detail: book.author }))
    ],
    [books]
  )

  const links = plan.books
    .filter((book) => choice[book.sourceKey] !== NONE)
    .map((book) => ({ sourceKey: book.sourceKey, bookId: Number(choice[book.sourceKey]) }))

  const chosen = new Set(links.map((link) => link.sourceKey))
  const total = plan.books
    .filter((book) => chosen.has(book.sourceKey))
    .reduce((sum, book) => sum + book.newHighlights, 0)

  const autoMatched = plan.books.filter(
    (book) =>
      picked[book.sourceKey] === undefined && book.bookId === null && suggested.has(book.sourceKey)
  ).length

  async function onImport(): Promise<void> {
    const result = await runImport.mutateAsync({ filePath: plan.filePath, links })
    notify(importSummary(result))
    navigate({ kind: 'data' })
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-2xl flex-col gap-6 px-8 py-10">
        <div>
          <button
            type="button"
            className="btn btn-ghost -ml-2 mb-4"
            onClick={() => (previous ? back() : navigate({ kind: 'data' }))}
          >
            ← {previous ? SCREEN_NAMES[previous.kind] : 'Data'}
          </button>

          <h1 className="text-[22px] font-semibold tracking-tight">Import highlights</h1>
          <p className="mt-1 text-[13px] text-ink-muted">
            Match each {sourceName} book to a book in your library. Anything left unmatched is
            skipped, and every match is remembered for next time.
          </p>
          {autoMatched > 0 && (
            <p className="mt-3 text-[12px] text-ink-faint">
              {autoMatched} of {plan.books.length} matched by the same title and author. Check them
              before importing.
            </p>
          )}
        </div>

        {plan.books.length === 0 ? (
          <Empty title="No highlights in that file." />
        ) : (
          <div className="flex flex-col gap-2">
            {plan.books.map((book) => (
              <div
                key={book.sourceKey}
                data-testid="import-book"
                className="flex flex-col gap-3 rounded-card border border-hairline bg-surface px-4 py-3"
              >
                <div className="flex items-baseline justify-between gap-4">
                  <div className="min-w-0">
                    <p className="truncate text-[14px]">{book.sourceTitle}</p>
                    {book.sourceAuthor && (
                      <p className="truncate text-[12px] text-ink-muted">{book.sourceAuthor}</p>
                    )}
                  </div>
                  <p className="shrink-0 text-[12px] text-ink-faint">
                    {book.newHighlights} new
                    {book.knownHighlights > 0 && `, ${book.knownHighlights} already imported`}
                  </p>
                </div>

                <ul className="flex flex-col gap-1">
                  {book.samples.map((sample, index) => (
                    <li
                      key={index}
                      className="line-clamp-2 border-l-2 border-hairline pl-3 text-[13px] leading-snug text-ink-muted italic"
                    >
                      {sample}
                    </li>
                  ))}
                </ul>

                <div className="flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <FilterPicker
                      wide
                      label={`Book for ${book.sourceTitle}`}
                      searchLabel="Search your library"
                      options={options}
                      value={choice[book.sourceKey]}
                      active={choice[book.sourceKey] !== NONE}
                      onChange={(value) =>
                        setPicked((current) => ({ ...current, [book.sourceKey]: value }))
                      }
                    />
                  </div>
                  {picked[book.sourceKey] === undefined &&
                    book.bookId === null &&
                    suggested.has(book.sourceKey) && (
                      <span className="shrink-0 rounded-control bg-accent-soft px-2 py-0.5 text-[11px] text-accent">
                        Suggested
                      </span>
                    )}
                </div>
              </div>
            ))}
          </div>
        )}

        {plan.books.length > 0 && (
          <div className="flex items-center justify-end gap-3">
            <p className="text-[13px] text-ink-muted">
              {total === 0 ? 'Nothing selected' : `${total} to import`}
            </p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={onImport}
              disabled={links.length === 0 || runImport.isPending}
            >
              {runImport.isPending ? 'Importing…' : 'Import highlights'}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
