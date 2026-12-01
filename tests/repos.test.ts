import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import { createDatabase, MIGRATIONS } from '../src/main/db/database'
import * as books from '../src/main/repos/books'
import * as meta from '../src/main/repos/metadata'
import * as notes from '../src/main/repos/notes'
import { toPlainText } from '../src/shared/plaintext'

let db: Database.Database

beforeEach(() => {
  db = createDatabase(':memory:')
})

describe('migrations', () => {
  it('brings a fresh database to the current schema version', () => {
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length)
  })

  it('upgrades a database left at 12 and drops app_setting', () => {
    const old = new Database(':memory:')
    // Registered by hand because `createDatabase` would migrate past 12.
    old.function('strip_markdown', { deterministic: true }, (value: unknown) =>
      typeof value === 'string' ? toPlainText(value) : value
    )
    for (let version = 0; version < 12; version++) {
      old.exec(MIGRATIONS[version])
    }
    old.pragma('user_version = 12')
    old.prepare('INSERT INTO app_setting (key, value) VALUES (?, ?)').run('backup.lastAt', '1')

    applyPending(old)

    expect(old.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length)
    expect(tableExists(old, 'app_setting')).toBe(false)
    expect(tableExists(old, 'book')).toBe(true)
    expect(tableExists(old, 'note')).toBe(true)
  })

  it('adds edition identity without changing shelf books', () => {
    const old = createDatabase(':memory:', 15)
    old.prepare("INSERT INTO book (title) VALUES ('Being and Nothingness')").run()
    old.prepare("INSERT INTO book_candidate (olid, title) VALUES ('OL1W', 'A candidate')").run()

    old.exec(MIGRATIONS[15])

    const book = old.prepare('SELECT title, edition_olid FROM book').get() as {
      title: string
      edition_olid: string | null
    }
    expect(book).toEqual({ title: 'Being and Nothingness', edition_olid: null })
    expect(old.prepare('SELECT count(*) AS n FROM book_candidate').get() as { n: number }).toEqual({
      n: 0
    })
  })

  it('adds an empty priority queue without changing shelf books', () => {
    const old = createDatabase(':memory:', 16)
    old.prepare("INSERT INTO book (title) VALUES ('The Left Hand of Darkness')").run()

    old.exec(MIGRATIONS[16])

    expect(old.prepare('SELECT title, priority_position FROM book').get()).toEqual({
      title: 'The Left Hand of Darkness',
      priority_position: null
    })
  })

  it('turns the whole existing Want to read shelf into an ordered queue', () => {
    const old = createDatabase(':memory:', 17)
    old.prepare("INSERT INTO book (title, status) VALUES ('Dune', 'want')").run()
    old.prepare("INSERT INTO book (title, status) VALUES ('Solaris', 'want')").run()
    old.prepare("INSERT INTO book (title, status) VALUES ('Read', 'read')").run()

    old.exec(MIGRATIONS[17])

    expect(old.prepare('SELECT title, priority_position FROM book ORDER BY id').all()).toEqual([
      { title: 'Dune', priority_position: 1 },
      { title: 'Solaris', priority_position: 2 },
      { title: 'Read', priority_position: null }
    ])
  })

  it('drops unused genre and Calibre columns while keeping books, quotes and import matches', () => {
    const old = createDatabase(':memory:', 21)
    const bookId = Number(
      old.prepare("INSERT INTO book (title, genres) VALUES ('Dune', '[\"Fantasy\"]')").run()
        .lastInsertRowid
    )
    old
      .prepare(
        `INSERT INTO note (book_id, kind, title, body_md, import_source, import_key)
         VALUES (?, 'highlight', '', 'A passage', 'calibre', 'uuid-1')`
      )
      .run(bookId)
    old
      .prepare("INSERT INTO imported_book (source, source_key, book_id) VALUES ('calibre', '7', ?)")
      .run(bookId)

    old.exec(MIGRATIONS[21])

    const columns = (table: string): string[] =>
      (old.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name)
    expect(columns('book')).not.toContain('genres')
    expect(columns('note')).not.toContain('calibre_uuid')
    expect(tableExists(old, 'calibre_book')).toBe(false)
    expect(old.prepare('SELECT title FROM book').get()).toEqual({ title: 'Dune' })
    expect(old.prepare('SELECT import_key, body_md FROM note').get()).toEqual({
      import_key: 'uuid-1',
      body_md: 'A passage'
    })
    expect(old.prepare('SELECT source_key FROM imported_book').get()).toEqual({ source_key: '7' })
  })

  it('is idempotent when re-applied to an already-migrated database', () => {
    const before = db.pragma('user_version', { simple: true })
    expect(() => createDatabase(':memory:')).not.toThrow()
    expect(db.pragma('user_version', { simple: true })).toBe(before)
  })
})

