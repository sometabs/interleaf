import type { Database } from 'better-sqlite3'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createDatabase } from '../src/main/db/database'
import { createBook, listBooks, updateBook } from '../src/main/repos/books'
import { getBookshelfLayout, saveBookshelfLayout } from '../src/main/repos/bookshelf'
import { getReaderLook, saveReaderLook } from '../src/main/repos/readerLook'
import { DEFAULT_LOOK } from '../src/shared/readerLook'
import { createNote, listNotes } from '../src/main/repos/notes'
import { setBookFile } from '../src/main/repos/bookFiles'
import {
  AutomaticBackups,
  BACKUP_INTERVAL,
  latestRecoverySnapshot
} from '../src/main/services/automaticBackups'
import { DB_NAME, restoreBackup, verifySnapshot } from '../src/main/services/backup'

vi.mock('fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('fs')>()
  return { ...fs, renameSync: vi.fn(fs.renameSync) }
})

let directory: string
let root: string
let covers: string
let db: Database
let backups: AutomaticBackups

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-13T12:00:00Z'))
  directory = mkdtempSync(join(tmpdir(), 'interleaf-auto-backup-'))
  root = join(directory, 'backups')
  covers = join(directory, 'covers')
  mkdirSync(covers)
  db = createDatabase(join(directory, DB_NAME))
  backups = new AutomaticBackups(root, covers)
  backups.start(db)
})

