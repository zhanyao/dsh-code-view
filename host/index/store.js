/**
 * SQLite symbol store for the Java index (node:sqlite, no native dependency).
 * One database per configured root set, under DSH_HOME.
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, openSync, readSync, readdirSync, renameSync, closeSync, rmSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { tokenize } from './tokens.js'
import { tablesInSql } from '../java/mapper-xml.js'

const SCHEMA_VERSION = '34'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  path TEXT UNIQUE NOT NULL,
  rel TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime INTEGER NOT NULL,
  hash BLOB,
  ctime INTEGER,
  ino TEXT,
  pkg TEXT,
  error TEXT
);
CREATE TABLE IF NOT EXISTS types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_id INTEGER NOT NULL,
  fqn TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  line INTEGER NOT NULL,
  col INTEGER NOT NULL,
  container TEXT,
  extends TEXT,
  implements TEXT,
  doc TEXT
);
CREATE TABLE IF NOT EXISTS members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type_id INTEGER NOT NULL,
  file_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  signature TEXT,
  type TEXT,
  params TEXT,
  arity INTEGER,
  line INTEGER NOT NULL,
  col INTEGER NOT NULL,
  modifiers TEXT,
  doc TEXT
);
CREATE INDEX IF NOT EXISTS idx_types_name ON types(name);
CREATE INDEX IF NOT EXISTS idx_types_fqn ON types(fqn);
-- Re-indexing one file deletes its old rows by file_id; without these indexes
-- every delete scans the whole table (an in-place rebuild becomes O(n^2)).
CREATE INDEX IF NOT EXISTS idx_types_file ON types(file_id);
CREATE INDEX IF NOT EXISTS idx_members_name ON members(name);
CREATE INDEX IF NOT EXISTS idx_members_type ON members(type_id);
CREATE INDEX IF NOT EXISTS idx_members_file ON members(file_id);
CREATE INDEX IF NOT EXISTS idx_files_rel ON files(rel);
CREATE TABLE IF NOT EXISTS xml_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  path TEXT UNIQUE NOT NULL,
  size INTEGER NOT NULL,
  mtime INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mappers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  path TEXT NOT NULL,
  namespace TEXT NOT NULL,
  line INTEGER NOT NULL,
  col INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mapper_statements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  path TEXT NOT NULL,
  namespace TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  line INTEGER NOT NULL,
  col INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mappers_ns ON mappers(namespace);
CREATE INDEX IF NOT EXISTS idx_mapper_statements_ns ON mapper_statements(namespace, name);
-- Owner dictionary: call rows store integers, not repeated FQNs (a 10k-file
-- repository records far more call sites than types, and the difference is
-- tens of megabytes of index).
CREATE TABLE IF NOT EXISTS owners (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fqn TEXT UNIQUE NOT NULL
);
CREATE TABLE IF NOT EXISTS call_strings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  value TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_id INTEGER NOT NULL,
  from_owner INTEGER NOT NULL,
  from_member_id INTEGER NOT NULL REFERENCES call_strings(id),
  name_id INTEGER NOT NULL REFERENCES call_strings(id),
  arity INTEGER,
  kind TEXT,
  to_owner INTEGER,
  to_simple TEXT,
  line INTEGER NOT NULL,
  col INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_calls_from ON calls(from_owner, from_member_id);
CREATE INDEX IF NOT EXISTS idx_calls_to ON calls(to_owner, name_id);
CREATE INDEX IF NOT EXISTS idx_calls_file ON calls(file_id);
-- Tables named by mapper SQL. One row per (statement, table): schema changes and
-- "who reads this table" questions start here.
CREATE TABLE IF NOT EXISTS table_refs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  table_name TEXT NOT NULL,
  path TEXT NOT NULL,
  namespace TEXT,
  statement TEXT,
  kind TEXT,
  line INTEGER,
  col INTEGER
);
CREATE INDEX IF NOT EXISTS idx_table_refs_name ON table_refs(table_name);
-- Java annotation SQL (@Select/...) stores its tables by file path; the XML
-- writer deletes rows by path too.
CREATE INDEX IF NOT EXISTS idx_table_refs_path ON table_refs(path);
-- Config keys: definitions in application*.yml/properties and references from
-- annotations (Value, ConfigurationProperties, ConditionalOnProperty).
CREATE TABLE IF NOT EXISTS config_refs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL,
  path TEXT NOT NULL,
  kind TEXT NOT NULL,
  source TEXT,
  detail TEXT,
  line INTEGER,
  col INTEGER
);
CREATE INDEX IF NOT EXISTS idx_config_refs_key ON config_refs(key);
-- Documentation text for concept search. Paths live in the files table: one
-- integer per row beats repeating a 100-character path 60k times.
CREATE TABLE IF NOT EXISTS docs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_id INTEGER NOT NULL,
  line INTEGER NOT NULL,
  kind TEXT,
  name TEXT NOT NULL,
  body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_docs_file ON docs(file_id);
-- Plain identifier list per file: a leading-wildcard LIKE over this table finds
-- middle substrings (ectById) in ~20 ms, far cheaper than an FTS trigram index
-- (which added ~60 s to a full rebuild).
CREATE TABLE IF NOT EXISTS file_terms (
  file_id INTEGER PRIMARY KEY,
  terms TEXT NOT NULL
);
-- Content search index: source text is sliced into 16-line chunks (one line of
-- overlap) so a query can jump to candidate chunks instead of scanning every
-- file. content_fts holds the text (rowid = content_chunks.id).
CREATE TABLE IF NOT EXISTS content_chunks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_id INTEGER NOT NULL,
  start_line INTEGER NOT NULL,
  kind TEXT
);
CREATE INDEX IF NOT EXISTS idx_content_chunks_file ON content_chunks(file_id);
CREATE TABLE IF NOT EXISTS content_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  path TEXT UNIQUE NOT NULL,
  kind TEXT,
  size INTEGER,
  mtime INTEGER,
  ctime INTEGER,
  ino TEXT,
  hash BLOB
);
-- Per-file identifiers live in an FTS5 table (rowid = files.id): the reference
-- search asks which files can even contain a name instead of scanning every
-- Java file.
-- Annotations per type/member: needed for rules that are invisible in the call
-- graph (@Transactional boundaries, @Scheduled jobs, DI wiring hints).
CREATE TABLE IF NOT EXISTS annotation_names (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS annotations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_id INTEGER NOT NULL,
  owner_type_id INTEGER NOT NULL REFERENCES owners(id),
  owner_member TEXT,
  member_kind TEXT,
  name_id INTEGER NOT NULL REFERENCES annotation_names(id),
  line INTEGER
);
CREATE INDEX IF NOT EXISTS idx_annotations_type ON annotations(owner_type_id);
CREATE INDEX IF NOT EXISTS idx_annotations_file ON annotations(file_id);
-- Raw supertype declarations keep generic arguments (BaseMapper<Order>), which
-- the Java-side extends/implements lists intentionally strip.
CREATE TABLE IF NOT EXISTS type_supers (
  type_fqn TEXT NOT NULL,
  keyword TEXT,
  raw TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_type_supers_type ON type_supers(type_fqn);
-- MyBatis-Plus entity -> table mapping: @TableName value, or the default snake
-- case of the class name when the annotation has no value.
CREATE TABLE IF NOT EXISTS type_tables (
  type_fqn TEXT PRIMARY KEY,
  table_name TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_type_tables_name ON type_tables(table_name);
`

export function rootFingerprint(roots) {
  return createHash('sha1').update(roots.join('|')).digest('hex').slice(0, 12)
}

/**
 * Rename the single foreign `java-*.db` in the index directory to the name this
 * root set expects. Only an unambiguous candidate is adopted.
 */