describe('books', () => {
  it('round-trips a book through create and read', () => {
    const created = books.createBook(db, { title: 'The Dispossessed', author: 'Le Guin' })
    expect(created.id).toBeGreaterThan(0)
    expect(created.status).toBe('want')
    expect(books.getBook(db, created.id)).toEqual(created)
  })

  it('applies a partial patch without disturbing other columns', () => {
    const book = books.createBook(db, { title: 'Dune', author: 'Herbert' })
    const updated = books.updateBook(db, book.id, { status: 'read', rating: 5 })
    expect(updated).toMatchObject({ title: 'Dune', author: 'Herbert', status: 'read', rating: 5 })
  })

  it('ignores unknown patch keys rather than building bad SQL', () => {
    const book = books.createBook(db, { title: 'Dune' })
    // @ts-expect-error deliberately passing a key outside the whitelist
    const updated = books.updateBook(db, book.id, { nonsense: 1, title: 'Dune Messiah' })
    expect(updated?.title).toBe('Dune Messiah')
  })

  it('rejects an out-of-range rating at the schema level', () => {
    const book = books.createBook(db, { title: 'Dune' })
    expect(() => books.updateBook(db, book.id, { rating: 9 })).toThrow()
  })

  it('stores half stars and refuses anything finer', () => {
    const book = books.createBook(db, { title: 'Dune', rating: 3.5 })
    expect(books.getBook(db, book.id)?.rating).toBe(3.5)
    expect(books.updateBook(db, book.id, { rating: 4 })?.rating).toBe(4)
    expect(books.updateBook(db, book.id, { rating: 4.5 })?.rating).toBe(4.5)

    expect(() => books.updateBook(db, book.id, { rating: 3.7 })).toThrow(/whole or half star/)
    expect(() => books.createBook(db, { title: 'Emma', rating: 2.25 })).toThrow(
      /whole or half star/
    )
    expect(() => books.updateBook(db, book.id, { rating: 0.5 })).toThrow()
    expect(() => books.updateBook(db, book.id, { rating: 5.5 })).toThrow()
    expect(books.updateBook(db, book.id, { rating: null })?.rating).toBeNull()
  })

  it('appends every want-to-read book and lets the reader rearrange them', () => {
    const first = books.createBook(db, { title: 'Dune' })
    const second = books.createBook(db, { title: 'Solaris' })

    expect(first.priorityPosition).toBe(1)
    expect(second.priorityPosition).toBe(2)

    books.reorderPriority(db, [second.id, first.id])

    expect(books.getBook(db, second.id)?.priorityPosition).toBe(1)
    expect(books.getBook(db, first.id)?.priorityPosition).toBe(2)
  })

  it('removes a book from priority when it leaves Want to read', () => {
    const book = books.createBook(db, { title: 'Dune' })

    const updated = books.updateBook(db, book.id, { status: 'reading' })

    expect(updated?.priorityPosition).toBeNull()
  })

  it('appends a book when it moves into Want to read', () => {
    const first = books.createBook(db, { title: 'Dune' })
    const book = books.createBook(db, { title: 'Dune', status: 'read' })

    const updated = books.updateBook(db, book.id, { status: 'want' })

    expect(first.priorityPosition).toBe(1)
    expect(updated?.priorityPosition).toBe(2)
  })

  it('cascades deletion to the book notes', () => {
    const book = books.createBook(db, { title: 'Dune' })
    notes.createNote(db, { bookId: book.id, kind: 'review', bodyMd: 'good' })
    books.deleteBook(db, book.id)
    expect(notes.listNotes(db)).toHaveLength(0)
  })
})

