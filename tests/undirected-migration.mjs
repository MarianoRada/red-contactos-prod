import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const migration = await readFile(
  new URL('../migrations/0008_undirected_relationships.sql', import.meta.url),
  'utf8'
);

function createDatabase(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE records (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL
    );
    CREATE TABLE relationships (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      target_id TEXT NOT NULL,
      FOREIGN KEY (source_id) REFERENCES records(id) ON DELETE CASCADE,
      FOREIGN KEY (target_id) REFERENCES records(id) ON DELETE CASCADE
    );
    CREATE UNIQUE INDEX idx_relationships_unique_directed
      ON relationships(source_id, target_id);
  `);
  db.exec(`
    INSERT INTO records (id, name) VALUES
      ('a', 'A'), ('b', 'B'), ('c', 'C');
  `);
  return db;
}

async function testConsolidation() {
  const directory = await mkdtemp(join(tmpdir(), 'red-contactos-migration-'));
  const path = join(directory, 'test.sqlite');
  let db;

  try {
    db = createDatabase(path);
    db.exec(`
      INSERT INTO relationships (id, source_id, target_id) VALUES
        ('z-id', 'a', 'b'),
        ('a-id', 'b', 'a'),
        ('c-id', 'a', 'c');
    `);

    db.exec(migration);

    assert.deepEqual(
      db
        .prepare('SELECT id, source_id, target_id FROM relationships ORDER BY id')
        .all()
        .map((row) => ({ ...row })),
      [
        { id: 'a-id', source_id: 'a', target_id: 'b' },
        { id: 'c-id', source_id: 'a', target_id: 'c' },
      ]
    );
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.ok(
      db
        .prepare("PRAGMA index_list('relationships')")
        .all()
        .some((index) => index.name === 'idx_relationships_unique_pair')
    );
    assert.throws(() => {
      db.prepare(
        'INSERT INTO relationships (id, source_id, target_id) VALUES (?, ?, ?)'
      ).run('inverse', 'b', 'a');
    });
    assert.throws(() => {
      db.prepare(
        'INSERT INTO relationships (id, source_id, target_id) VALUES (?, ?, ?)'
      ).run('self', 'a', 'a');
    });

  } finally {
    db?.close();
    await rm(directory, { recursive: true, force: true });
  }
}

async function testSelfLoopFailsSafely() {
  const directory = await mkdtemp(join(tmpdir(), 'red-contactos-migration-'));
  const path = join(directory, 'test.sqlite');
  let db;

  try {
    db = createDatabase(path);
    db.exec(`
      INSERT INTO relationships (id, source_id, target_id) VALUES
        ('valid', 'a', 'b'),
        ('self', 'a', 'a');
    `);

    assert.throws(() => db.exec(migration));
    assert.equal(
      db.prepare('SELECT COUNT(*) AS count FROM relationships').get().count,
      2
    );
    assert.equal(
      db.prepare('SELECT COUNT(*) AS count FROM relationships_undirected').get().count,
      0
    );

  } finally {
    db?.close();
    await rm(directory, { recursive: true, force: true });
  }
}

await testConsolidation();
await testSelfLoopFailsSafely();

console.log('Undirected migration tests passed: consolidation, constraints, foreign keys, and self-loop safety.');