function adoptForeignDatabase(indexDir, expected) {
  try {
    if (existsSync(expected)) return false
    const names = readdirSync(indexDir).filter(name => /^java-[0-9a-f]+\.db$/.test(name))
    if (names.length !== 1) return false
    const source = join(indexDir, names[0])
    renameSync(source, expected)
    for (const suffix of ['-wal', '-shm']) {
      try {
        if (existsSync(source + suffix)) renameSync(source + suffix, expected + suffix)
      } catch { /* a locked sidecar is fine */ }
    }
    return true
  } catch {
    return false
  }
}

export function openStore(indexDir, roots) {
  mkdirSync(indexDir, { recursive: true })
  const file = join(indexDir, `java-${rootFingerprint(roots)}.db`)
  // A CI-built (or copied) index carries a database named after the path it was
  // built under. Adopt it instead of silently rebuilding from scratch.
  adoptForeignDatabase(indexDir, file)
  const open = () => {
    const database = new DatabaseSync(file)
    try { database.exec('PRAGMA journal_size_limit = 67108864') } catch { /* optional */ }
    database.exec('PRAGMA journal_mode = WAL')
    database.exec('PRAGMA synchronous = NORMAL')
    // A 60 MB call graph does not fit in the 2 MB default page cache; without
    // these the same query re-reads pages from disk (seconds on cold storage).
    try { database.exec('PRAGMA cache_size = -32000') } catch { /* optional */ }
    try { database.exec('PRAGMA mmap_size = 268435456') } catch { /* optional */ }
    return database
  }
  let db = open()
  let version = null
  try { version = db.prepare('SELECT v FROM meta WHERE k = ?').get('schemaVersion')?.v || null } catch { /* new database */ }
  if (version && version !== SCHEMA_VERSION) {
    // The index is a cache and can be deleted. Do not migrate old layouts:
    // remove the database (and its WAL sidecars) and create the current schema.
    try { db.close() } catch { /* already closed */ }
    for (const suffix of ['', '-wal', '-shm']) {
      try { rmSync(file + suffix, { force: true }) } catch { /* best effort */ }
    }
    db = open()
  }
  db.exec(SCHEMA)
  setMeta('schemaVersion', SCHEMA_VERSION)
  try {
    db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(tokens, content='', contentless_delete=1, tokenize='unicode61')")
  } catch { /* FTS5 not compiled in: concept search degrades to an empty result */ }
  try {
    db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS terms_fts USING fts5(terms, content='file_terms', content_rowid='file_id', tokenize='unicode61')")
  } catch { /* FTS5 not compiled in: references fall back to the full scan */ }
  try {
    db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS content_fts USING fts5(text, content='', contentless_delete=1, detail=none, tokenize='unicode61')")
  } catch { /* FTS5 unavailable: content search falls back to the full scan */ }
  // Older experimental builds used a trigram table; it made full rebuilds ~4x
  // slower, so it is replaced by the plain file_terms LIKE lookup.
  try { db.exec('DROP TABLE IF EXISTS ident_trigram') } catch { /* not present */ }

  /**
   * Re-point the stored absolute paths when the project moved 闂?the case that
   * makes a CI-built index reusable: it was written under the CI workspace path
   * and is opened under the developer's checkout path. Only the prefix changes;
   * `rel`, ids and every join stay valid.
   */
  function adoptRoots(currentRoots) {
    let previous = null
    try { previous = getMeta('roots') } catch { return 0 }
    if (!previous) return 0
    const oldRoots = String(previous).split('|').filter(Boolean)
    const nextRoots = (currentRoots || []).map(root => resolve(root))
    if (oldRoots.length === 0 || nextRoots.length !== oldRoots.length) return 0
    if (oldRoots.every((root, index) => resolve(root) === nextRoots[index])) return 0
    const tables = ['files', 'content_files', 'xml_files', 'mappers', 'mapper_statements', 'table_refs', 'config_refs']
    let updated = 0
    for (let index = 0; index < oldRoots.length; index += 1) {
      const oldRoot = resolve(oldRoots[index])
      const nextRoot = nextRoots[index]
      if (oldRoot === nextRoot) continue
      for (const table of tables) {
        try {
          const result = db.prepare(`UPDATE ${table} SET path = ? || substr(path, ?) WHERE path LIKE ?`)
            .run(nextRoot, oldRoot.length + 1, oldRoot + '%')
          updated += Number(result.changes || 0)
        } catch { /* table without a path column */ }
      }
    }
    setMeta('roots', nextRoots.join('|'))
    return updated
  }

  adoptRoots(roots)

  // Self-heal an older content FTS layout: if the index still keeps a duplicate
  // copy of every chunk, replace it with the contentless table and force one
  // reparse to repopulate the index. (An intermediate build could set the
  // schema version before the new table existed.)
  try {
    const info = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'content_fts'").get()
    const sql = String(info && info.sql || '')
    if (!sql || !/content\s*=\s*''/.test(sql)) {
      db.exec('DROP TABLE IF EXISTS content_fts')
      db.exec("CREATE VIRTUAL TABLE content_fts USING fts5(text, content='', contentless_delete=1, tokenize='unicode61')")
      setMeta('needsFullReparse', '1')
    }
  } catch { /* older SQLite without contentless FTS keeps the previous table */ }

  try {
    const info = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'terms_fts'").get()
    const sql = String(info && info.sql || '')
    if (!sql || !/content\s*=\s*'file_terms'/.test(sql)) {
      db.exec('DROP TABLE IF EXISTS terms_fts')
      db.exec("CREATE VIRTUAL TABLE terms_fts USING fts5(terms, content='file_terms', content_rowid='file_id', tokenize='unicode61')")
      db.exec("INSERT INTO terms_fts(terms_fts) VALUES('rebuild')")
    }
  } catch { /* older SQLite or missing file_terms keeps the previous table */ }

  // v28: annotation names are dictionary-encoded. Rebuild the table when an
  // older layout stored the full string on every row.
  try {
    const columns = db.prepare('PRAGMA table_info(annotations)').all().map(row => row.name)
    if (!columns.includes('owner_type_id') || !columns.includes('name_id')) {
      db.exec('DROP TABLE IF EXISTS annotations')
      db.exec('DROP TABLE IF EXISTS annotation_names')
      db.exec(`CREATE TABLE annotation_names (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE
      );
      CREATE TABLE annotations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_id INTEGER NOT NULL,
        owner_type_id INTEGER NOT NULL REFERENCES owners(id),
        owner_member TEXT,
        member_kind TEXT,
        name_id INTEGER NOT NULL REFERENCES annotation_names(id),
        line INTEGER
      );
      CREATE INDEX idx_annotations_type ON annotations(owner_type_id);
      CREATE INDEX idx_annotations_file ON annotations(file_id);`)
      setMeta('needsFullReparse', '1')
    }
  } catch { /* missing/legacy table: SCHEMA creates the current layout */ }

  // v30: documentation tokens live only in the contentless FTS index; the docs
  // table no longer stores the token string a second time.
  try {
    const docsColumns = db.prepare('PRAGMA table_info(docs)').all().map(row => row.name)
    const ftsInfo = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'docs_fts'").get()
    const ftsSql = String(ftsInfo && ftsInfo.sql || '')
    if (docsColumns.includes('tokens') || !ftsSql || !/content\s*=\s*''/.test(ftsSql)) {
      db.exec('DROP TABLE IF EXISTS docs_fts')
      db.exec('DROP TABLE IF EXISTS docs')
      db.exec(`CREATE TABLE docs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_id INTEGER NOT NULL,
        line INTEGER NOT NULL,
        kind TEXT,
        name TEXT NOT NULL,
        body TEXT NOT NULL
      );
      CREATE INDEX idx_docs_file ON docs(file_id);`)
      db.exec("CREATE VIRTUAL TABLE docs_fts USING fts5(tokens, content='', contentless_delete=1, tokenize='unicode61')")
      setMeta('needsFullReparse', '1')
    }
  } catch { /* missing/legacy docs layout */ }

  // v31: call member/name strings are dictionary-encoded, so the 269k-row call
  // table and its two large indexes store integers instead of repeated names.
  try {
    const callColumns = db.prepare('PRAGMA table_info(calls)').all().map(row => row.name)
    if (!callColumns.includes('from_member_id')) {
      db.exec('DROP TABLE IF EXISTS calls')
      db.exec('DROP TABLE IF EXISTS call_strings')
      db.exec(`CREATE TABLE call_strings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        value TEXT NOT NULL UNIQUE
      );
      CREATE TABLE calls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_id INTEGER NOT NULL,
        from_owner INTEGER NOT NULL,
        from_member_id INTEGER NOT NULL REFERENCES call_strings(id),
        name_id INTEGER NOT NULL REFERENCES call_strings(id),
        arity INTEGER,
        kind TEXT,
        to_owner INTEGER,
        to_simple TEXT,
        line INTEGER NOT NULL,
        col INTEGER NOT NULL
      );
      CREATE INDEX idx_calls_from ON calls(from_owner, from_member_id);
      CREATE INDEX idx_calls_to ON calls(to_owner, name_id);
      CREATE INDEX idx_calls_file ON calls(file_id);`)
      setMeta('needsFullReparse', '1')
    }
  } catch { /* missing/legacy calls layout */ }

  const statements = {
    upsertFile: db.prepare(`
      INSERT INTO files (path, rel, size, mtime, hash, ctime, ino, pkg, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET rel=excluded.rel, size=excluded.size, mtime=excluded.mtime,
        hash=excluded.hash, ctime=excluded.ctime, ino=excluded.ino,
        pkg=excluded.pkg, error=excluded.error
      RETURNING id
    `),
    fileByPath: db.prepare('SELECT * FROM files WHERE path = ?'),
    insertType: db.prepare(`
      INSERT INTO types (file_id, fqn, name, kind, line, col, container, extends, implements, doc)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    insertMember: db.prepare(`
      INSERT INTO members (type_id, file_id, kind, name, signature, type, params, arity, line, col, modifiers, doc)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    deleteTypesByFile: db.prepare('DELETE FROM types WHERE file_id = ?'),
    deleteMembersByFile: db.prepare('DELETE FROM members WHERE file_id = ?'),
    deleteCallsByFile: db.prepare('DELETE FROM calls WHERE file_id = ?'),
    deleteFile: db.prepare('DELETE FROM files WHERE id = ?'),
    allFiles: db.prepare('SELECT id, path, size, mtime, hash, ctime, ino FROM files'),
    typesByFile: db.prepare('SELECT * FROM types WHERE file_id = ?'),
    deleteMissing: db.prepare('DELETE FROM files WHERE path = ?'),
    countFiles: db.prepare('SELECT COUNT(*) AS n FROM files'),
    countTypes: db.prepare('SELECT COUNT(*) AS n FROM types'),
    countMembers: db.prepare('SELECT COUNT(*) AS n FROM members'),
    countCalls: db.prepare('SELECT COUNT(*) AS n FROM calls'),
    ownerId: db.prepare('SELECT id FROM owners WHERE fqn = ?'),
    upsertOwner: db.prepare('INSERT INTO owners (fqn) VALUES (?) ON CONFLICT(fqn) DO UPDATE SET fqn=excluded.fqn RETURNING id'),
    allFilePaths: db.prepare('SELECT path FROM files'),
    allXmlFiles: db.prepare('SELECT id, path, size, mtime FROM xml_files'),
    upsertXmlFile: db.prepare('INSERT INTO xml_files (path, size, mtime) VALUES (?, ?, ?) ON CONFLICT(path) DO UPDATE SET size=excluded.size, mtime=excluded.mtime RETURNING id'),
    deleteMappersByPath: db.prepare('DELETE FROM mappers WHERE path = ?'),
    deleteStatementsByPath: db.prepare('DELETE FROM mapper_statements WHERE path = ?'),
    deleteTableRefsByPath: db.prepare('DELETE FROM table_refs WHERE path = ?'),
    insertTableRef: db.prepare('INSERT INTO table_refs (table_name, path, namespace, statement, kind, line, col) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    tableRefsByName: db.prepare('SELECT * FROM table_refs WHERE table_name = ? ORDER BY path, line LIMIT 600'),
    tableNames: db.prepare('SELECT DISTINCT table_name FROM table_refs WHERE table_name LIKE ? ORDER BY table_name LIMIT 100'),
    insertConfigRef: db.prepare('INSERT INTO config_refs (key, path, kind, source, detail, line, col) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    deleteConfigRefsByPath: db.prepare('DELETE FROM config_refs WHERE path = ?'),
    deleteConfigFileRefs: db.prepare("DELETE FROM config_refs WHERE kind = 'file'"),
    countConfigRefs: db.prepare('SELECT COUNT(*) AS n FROM config_refs'),
    deleteDocsByFile: db.prepare('DELETE FROM docs WHERE file_id = ?'),
    deleteDocsFtsByFile: db.prepare('DELETE FROM docs_fts WHERE rowid IN (SELECT id FROM docs WHERE file_id = ?)'),
    insertDoc: db.prepare('INSERT INTO docs (file_id, line, kind, name, body) VALUES (?, ?, ?, ?, ?) RETURNING id'),
    insertDocsFts: db.prepare('INSERT INTO docs_fts (rowid, tokens) VALUES (?, ?)'),
    countDocs: db.prepare('SELECT COUNT(*) AS n FROM docs'),
    deleteAnnotationsByFile: db.prepare('DELETE FROM annotations WHERE file_id = ?'),
    insertAnnotationName: db.prepare('INSERT OR IGNORE INTO annotation_names (name) VALUES (?)'),
    annotationNameId: db.prepare('SELECT id FROM annotation_names WHERE name = ?'),
    insertAnnotation: db.prepare('INSERT INTO annotations (file_id, owner_type_id, owner_member, member_kind, name_id, line) VALUES (?, ?, ?, ?, ?, ?)'),
    insertCallString: db.prepare('INSERT OR IGNORE INTO call_strings (value) VALUES (?)'),
    callStringId: db.prepare('SELECT id FROM call_strings WHERE value = ?'),
    insertSuper: db.prepare('INSERT INTO type_supers (type_fqn, keyword, raw) VALUES (?, ?, ?)'),
    deleteSupersByFile: db.prepare('DELETE FROM type_supers WHERE type_fqn IN (SELECT fqn FROM types WHERE file_id = ?)'),
    insertTypeTable: db.prepare('INSERT OR REPLACE INTO type_tables (type_fqn, table_name) VALUES (?, ?)'),
    deleteTypeTablesByFile: db.prepare('DELETE FROM type_tables WHERE type_fqn IN (SELECT fqn FROM types WHERE file_id = ?)'),
    supersOfType: db.prepare('SELECT keyword, raw FROM type_supers WHERE type_fqn = ? LIMIT 20'),
    allBaseMapperSupers: db.prepare("SELECT type_fqn, raw FROM type_supers WHERE raw LIKE '%BaseMapper%'"),
    tableOfType: db.prepare('SELECT table_name FROM type_tables WHERE type_fqn = ? LIMIT 1'),
    typesByTable: db.prepare('SELECT type_fqn FROM type_tables WHERE table_name = ? LIMIT 50'),
    countAnnotations: db.prepare('SELECT COUNT(*) AS n FROM annotations'),
    countTableRefs: db.prepare('SELECT COUNT(*) AS n FROM table_refs'),
    mapperStatements: db.prepare('SELECT * FROM mapper_statements WHERE namespace = ? AND name = ? LIMIT 10'),
    mapperRoot: db.prepare('SELECT * FROM mappers WHERE namespace = ? LIMIT 3'),
    mapperNamespaces: db.prepare('SELECT DISTINCT namespace FROM mappers'),
    insertMapper: db.prepare('INSERT INTO mappers (path, namespace, line, col) VALUES (?, ?, ?, ?)'),
    insertStatement: db.prepare('INSERT INTO mapper_statements (path, namespace, name, kind, line, col) VALUES (?, ?, ?, ?, ?, ?)'),
    deleteXmlFile: db.prepare('DELETE FROM xml_files WHERE id = ?'),
    insertFileTerms: db.prepare('INSERT OR REPLACE INTO file_terms(file_id, terms) VALUES (?, ?)'),
    deleteFileTerms: db.prepare('DELETE FROM file_terms WHERE file_id = ?'),
    filePathById: db.prepare('SELECT path FROM files WHERE id = ? LIMIT 1'),
    contentFileByPath: db.prepare('SELECT * FROM content_files WHERE path = ?'),
    upsertContentFile: db.prepare(`
      INSERT INTO content_files (path, kind, size, mtime, ctime, ino, hash) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET kind=excluded.kind, size=excluded.size, mtime=excluded.mtime,
        ctime=excluded.ctime, ino=excluded.ino, hash=excluded.hash
      RETURNING id
    `),
    deleteContentFile: db.prepare('DELETE FROM content_files WHERE id = ?'),
    contentChunkIds: db.prepare('SELECT id FROM content_chunks WHERE file_id = ?'),
    deleteContentChunks: db.prepare('DELETE FROM content_chunks WHERE file_id = ?'),
  }
  const annotationNameCache = new Map()
  try {
    for (const row of db.prepare('SELECT id, name FROM annotation_names').all()) annotationNameCache.set(row.name, row.id)
  } catch { /* annotation names are created on first write */ }
  const annotationNameId = name => {
    let id = annotationNameCache.get(name)
    if (id !== undefined) return id
    statements.insertAnnotationName.run(name)
    id = (statements.annotationNameId.get(name) || {}).id
    if (id !== undefined) annotationNameCache.set(name, id)
    return id
  }
  const callStringCache = new Map()
  try {
    for (const row of db.prepare('SELECT id, value FROM call_strings').all()) callStringCache.set(row.value, row.id)
  } catch { /* call strings are created on first write */ }
  const callStringId = value => {
    let id = callStringCache.get(value)
    if (id !== undefined) return id
    statements.insertCallString.run(value)
    id = (statements.callStringId.get(value) || {}).id
    if (id !== undefined) callStringCache.set(value, id)
    return id
  }
  // FTS5 is optional at build time: without it references fall back to a scan.
  try {
    statements.deleteTermsByFile = db.prepare('DELETE FROM terms_fts WHERE rowid = ?')
    statements.insertTerms = db.prepare('INSERT INTO terms_fts(rowid, terms) VALUES (?, ?)')
    statements.deleteContentFts = db.prepare('DELETE FROM content_fts WHERE rowid = ?')
    statements.insertContentFts = db.prepare('INSERT INTO content_fts(rowid, text) VALUES (?, ?)')
  } catch { /* no FTS5 */ }

  function getMeta(key) {
    const row = db.prepare('SELECT v FROM meta WHERE k = ?').get(key)
    return row ? row.v : null
  }

  function setMeta(key, value) {
    db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(key, String(value))
  }

  function transaction(fn) {
    db.exec('BEGIN')
    try {
      fn()
      db.exec('COMMIT')
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { /* already rolled back */ }
      throw error
    }
  }

  const typeIdStatement = db.prepare('SELECT id FROM types WHERE file_id = ? AND fqn = ?')

  const memberStatements = new Map()
  const callStatements = new Map()

  /** One multi-row INSERT per chunk of members: node:sqlite pays a lot per call. */
  function insertMembers(rows) {
    const CHUNK = 40
    for (let start = 0; start < rows.length; start += CHUNK) {
      const chunk = rows.slice(start, start + CHUNK)
      const placeholders = chunk.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?)').join(',')
      let statement = memberStatements.get(chunk.length)
      if (!statement) {
        statement = db.prepare('INSERT INTO members (type_id, file_id, kind, name, signature, type, params, arity, line, col, modifiers, doc) VALUES ' + placeholders)
        memberStatements.set(chunk.length, statement)
      }
      statement.run(...chunk.flat())
    }
  }

  const ownerCache = new Map()

  function ownerIdOf(fqn) {
    if (!fqn) return null
    const cached = ownerCache.get(fqn)
    if (cached !== undefined) return cached
    const row = statements.upsertOwner.get(fqn)
    const id = row ? Number(row.id) : null
    if (ownerCache.size > 200_000) ownerCache.clear()
    ownerCache.set(fqn, id)
    return id
  }

  /** Call sites are the other hot path: same chunking trick as members. */
  function insertCalls(rows) {
    const CHUNK = 40
    for (let start = 0; start < rows.length; start += CHUNK) {
      const chunk = rows.slice(start, start + CHUNK)
      const placeholders = Array.from({ length: chunk.length }, () => '(?,?,?,?,?,?,?,?,?,?)').join(',')
      let statement = callStatements.get(chunk.length)
      if (!statement) {
        statement = db.prepare('INSERT INTO calls (file_id, from_owner, from_member_id, name_id, arity, kind, to_owner, to_simple, line, col) VALUES ' + placeholders)
        callStatements.set(chunk.length, statement)
      }
      statement.run(...chunk.flat())
    }
  }

  const CONTENT_CHUNK_LINES = 48

  /**
   * 48-line slices with one line of overlap. The FTS row stores the *distinct*
   * tokens of the chunk (identifiers/words), not the raw text: the index is only
   * a candidate filter, exact matching still happens on the file text. Indexing
   * raw lines would push a full re-parse from ~14 s to ~70 s on 8k files.
   *
   * Tokens shorter than the segment threshold are indexed whole; longer ones also
   * contribute their camel/snake segments (`CustomerDeptPaymentRecordReq` ->
   * `Payment`). The threshold is tunable with DSH_CODE_VIEW_SEGMENT_MIN for size
   * experiments; lower means better mid-name recall and a bigger index.
   */
  function chunkText(text) {
    const lines = String(text || '').split(/\r\n|\r|\n/)
    const segmentMin = Math.max(0, Number(process.env.DSH_CODE_VIEW_SEGMENT_MIN || 16) || 16)
    const chunks = []
    for (let start = 0; start < lines.length; start += CONTENT_CHUNK_LINES) {
      const body = lines.slice(start, start + CONTENT_CHUNK_LINES + 1).join('\n')
      const tokens = new Set(body.match(/[A-Za-z0-9_$]{2,}|[\u3400-\u9fff]{2,}/g) || [])
      for (const token of [...tokens]) {
        if (token.length < segmentMin) continue
        const parts = token.split(/(?=[A-Z][a-z])|[._$]+/).filter(part => part.length >= 4)
        for (const part of parts) if (part !== token) tokens.add(part)
      }
      if (tokens.size === 0) continue
      chunks.push({ startLine: start + 1, text: [...tokens].join(' ') })
    }
    return chunks
  }

  function clearContent(path) {
    const file = statements.contentFileByPath.get(path)
    if (!file) return
    for (const row of statements.contentChunkIds.all(file.id)) {
      if (statements.deleteContentFts) statements.deleteContentFts.run(row.id)
    }
    statements.deleteContentChunks.run(file.id)
    statements.deleteContentFile.run(file.id)
  }

  // Chunk ids are allocated by us (not AUTOINCREMENT) so a batch can be inserted
  // with one statement: a full rebuild writes ~100k chunks and the per-row
  // statement overhead was the difference between a 22 s and a 14 s build.
  let contentSeq = 0
  try { contentSeq = Number(db.prepare('SELECT COALESCE(MAX(id), 0) AS n FROM content_chunks').get().n) } catch { /* optional */ }
  const contentStatements = new Map()
  const contentStatement = sql => {
    let statement = contentStatements.get(sql)
    if (!statement) { statement = db.prepare(sql); contentStatements.set(sql, statement) }
    return statement
  }

  /** (Re)index one file's text for content search. */
  function writeContent(path, kind, text, meta = {}) {
    if (!statements.insertContentFts) return false
    const size = Number.isFinite(Number(meta.size)) ? Number(meta.size) : Buffer.byteLength(String(text ?? ''), 'utf8')
    const mtime = Number.isFinite(Number(meta.mtime)) ? Number(meta.mtime) : 0
    const ctime = Number.isFinite(Number(meta.ctime)) ? Number(meta.ctime) : null
    const ino = meta.ino == null ? null : String(meta.ino)
    const hash = meta.hash || null
    const previous = statements.contentFileByPath.get(path)
    if (previous && hash && previous.hash
      && previous.kind === kind
      && previous.size === size
      && previous.mtime === mtime
      && String(previous.ctime || '') === String(ctime || '')
      && String(previous.ino || '') === String(ino || '')
      && Buffer.from(previous.hash).equals(Buffer.from(hash))) return false
    const inserted = statements.upsertContentFile.get(path, kind, size, mtime, ctime, ino, hash)
    const fileId = Number(inserted.id)
    for (const row of statements.contentChunkIds.all(fileId)) {
      if (statements.deleteContentFts) statements.deleteContentFts.run(row.id)
    }
    statements.deleteContentChunks.run(fileId)
    const chunks = chunkText(text)
    const BATCH = 80
    for (let offset = 0; offset < chunks.length; offset += BATCH) {
      const batch = chunks.slice(offset, offset + BATCH)
      const ids = []
      const chunkParams = []
      const ftsParams = []
      for (const chunk of batch) {
        const id = contentSeq += 1
        ids.push(id)
        chunkParams.push(id, fileId, chunk.startLine, kind)
        ftsParams.push(id, chunk.text)
      }
      const placeholder = '(?, ?, ?, ?)'
      contentStatement('INSERT INTO content_chunks (id, file_id, start_line, kind) VALUES ' + batch.map(() => placeholder).join(','))
        .run(...chunkParams)
      contentStatement('INSERT INTO content_fts (rowid, text) VALUES ' + batch.map(() => '(?, ?)').join(','))
        .run(...ftsParams)
    }
    return true
  }

  /** Insert one parsed file; members are keyed by their owner fqn. */
  function writeFile(filePath, rel, size, mtime, parsed, inTransaction = false, existed = false, text = '', meta = {}) {
    const write = () => {
      const inserted = statements.upsertFile.get(
        filePath, rel, size, mtime, meta.hash || null,
        Number.isFinite(Number(meta.ctime)) ? Number(meta.ctime) : null,
        meta.ino == null ? null : String(meta.ino),
        parsed.package || '', null,
      )
      const fileId = Number(inserted.id)
      if (existed) {
        statements.deleteMembersByFile.run(fileId)
        statements.deleteSupersByFile.run(fileId)
        statements.deleteTypeTablesByFile.run(fileId)
        statements.deleteTypesByFile.run(fileId)
        statements.deleteCallsByFile.run(fileId)
        statements.deleteConfigRefsByPath.run(filePath)
        statements.deleteDocsFtsByFile.run(fileId)
        statements.deleteDocsByFile.run(fileId)
        statements.deleteAnnotationsByFile.run(fileId)
      }
      const typeIds = new Map()
      for (const type of parsed.types) {
        const typeRow = statements.insertType.run(fileId, type.fqn, type.name, type.kind, type.line, type.col,
          type.container || '', (type.extends || []).join(','), (type.implements || []).join(','), type.doc || '')
        typeIds.set(type.fqn, Number(typeRow.lastInsertRowid))
        for (const superType of type.superRaw || []) {
          if (superType && superType.raw) statements.insertSuper.run(type.fqn, superType.keyword || '', superType.raw)
        }
        if (type.tableName) statements.insertTypeTable.run(type.fqn, type.tableName)
      }
      const memberRows = []
      for (const member of parsed.members) {
        const typeId = typeIds.get(member.owner) || null
        if (typeId === null) continue
        memberRows.push([
          typeId, fileId, member.kind, member.name, member.signature || '',
          member.returnType || member.type || '', '', member.arity ?? null,
          member.line, member.col, member.modifiers || '', member.doc || '',
        ])
      }
      insertMembers(memberRows)
      // @ConfigurationProperties(prefix = "app.payment") + a field maxRetries is
      // the concrete key app.payment.max-retries (Spring relaxed binding stores
      // the kebab form; configImpact retries with it when the query is camelCase).
      for (const type of parsed.types || []) {
        if (!type.configPrefix) continue
        for (const member of parsed.members || []) {
          if (member.owner !== type.fqn || member.kind !== 'field') continue
          if (/\bstatic\b/.test(String(member.modifiers || ''))) continue
          const kebab = String(member.name).replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
          statements.insertConfigRef.run(type.configPrefix + '.' + kebab, filePath, 'binding', type.fqn, member.name, member.line || 1, member.col || 1)
        }
      }
      // Annotation SQL (@Select/@Insert/@Update/@Delete) never appears in XML;
      // its tables go into the same table_refs table so table impact and flow
      // reach them. Rows are keyed by this file's path.
      statements.deleteTableRefsByPath.run(filePath)
      for (const member of parsed.members || []) {
        if (!member.sql || !member.sql.text) continue
        for (const table of tablesInSql(member.sql.text)) {
          statements.insertTableRef.run(table, filePath, member.owner || '', member.name, 'annotation', member.line || 1, member.col || 1)
        }
      }
      if (Array.isArray(parsed.calls) && parsed.calls.length > 0) {
        const callRows = []
        for (const call of parsed.calls) {
          if (!call.name || !call.fromType || !call.fromMember) continue
          const fromOwner = ownerIdOf(call.fromType)
          if (fromOwner === null) continue
          callRows.push([
            fileId, fromOwner, callStringId(call.fromMember), callStringId(call.name), call.arity ?? null, call.kind || 'call',
            ownerIdOf(call.toType), call.toSimple || '', call.line, call.col,
          ])
        }
        insertCalls(callRows)
      }
      for (const ref of parsed.configRefs || []) {
        if (!ref.key) continue
        statements.insertConfigRef.run(ref.key, filePath, ref.kind || 'value', ref.source || '', ref.detail || '', ref.line || 1, ref.col || 1)
      }
      // Documentation text feeds concept search. Names are already covered by
      // symbol search, so only documented declarations are indexed here.
      const documented = [
        ...(parsed.types || []).filter(type => type.doc).map(type => ({ name: type.name, kind: type.kind, line: type.line, body: type.doc })),
        ...(parsed.members || []).filter(member => member.doc).map(member => ({ name: member.name, kind: member.kind, line: member.line, body: member.doc })),
      ]
      for (const item of documented) {
        const tokens = tokenize(item.body + ' ' + item.name)
        if (tokens.length === 0) continue
        const docRow = statements.insertDoc.get(fileId, item.line || 1, item.kind || '', item.name || '', item.body || '')
        if (docRow && docRow.id) statements.insertDocsFts.run(docRow.id, tokens.join(' '))
      }
      const identifiers = Array.isArray(parsed.identifiers) ? parsed.identifiers : []
      // terms_fts is an external-content index over file_terms: delete the old
      // postings before the content row changes, then index the new row.
      if (statements.deleteTermsByFile) statements.deleteTermsByFile.run(fileId)
      if (identifiers.length > 0) statements.insertFileTerms.run(fileId, identifiers.join(' '))
      else statements.deleteFileTerms.run(fileId)
      if (statements.insertTerms && identifiers.length > 0) statements.insertTerms.run(fileId, identifiers.join(' '))
      for (const type of parsed.types || []) {
        const typeOwnerId = ownerIdOf(type.fqn)
        for (const annotation of type.annotations || []) {
          if (!annotation || !typeOwnerId) continue
          const nameId = annotationNameId(annotation)
          if (nameId !== undefined) statements.insertAnnotation.run(fileId, typeOwnerId, null, 'type', nameId, type.line || 1)
        }
      }
      for (const member of parsed.members || []) {
        if (!member.owner) continue
        const memberOwnerId = ownerIdOf(member.owner)
        for (const annotation of member.annotations || []) {
          if (!annotation || !memberOwnerId) continue
          const nameId = annotationNameId(annotation)
          if (nameId !== undefined) statements.insertAnnotation.run(fileId, memberOwnerId, member.name, member.kind, nameId, member.line || 1)
        }
      }
      if (text) writeContent(filePath, 'java', text, { size, mtime, ...meta })
    }
    if (inTransaction) write()
    else transaction(write)
  }

  function removeFile(fileId) {
    const row = statements.filePathById.get(fileId)
    if (row && row.path) clearContent(row.path)
    statements.deleteMembersByFile.run(fileId)
    statements.deleteTypesByFile.run(fileId)
    statements.deleteCallsByFile.run(fileId)
    statements.deleteDocsFtsByFile.run(fileId)
    statements.deleteDocsByFile.run(fileId)
    statements.deleteAnnotationsByFile.run(fileId)
    if (statements.deleteTermsByFile) statements.deleteTermsByFile.run(fileId)
    statements.deleteFileTerms.run(fileId)
    statements.deleteFile.run(fileId)
  }

  /**
   * Config files are few and cheap to parse, so every build replaces them
   * wholesale instead of tracking size/mtime per file.
   */
  function writeConfigFiles(rows) {
    transaction(() => {
      statements.deleteConfigFileRefs.run()
      for (const row of rows) {
        if (!row.key) continue
        statements.insertConfigRef.run(row.key, row.path, 'file', row.source || row.kind || 'yaml', row.value || '', row.line || 1, 1)
      }
    })
  }


  /** Insert one mapper XML; the namespace and every statement id are replaced. */
  function writeXmlFile(path, size, mtime, parsed, text = '', meta = {}) {
    transaction(() => {
      const row = statements.upsertXmlFile.get(path, size, mtime)
      const fileId = Number(row.id)
      statements.deleteMappersByPath.run(path)
      statements.deleteStatementsByPath.run(path)
      statements.deleteTableRefsByPath.run(path)
      if (parsed.namespace) {
        const at = parsed.namespacePosition || { line: 1, col: 1 }
        statements.insertMapper.run(path, parsed.namespace, at.line, at.col)
      }
      for (const statement of parsed.statements) {
        statements.insertStatement.run(path, parsed.namespace || '', statement.id, statement.kind, statement.line, statement.col)
        for (const table of statement.tables || []) {
          statements.insertTableRef.run(table, path, parsed.namespace || '', statement.id, statement.kind, statement.line, statement.col)
        }
      }
      if (text) writeContent(path, 'xml', text, { size, mtime, ...meta })
      return fileId
    })
  }

  /** Rebuild the FTS index from the docs content table (cheap, ~100 ms). */
  function rebuildTermIndex() {
    // No rebuild needed: file rows are inserted/deleted per file in terms_fts.
    return true
  }

  function rebuildDocs() {
    // Documentation rows are indexed at write time; a rebuild is unnecessary.
    return true
  }


  function removeXmlFile(fileId, path) {
    clearContent(path)
    statements.deleteMappersByPath.run(path)
    statements.deleteStatementsByPath.run(path)
    statements.deleteTableRefsByPath.run(path)
    statements.deleteXmlFile.run(fileId)
  }

  return {
    file,
    db,
    getMeta,
    setMeta,
    transaction,
    begin: () => db.exec('BEGIN'),
    commit: () => db.exec('COMMIT'),
    rollback: () => {
      try { db.exec('ROLLBACK') } catch { /* not in a transaction */ }
      ownerCache.clear()
    },
    writeFile,
    removeFile,
    writeConfigFiles,
    rebuildDocs,
    rebuildTermIndex,
    writeXmlFile,
    removeXmlFile,
    writeContentFile: (path, kind, text, meta = {}) => writeContent(path, kind, text, meta),
    /** Drop indexed text for config/Markdown/SQL files deleted from disk. */
    pruneContent() {
      try {
        const rows = db.prepare('SELECT path FROM content_files').all()
        let removed = 0
        for (const row of rows) {
          if (row && row.path && !existsSync(row.path)) {
            clearContent(row.path)
            removed += 1
          }
        }
        return removed
      } catch { return 0 }
    },
    /**
     * Compact the index: FTS5 keeps merged segments and repeated incremental
     * builds leave pages behind. `optimize` + `VACUUM` recovers them; without a
     * periodic call the sample project grew from ~161 MB to ~281 MB.
     */
    reclaim() {
      try {
        const pages = Number(db.prepare('PRAGMA page_count').get()?.page_count || 0)
        if (pages === 0) return false
        try { db.exec('PRAGMA optimize') } catch { /* optional */ }
        for (const table of ['content_fts', 'terms_fts', 'docs_fts']) {
          try { db.exec(`INSERT INTO ${table}(${table}) VALUES('optimize')`) } catch { /* missing FTS5/table */ }
        }
        db.exec('VACUUM')
        try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)') } catch { /* active readers keep the WAL */ }
        setMeta('lastReclaim', String(Date.now()))
        setMeta('buildsSinceReclaim', '0')
        return true
      } catch { return false }
    },
    /** Truncate a checkpointed WAL after a build; busy readers leave it for later. */
    checkpoint() {
      try { return db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() } catch { return null }
    },
    /** Count one completed build and return the new counter. */
    noteBuild() {
      try {
        const next = Number(getMeta('buildsSinceReclaim') || 0) + 1
        setMeta('buildsSinceReclaim', String(next))
        return next
      } catch { return 0 }
    },
    /** Compact after ~15 builds or a week, and never before the first build. */
    needsReclaim() {
      try {
        const builds = Number(getMeta('buildsSinceReclaim') || 0)
        if (builds >= 15) return true
        const last = Number(getMeta('lastReclaim') || 0)
        return last > 0 && Date.now() - last > 7 * 24 * 60 * 60 * 1000
      } catch { return false }
    },
    statements,
    stats() {
      return {
        files: statements.countFiles.get().n,
        types: statements.countTypes.get().n,
        members: statements.countMembers.get().n,
        calls: statements.countCalls.get().n,
        tableRefs: statements.countTableRefs.get().n,
        configRefs: statements.countConfigRefs.get().n,
        docs: statements.countDocs.get().n,
        annotations: statements.countAnnotations.get().n,
      }
    },
    close() {
      try { db.close() } catch { /* already closed */ }
    },
    /**
     * Read the database file once so the OS page cache holds it. On Windows a
     * freshly written 60 MB index answers the first queries from disk at
     * ~1 ms/page; a single sequential read costs ~100 ms.
     */
    warm() {
      try {
        const size = statSync(file).size
        if (!size) return 0
        const fd = openSync(file, 'r')
        const chunk = Buffer.allocUnsafe(4 * 1024 * 1024)
        let read = 0
        try {
          while (read < size) {
            const bytes = readSync(fd, chunk, 0, chunk.length, read)
            if (bytes <= 0) break
            read += bytes
          }
        } finally {
          closeSync(fd)
        }
        return read
      } catch {
        return 0
      }
    },
  }
}