afterEach(() => {
  backups.stop()
  if (db.open) db.close()
  rmSync(directory, { recursive: true, force: true })
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function save(title: string): void {
  createBook(db, { title })
  backups.schedule()
  vi.advanceTimersByTime(1)
}

function snapshotDirectories(): string[] {
  return existsSync(root) ? readdirSync(root) : []
}

function bookCount(): number | null {
  const snapshot = latestRecoverySnapshot(root)
  return snapshot ? verifySnapshot(join(snapshot.dir, DB_NAME)).books : null
}

describe('automatic backups', () => {
  it('backs up a shelf-only change after the previous backup', () => {
    save('First')
    const [book] = listBooks(db)
    const layout = saveBookshelfLayout(db, {
      shelves: [{ id: 1, name: 'Favorites', bookIds: [book.id], positions: { [book.id]: 120 } }],
      faceOutBookIds: [book.id],
      hiddenBookIds: []
    })
    backups.schedule()
    vi.advanceTimersByTime(BACKUP_INTERVAL)
    const snapshot = latestRecoverySnapshot(root)!
    const copy = createDatabase(join(snapshot.dir, DB_NAME))
    try {
      expect(getBookshelfLayout(copy)).toEqual(layout)
    } finally {
      copy.close()
    }
  })

  it('backs up a change to the reader settings alone', () => {
    save('First')
    vi.advanceTimersByTime(BACKUP_INTERVAL)
    const look = saveReaderLook(db, { ...DEFAULT_LOOK, size: 160 })
    backups.schedule()
    vi.advanceTimersByTime(BACKUP_INTERVAL)
    const copy = createDatabase(join(latestRecoverySnapshot(root)!.dir, DB_NAME))
    try {
      expect(getReaderLook(copy)).toEqual(look)
    } finally {
      copy.close()
    }
  })

  it('skips idle time, saves the first edit, and groups further edits until the deadline', () => {
    vi.advanceTimersByTime(2 * BACKUP_INTERVAL)
    expect(snapshotDirectories()).toEqual([])
    save('First')
    save('Second')
    save('Third')
    expect(bookCount()).toBe(1)
    vi.advanceTimersByTime(BACKUP_INTERVAL - 3)
    expect(bookCount()).toBe(3)
    expect(snapshotDirectories()).toHaveLength(2)
    vi.advanceTimersByTime(2 * BACKUP_INTERVAL)
    expect(bookCount()).toBe(3)
  })

  it('catches up at launch after an overdue change, even without a timer or quit handler', () => {
    save('First')
    // Simulate a committed write immediately before a process crash.
    createBook(db, { title: 'Saved before closing' })
    backups.stop()
    db.close()
    vi.advanceTimersByTime(BACKUP_INTERVAL + 1)
    db = createDatabase(join(directory, DB_NAME))
    backups = new AutomaticBackups(root, covers)
    backups.start(db)
    vi.advanceTimersByTime(1)
    expect(bookCount()).toBe(2)
    expect(snapshotDirectories()).toHaveLength(2)
  })

  it('ignores rolled-back writes and recommendation cache changes', () => {
    db.exec('BEGIN')
    createBook(db, { title: 'Rolled back' })
    db.exec('ROLLBACK')
    db.prepare("INSERT INTO book_candidate (olid, title) VALUES ('OL1W', 'Candidate')").run()
    backups.schedule()
    vi.advanceTimersByTime(2 * BACKUP_INTERVAL)
    expect(snapshotDirectories()).toEqual([])
  })

  it('includes WAL changes and referenced covers, with no Markdown export', () => {
    const book = createBook(db, { title: 'Solaris', author: 'Stanisław Lem' })
    updateBook(db, book.id, { coverPath: 'book-1.jpg', rating: 5 })
    createNote(db, { bookId: book.id, kind: 'highlight', bodyMd: 'A line worth keeping.' })
    writeFileSync(join(covers, 'book-1.jpg'), 'cover bytes')
    writeFileSync(join(covers, 'cover-44.jpg'), 'cached recommendation')
    backups.schedule()
    vi.advanceTimersByTime(1)
    const snapshot = latestRecoverySnapshot(root)!.dir
    expect(readdirSync(snapshot).sort()).toEqual(['.verified', DB_NAME].sort())
    expect(readdirSync(join(root, 'covers'))).toEqual(['book-1.jpg'])
    const copy = createDatabase(join(snapshot, DB_NAME))
    try {
      expect(listBooks(copy)[0]).toMatchObject({ title: 'Solaris', rating: 5 })
      expect(listNotes(copy, book.id)[0].bodyMd).toBe('A line worth keeping.')
    } finally {
      copy.close()
    }
  })

  it('keeps the current copy when publication fails and retries the pending write', () => {
    save('First')
    createBook(db, { title: 'Second' })
    const previous = snapshotDirectories()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw new Error('Disk unavailable')
    })
    createBook(db, { title: 'Third' })
    backups.schedule()
    vi.advanceTimersByTime(BACKUP_INTERVAL + 1)
    expect(snapshotDirectories()).toEqual(previous)
    expect(bookCount()).toBe(1)
    expect(warning).toHaveBeenCalled()
    vi.advanceTimersByTime(5 * 60 * 1000)
    expect(bookCount()).toBe(3)
    expect(snapshotDirectories()).toHaveLength(2)
  })

  it('skips a damaged snapshot and preserves the damaged live database and sidecars during recovery', () => {
    save('First')
    const bad = join(root, 'snapshot-1794571200001-00000000-0000-0000-0000-000000000000-scheduled')
    mkdirSync(bad)
    writeFileSync(join(bad, DB_NAME), 'damaged snapshot')
    writeFileSync(join(bad, '.verified'), '')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const verified = latestRecoverySnapshot(root)!.dir
    expect(verified).not.toBe(bad)
    backups.stop()
    db.close()
    const live = join(directory, DB_NAME)
    writeFileSync(live, 'damaged library')
    writeFileSync(live + '-wal', 'uncheckpointed bytes')
    const result = restoreBackup(verified, live, covers, { preserveDamaged: true })
    expect(readFileSync(result.replaced!, 'utf8')).toBe('damaged library')
    expect(readFileSync(result.replaced! + '-wal', 'utf8')).toBe('uncheckpointed bytes')
    db = createDatabase(live)
    expect(listBooks(db).map(({ title }) => title)).toEqual(['First'])
  })

  it('keeps the three newest copies', () => {
    save('First')
    for (const title of ['Second', 'Third', 'Fourth']) {
      vi.advanceTimersByTime(BACKUP_INTERVAL)
      save(title)
    }
    const counts = snapshotDirectories()
      .sort()
      .map((name) => verifySnapshot(join(root, name, DB_NAME)).books)
    expect(counts).toEqual([2, 3, 4])
  })

  it('ignores a snapshot left on disk before publication', () => {
    save('First')
    const unpublished = join(
      root,
      'snapshot-1794571200001-00000000-0000-0000-0000-000000000000-scheduled'
    )
    mkdirSync(unpublished)
    expect(bookCount()).toBe(1)
  })
})