describe('notes', () => {
  it('stores the label it was given', () => {
    const note = notes.createNote(db, { bodyMd: 'Great read', tag: 'THEORY' })
    expect(note.tag).toBe('THEORY')
  })

  it('starts untagged', () => {
    expect(notes.createNote(db, { bodyMd: 'Great read' }).tag).toBeNull()
  })

  it('changes and clears the label', () => {
    const note = notes.createNote(db, { bodyMd: 'x', tag: 'THEORY' })
    expect(notes.updateNote(db, note.id, { tag: 'SUMMARY' })?.tag).toBe('SUMMARY')
    expect(notes.updateNote(db, note.id, { tag: null })?.tag).toBeNull()
  })

  it('moves a quote to a new place only when asked', () => {
    const book = books.createBook(db, { title: 'Moved' })
    const quote = notes.createNote(db, {
      bookId: book.id,
      kind: 'highlight',
      bodyMd: 'short',
      location: 'epubcfi(/6/4!/4/2,/1:0,/1:5)'
    })
    expect(notes.updateNote(db, quote.id, { bodyMd: 'shorter' })?.location).toBe(quote.location)
    const moved = notes.updateNote(db, quote.id, {
      bodyMd: 'short and longer',
      location: 'epubcfi(/6/4!/4/2,/1:0,/1:16)'
    })
    expect(moved?.location).toBe('epubcfi(/6/4!/4/2,/1:0,/1:16)')
    expect(moved?.bodyMd).toBe('short and longer')
  })

  it('keeps the label when the body is edited', () => {
    const note = notes.createNote(db, { bodyMd: 'x', tag: 'SUMMARY' })
    expect(notes.updateNote(db, note.id, { bodyMd: 'y' })?.tag).toBe('SUMMARY')
  })

  it('refuses a label that is not on the list', () => {
    expect(notes.createNote(db, { bodyMd: 'x', tag: 'Nonsense' }).tag).toBeNull()
  })

  // A vault exported before labels were capitalised says `tag: Theory`.
  it('accepts a label written the way it used to be', () => {
    expect(notes.createNote(db, { bodyMd: 'x', tag: 'Theory' }).tag).toBe('THEORY')
    expect(notes.createNote(db, { bodyMd: 'y', tag: 'summary' }).tag).toBe('SUMMARY')
  })

  it('folds the case of a label given to an existing note', () => {
    const note = notes.createNote(db, { bodyMd: 'x' })
    expect(notes.updateNote(db, note.id, { tag: 'Theory' })?.tag).toBe('THEORY')
  })

  it('capitalises the labels already on disk', () => {
    const note = notes.createNote(db, { bodyMd: 'x', tag: 'THEORY' })
    db.prepare('UPDATE note SET tag = ? WHERE id = ?').run('Theory', note.id)
    const untagged = notes.createNote(db, { bodyMd: 'y' })

    // The migration alone: replaying the chain would re-run later ones too.
    db.exec(MIGRATIONS[7])

    expect(notes.getNote(db, note.id)?.tag).toBe('THEORY')
    expect(notes.getNote(db, untagged.id)?.tag).toBeNull()
  })

  it('no longer treats #hashtags in the prose as anything', () => {
    const note = notes.createNote(db, { bodyMd: 'Great read #scifi #utopia' })
    expect(note.tag).toBeNull()
    expect(note.bodyMd).toBe('Great read #scifi #utopia')
  })

  it('derives a title from the body when none is given', () => {
    const note = notes.createNote(db, { bodyMd: '# On Utopias\n\nbody' })
    expect(note.title).toBe('On Utopias')
  })

  it('never rewrites a title the user chose', () => {
    const note = notes.createNote(db, { title: 'My Title', bodyMd: '# Heading' })
    const updated = notes.updateNote(db, note.id, { bodyMd: '# Different Heading' })
    expect(updated?.title).toBe('My Title')
  })

  it('keeps an auto-derived title in step with the body', () => {
    const note = notes.createNote(db, { bodyMd: '# First Heading\n\nbody' })
    expect(note.title).toBe('First Heading')

    const updated = notes.updateNote(db, note.id, { bodyMd: '# Second Heading\n\nbody' })
    expect(updated?.title).toBe('Second Heading')
  })

  it('stops auto-deriving once the user sets a title explicitly', () => {
    const note = notes.createNote(db, { bodyMd: '# Auto' })
    notes.updateNote(db, note.id, { title: 'Chosen' })
    const updated = notes.updateNote(db, note.id, { bodyMd: '# Changed Again' })
    expect(updated?.title).toBe('Chosen')
  })

  it('allows only one review per book, with a readable error', () => {
    const book = books.createBook(db, { title: 'Dune' })
    notes.createNote(db, { bookId: book.id, kind: 'review', bodyMd: 'first' })
    expect(() =>
      notes.createNote(db, { bookId: book.id, kind: 'review', bodyMd: 'second' })
    ).toThrow(/already has a review/)
  })

  it('allows many thoughts on the same book', () => {
    const book = books.createBook(db, { title: 'Dune' })
    notes.createNote(db, { bookId: book.id, bodyMd: 'one' })
    notes.createNote(db, { bookId: book.id, bodyMd: 'two' })
    expect(notes.listNotes(db, book.id)).toHaveLength(2)
  })

  it('separates free-floating notes from book notes', () => {
    const book = books.createBook(db, { title: 'Dune' })
    notes.createNote(db, { bookId: book.id, bodyMd: 'attached' })
    notes.createNote(db, { bodyMd: 'floating' })
    expect(notes.listNotes(db, null)).toHaveLength(1)
    expect(notes.listNotes(db)).toHaveLength(2)
  })

  it('deletes one kind of writing from one book only', () => {
    const dune = books.createBook(db, { title: 'Dune' })
    const solaris = books.createBook(db, { title: 'Solaris' })
    notes.createNote(db, { bookId: dune.id, bodyMd: 'Dune note' })
    notes.createNote(db, { bookId: dune.id, kind: 'highlight', bodyMd: 'Dune quote' })
    notes.createNote(db, { bookId: dune.id, kind: 'review', bodyMd: 'Dune review' })
    notes.createNote(db, { bookId: solaris.id, kind: 'highlight', bodyMd: 'Solaris quote' })

    expect(notes.deleteBookNotes(db, dune.id, 'highlight')).toBe(1)
    expect(
      notes
        .listNotes(db, dune.id)
        .map((note) => note.kind)
        .sort()
    ).toEqual(['review', 'thought'])
    expect(notes.listNotes(db, solaris.id)).toHaveLength(1)
  })
})

describe('candidate languages', () => {
  function harvested(olid: string, languages: string[], source: string): meta.CandidateRow {
    return {
      olid,
      editionOlid: null,
      isbn: null,
      title: `Book ${olid}`,
      author: 'Someone',
      subjects: ['science fiction'],
      description: null,
      coverId: null,
      pageCount: null,
      publishedYear: null,
      source,
      languages
    }
  }

  it('stores and returns the codes a harvest reported', () => {
    meta.upsertCandidates(db, [harvested('OL1W', ['eng', 'fre'], 'author:Someone')])

    expect(meta.scorableCandidates(db)[0].languages).toEqual(['eng', 'fre'])
  })

  it('keeps the selected edition details together', () => {
    const row = harvested('OL1W', ['eng'], 'author:Someone')
    row.editionOlid = 'OL10M'
    row.isbn = '9780000000001'
    row.pageCount = 320
    row.publishedYear = 1999
    row.coverId = 77

    meta.upsertCandidates(db, [row])

    expect(meta.scorableCandidates(db)[0]).toMatchObject({
      editionOlid: 'OL10M',
      isbn: '9780000000001',
      pageCount: 320,
      publishedYear: 1999,
      coverId: 77
    })
  })

  it('does not let a targeted result replace an existing edition snapshot', () => {
    const original = harvested('OL1W', ['eng'], 'subject:science fiction')
    original.title = 'The displayed edition'
    original.editionOlid = 'OL10M'
    original.isbn = 'first-isbn'
    original.coverId = 10
    original.pageCount = 300
    original.publishedYear = 2001

    const targeted = harvested('OL1W', ['eng'], 'author:Someone')
    targeted.title = 'A different nested edition'
    targeted.editionOlid = 'OL20M'
    targeted.isbn = 'second-isbn'
    targeted.coverId = 20
    targeted.pageCount = 400
    targeted.publishedYear = 2002

    meta.upsertCandidates(db, [original])
    meta.upsertCandidates(db, [targeted])

    expect(meta.scorableCandidates(db)[0]).toMatchObject({
      title: 'The displayed edition',
      editionOlid: 'OL10M',
      isbn: 'first-isbn',
      coverId: 10,
      pageCount: 300,
      publishedYear: 2001
    })
  })

  it('reads a row migrated from before the column existed as unknown', () => {
    meta.upsertCandidates(db, [harvested('OL1W', [], 'subject:x')])
    db.prepare('UPDATE book_candidate SET languages = NULL').run()

    // Null rather than '[]': the shape the migration leaves behind.
    expect(meta.scorableCandidates(db)[0].languages).toEqual([])
  })

  it('does not erase known languages when a later result is sparse', () => {
    meta.upsertCandidates(db, [harvested('OL1W', ['jpn'], 'author:Someone')])
    meta.upsertCandidates(db, [harvested('OL1W', [], 'subject:science fiction')])

    expect(meta.scorableCandidates(db)[0].languages).toEqual(['jpn'])
  })

  it('still updates languages when a later harvest actually knows some', () => {
    meta.upsertCandidates(db, [harvested('OL1W', ['jpn'], 'subject:x')])
    meta.upsertCandidates(db, [harvested('OL1W', ['jpn', 'eng'], 'author:Someone')])

    expect(meta.scorableCandidates(db)[0].languages).toEqual(['jpn', 'eng'])
  })
})