describe('EPUBs in automatic backups', () => {
  function attachFile(title: string, sha: string, epubs: string): void {
    const book = createBook(db, { title })
    writeFileSync(join(epubs, `${sha}.epub`), `epub ${title}`)
    setBookFile(db, book.id, { sha256: sha, fileName: `${title}.epub`, size: 10 })
  }

  it('keeps one shared copy of each EPUB, however many snapshots list it', () => {
    const epubs = join(directory, 'books')
    mkdirSync(epubs)
    backups.stop()
    backups = new AutomaticBackups(root, covers, epubs)
    backups.start(db)
    const sha = 'a'.repeat(64)
    attachFile('The Glass Orchard', sha, epubs)

    backups.backupNow()
    createBook(db, { title: 'Another' })
    vi.advanceTimersByTime(1)
    backups.backupNow()

    expect(readdirSync(join(root, 'books'))).toEqual([`${sha}.epub`])
    const snapshots = readdirSync(root).filter((name) => name.startsWith('snapshot-'))
    expect(snapshots).toHaveLength(2)
    for (const name of snapshots) expect(existsSync(join(root, name, 'books'))).toBe(false)
  })

  it('drops an EPUB once no kept snapshot lists it', () => {
    const epubs = join(directory, 'books')
    mkdirSync(epubs)
    backups.stop()
    backups = new AutomaticBackups(root, covers, epubs)
    backups.start(db)
    const sha = 'b'.repeat(64)
    attachFile('Salt and Cinder', sha, epubs)
    backups.backupNow()

    db.prepare('DELETE FROM book_file').run()
    for (let i = 0; i < 3; i++) {
      createBook(db, { title: `Later ${i}` })
      vi.advanceTimersByTime(1)
      backups.backupNow()
    }

    expect(readdirSync(join(root, 'books'))).toEqual([])
  })

  it('brings the EPUBs back when a snapshot is restored', () => {
    const epubs = join(directory, 'books')
    mkdirSync(epubs)
    backups.stop()
    backups = new AutomaticBackups(root, covers, epubs)
    backups.start(db)
    const sha = 'c'.repeat(64)
    attachFile('Grey Channel', sha, epubs)
    backups.backupNow()
    const snapshot = latestRecoverySnapshot(root)!
    db.close()

    const fresh = join(directory, 'fresh')
    mkdirSync(fresh)
    restoreBackup(snapshot.dir, join(fresh, DB_NAME), join(fresh, 'covers'), {
      epubDir: join(fresh, 'books')
    })

    expect(readFileSync(join(fresh, 'books', `${sha}.epub`), 'utf8')).toBe('epub Grey Channel')
  })
})

describe('covers in automatic backups', () => {
  function addCover(title: string, name: string, bytes: string): void {
    const book = createBook(db, { title })
    updateBook(db, book.id, { coverPath: name })
    writeFileSync(join(covers, name), bytes)
  }

  function snapshotNames(): string[] {
    return readdirSync(root).filter((name) => name.startsWith('snapshot-'))
  }

  it('keeps one shared copy of each cover, copies only new ones and clears cut-short copies', () => {
    addCover('The Glass Orchard', 'book-1-10.jpg', 'orchard')
    backups.backupNow()
    writeFileSync(join(root, 'covers', 'book-1-10.jpg'), 'ORCHARD')
    writeFileSync(join(root, 'covers', '.book-9-90.jpg.partial'), 'cut sh')
    addCover('Low Tide', 'book-3-30.jpg', 'tide')
    vi.advanceTimersByTime(1)
    backups.backupNow()

    const shared = join(root, 'covers')
    expect(readdirSync(shared).sort()).toEqual(['book-1-10.jpg', 'book-3-30.jpg'])
    expect(readFileSync(join(shared, 'book-1-10.jpg'), 'utf8')).toBe('ORCHARD')
    expect(readFileSync(join(shared, 'book-3-30.jpg'), 'utf8')).toBe('tide')
    expect(snapshotNames()).toHaveLength(2)
    for (const name of snapshotNames()) expect(existsSync(join(root, name, 'covers'))).toBe(false)
  })

  it('drops a cover once no kept snapshot lists it', () => {
    addCover('Grey Channel', 'book-1-40.jpg', 'grey')
    backups.backupNow()

    db.prepare('UPDATE book SET cover_path = NULL').run()
    for (let i = 0; i < 3; i++) {
      createBook(db, { title: `Later ${i}` })
      vi.advanceTimersByTime(1)
      backups.backupNow()
    }

    expect(readdirSync(join(root, 'covers'))).toEqual([])
  })

  it('never prunes the library covers when the backup folder holds them', () => {
    backups.stop()
    const own = join(root, 'covers')
    mkdirSync(own, { recursive: true })
    writeFileSync(join(own, 'cover-44.jpg'), 'Discover thumbnail')
    backups = new AutomaticBackups(root, own)
    backups.start(db)
    for (let i = 0; i < 4; i++) {
      createBook(db, { title: `Book ${i}` })
      vi.advanceTimersByTime(1)
      backups.backupNow()
    }

    expect(readFileSync(join(own, 'cover-44.jpg'), 'utf8')).toBe('Discover thumbnail')
  })

  it('brings the covers back when a snapshot is restored', () => {
    addCover('Hollow Bells', 'book-1-50.jpg', 'bells')
    backups.backupNow()
    const snapshot = latestRecoverySnapshot(root)!
    db.close()

    const fresh = join(directory, 'fresh')
    mkdirSync(fresh)
    restoreBackup(snapshot.dir, join(fresh, DB_NAME), join(fresh, 'covers'))

    expect(readFileSync(join(fresh, 'covers', 'book-1-50.jpg'), 'utf8')).toBe('bells')
  })
})