describe('metadata refreshes', () => {
  it('stores an empty Open Library refresh instead of overruling it', () => {
    const book = books.createBook(db, { title: 'Beyond Good and Evil' })
    meta.saveBookMetadata(db, book.id, {
      subjects: ['Philosophy', 'Ethics'],
      description: 'A critique of traditional morality.'
    })

    meta.saveBookMetadata(db, book.id, { subjects: [], description: null })

    expect(meta.getBookMetadata(db, book.id)).toMatchObject({
      subjects: [],
      description: null
    })
  })

  it('does not erase known candidate subjects when a later result is sparse', () => {
    const row = (subjects: string[]): meta.CandidateRow => ({
      olid: 'OL1W',
      editionOlid: null,
      isbn: null,
      title: 'A book',
      author: 'Someone',
      subjects,
      description: null,
      coverId: null,
      pageCount: null,
      publishedYear: null,
      source: 'genre:philosophy',
      languages: ['eng']
    })

    meta.upsertCandidates(db, [row(['Philosophy', 'Ethics'])])
    meta.upsertCandidates(db, [row([])])

    expect(meta.scorableCandidates(db)[0].subjects).toEqual(['Philosophy', 'Ethics'])
  })
})

describe('duplicate candidates', () => {
  function candidate(olid: string, author = 'Jane Austen'): meta.CandidateRow {
    return {
      olid,
      editionOlid: null,
      isbn: null,
      title: 'Pride and Prejudice',
      author,
      subjects: ['Romance'],
      description: null,
      coverId: null,
      pageCount: null,
      publishedYear: null,
      source: 'genre:romance',
      languages: ['eng']
    }
  }

  it('shows one copy of the same title and author', () => {
    meta.upsertCandidates(db, [candidate('OL1W'), candidate('OL2W')])

    expect(meta.scorableCandidates(db)).toHaveLength(1)
  })

  it('keeps the first duplicate instead of reranking by metadata richness', () => {
    const first = candidate('OL1W')
    const later = candidate('OL2W')
    later.description = 'A richer description.'
    later.subjects = ['Romance', 'England', 'Courtship']
    later.coverId = 99

    meta.upsertCandidates(db, [first, later])

    expect(meta.scorableCandidates(db)[0].olid).toBe('OL1W')
  })

  it('does not collapse different authors who used the same title', () => {
    meta.upsertCandidates(db, [candidate('OL1W'), candidate('OL2W', 'Another Writer')])

    expect(meta.scorableCandidates(db)).toHaveLength(2)
  })

  it('keeps a dismissed duplicate from returning under another work id', () => {
    meta.upsertCandidates(db, [candidate('OL1W')])
    meta.recordFeedback(db, 'OL1W', 'dismissed')
    meta.upsertCandidates(db, [candidate('OL2W')])

    expect(meta.scorableCandidates(db)).toEqual([])
  })

  it('keeps a dismissed title variant from returning under another work id', () => {
    const short = candidate('OL1W', 'Albert Camus')
    short.title = 'The Myth of Sisyphus'
    meta.upsertCandidates(db, [short])
    meta.recordFeedback(db, 'OL1W', 'dismissed')

    const collection = candidate('OL2W', 'Albert Camus')
    collection.title = 'The Myth of Sisyphus and Other Essays'
    meta.upsertCandidates(db, [collection])

    expect(meta.scorableCandidates(db)).toEqual([])
  })

  it('hides a separately catalogued shorter title already contained in the library', () => {
    books.createBook(db, {
      title: 'The Myth of Sisyphus and Other Essays',
      author: 'Albert Camus',
      olid: 'OL1230690W'
    })
    const duplicate = candidate('OL1230601W', 'Albert Camus')
    duplicate.title = 'The Myth of Sisyphus'
    meta.upsertCandidates(db, [duplicate])

    expect(meta.scorableCandidates(db)).toEqual([])
  })

  it('matches the author however the name is ordered or accented', () => {
    books.createBook(db, {
      title: 'The Myth of Sisyphus and Other Essays',
      author: 'Camus, Albért'
    })
    const duplicate = candidate('OL1230601W', 'Albert Camus')
    duplicate.title = 'The Myth of Sisyphus'
    meta.upsertCandidates(db, [duplicate])

    expect(meta.scorableCandidates(db)).toEqual([])
  })

  it('does not hide a one-word series title inside a sequel', () => {
    books.createBook(db, { title: 'Dune', author: 'Frank Herbert', olid: 'OL1W' })
    const sequel = candidate('OL2W', 'Frank Herbert')
    sequel.title = 'Dune Messiah'
    meta.upsertCandidates(db, [sequel])

    expect(meta.scorableCandidates(db).map((book) => book.title)).toEqual(['Dune Messiah'])
  })

  it('does not collapse similar titles written by different authors', () => {
    books.createBook(db, {
      title: 'The Myth of Sisyphus and Other Essays',
      author: 'Albert Camus'
    })
    const otherAuthor = candidate('OL2W', 'Another Writer')
    otherAuthor.title = 'The Myth of Sisyphus'
    meta.upsertCandidates(db, [otherAuthor])

    expect(meta.scorableCandidates(db)).toHaveLength(1)
  })

  it('collapses title variants inside the candidate pool', () => {
    const short = candidate('OL1W', 'Albert Camus')
    short.title = 'The Myth of Sisyphus'
    const collection = candidate('OL2W', 'Albert Camus')
    collection.title = 'The Myth of Sisyphus and Other Essays'
    meta.upsertCandidates(db, [short, collection])

    expect(meta.scorableCandidates(db).map((book) => book.olid)).toEqual(['OL1W'])
  })
})

describe('the candidate pool cleanup', () => {
  it('replaces stale candidates after a complete harvest', () => {
    const row = (olid: string): meta.CandidateRow => ({
      olid,
      editionOlid: null,
      isbn: null,
      title: `Book ${olid}`,
      author: 'Someone',
      subjects: ['science fiction'],
      description: null,
      coverId: null,
      pageCount: null,
      publishedYear: null,
      source: 'subjects:science_fiction+politics',
      languages: ['eng']
    })

    meta.upsertCandidates(db, [row('OLD')])
    meta.replaceCandidates(db, [row('NEW')])

    expect(meta.scorableCandidates(db).map((candidate) => candidate.olid)).toEqual(['NEW'])
  })

  it('empties a pool carried over from before the fix', () => {
    meta.upsertCandidates(db, [
      {
        olid: 'OL846513W',
        editionOlid: null,
        isbn: null,
        title: 'Os Maias',
        author: 'Eça de Queiroz',
        subjects: [],
        description: null,
        coverId: 104218,
        pageCount: null,
        publishedYear: null,
        source: 'subject:portuguese fiction',
        languages: ['eng']
      }
    ])
    expect(meta.scorableCandidates(db)).toHaveLength(1)

    // The migration alone: replaying the chain would re-run later ones too.
    db.exec(MIGRATIONS[5])

    expect(meta.scorableCandidates(db)).toHaveLength(0)
  })

  it('keeps every dismissal, so a refused book stays refused', () => {
    meta.recordFeedback(db, 'OL846513W', 'dismissed')

    db.exec(MIGRATIONS[5])

    const kept = db
      .prepare("SELECT count(*) AS n FROM rec_feedback WHERE action = 'dismissed'")
      .get() as { n: number }
    expect(kept.n).toBe(1)
  })

  it('leaves the library alone', () => {
    books.createBook(db, { title: 'Dark Matter', author: 'Blake Crouch' })

    db.exec(MIGRATIONS[5])

    expect(books.listBooks(db)).toHaveLength(1)
  })
})

describe('a candidate harvested again', () => {
  function harvested(title: string, coverId: number | null): meta.CandidateRow {
    return {
      olid: 'OL1W',
      editionOlid: null,
      isbn: null,
      title,
      author: 'Fyodor Dostoyevsky',
      subjects: ['russian literature'],
      description: null,
      coverId,
      pageCount: null,
      publishedYear: null,
      source: 'author:Fyodor Dostoyevsky',
      languages: ['eng']
    }
  }

  it('keeps the first displayed title', () => {
    meta.upsertCandidates(db, [harvested('Братья Карамазовы', 1)])
    meta.upsertCandidates(db, [harvested('The Brothers Karamazov', 2)])

    expect(meta.scorableCandidates(db)[0].title).toBe('Братья Карамазовы')
  })

  it('does not let a targeted search replace an already displayed title', () => {
    meta.upsertCandidates(db, [harvested('Os Maias', 1)])
    meta.upsertCandidates(db, [harvested('The maias', 2)])

    expect(meta.scorableCandidates(db)[0].title).toBe('Os Maias')
  })

  it('keeps the cover paired with the first displayed title', () => {
    meta.upsertCandidates(db, [harvested('Братья Карамазовы', 1)])
    meta.upsertCandidates(db, [harvested('The Brothers Karamazov', 2)])

    expect(meta.scorableCandidates(db)[0].coverId).toBe(1)
  })

  it('does not erase a known cover when a later result has none', () => {
    meta.upsertCandidates(db, [harvested('Братья Карамазовы', 1)])
    meta.upsertCandidates(db, [harvested('The Brothers Karamazov', null)])

    expect(meta.scorableCandidates(db)[0].coverId).toBe(1)
  })

  it('preserves a known cover across sparse repeated results', () => {
    meta.upsertCandidates(db, [harvested('The Brothers Karamazov', 1)])
    meta.upsertCandidates(db, [harvested('The Brothers Karamazov', null)])

    expect(meta.scorableCandidates(db)[0].coverId).toBe(1)
  })
})

describe('the update whitelist', () => {
  function make(): number {
    return books.createBook(db, { title: 'The Dispossessed' }).id
  }

  it('applies the fields it knows', () => {
    const id = make()
    expect(books.updateBook(db, id, { title: 'Renamed', rating: 5 })).toMatchObject({
      title: 'Renamed',
      rating: 5
    })
  })

  // `k in BOOK_COLUMNS` is true for every Object.prototype key, so these would
  // pass the filter and interpolate a function's source into the SET clause.
  it('ignores keys inherited from Object.prototype', () => {
    const id = make()

    for (const key of ['toString', 'constructor', 'valueOf', 'hasOwnProperty']) {
      const patch = { [key]: 'x' } as unknown as Parameters<typeof books.updateBook>[2]
      expect(() => books.updateBook(db, id, patch), key).not.toThrow()
    }

    expect(books.getBook(db, id)?.title).toBe('The Dispossessed')
  })

  it('ignores a __proto__ key without polluting anything', () => {
    const id = make()
    const patch = JSON.parse('{"__proto__":{"polluted":true},"title":"Still fine"}')

    expect(() => books.updateBook(db, id, patch)).not.toThrow()
    expect(books.getBook(db, id)?.title).toBe('Still fine')
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
})

function applyPending(db: Database.Database): void {
  const current = db.pragma('user_version', { simple: true }) as number
  for (let version = current; version < MIGRATIONS.length; version++) {
    db.exec(MIGRATIONS[version])
    db.pragma(`user_version = ${version + 1}`)
  }
}

function tableExists(db: Database.Database, name: string): boolean {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
    undefined
  )
}
