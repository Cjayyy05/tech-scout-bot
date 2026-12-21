import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseSource } from './sources.js';

export function openStore(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS pending_pitches(
      message_id TEXT PRIMARY KEY, url TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sources(
      url TEXT PRIMARY KEY,
      first_seen TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      scripted_at TEXT
    );
    CREATE TABLE IF NOT EXISTS runs(
      id INTEGER PRIMARY KEY, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      event TEXT NOT NULL, detail TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS stars(
      url TEXT NOT NULL, day INTEGER NOT NULL, count INTEGER NOT NULL,
      PRIMARY KEY(url, day)
    );
  `);
  const exists = db.prepare('SELECT 1 FROM sources WHERE url=?');
  const insert = db.prepare('INSERT OR IGNORE INTO sources(url) VALUES(?)');
  const record = db.prepare('INSERT INTO runs(event, detail) VALUES(?, ?)');
  const complete = db.prepare(`INSERT INTO sources(url, scripted_at) VALUES(?, CURRENT_TIMESTAMP)
    ON CONFLICT(url) DO UPDATE SET scripted_at=CURRENT_TIMESTAMP`);
  function log(event: string, detail: unknown) {
    record.run(event, JSON.stringify(detail).slice(0, 8000));
  }
  // The unique constraint arbitrates two scouts racing between check and mark.
  const reserve = db.transaction((urls: string[], limit: number, run: string) => {
    const claimed: string[] = [];
    for (const input of urls) {
      const url = parseSource(input).url;
      if (insert.run(url).changes) claimed.push(url);
      if (claimed.length >= limit) break;
    }
    log('scout', { run, claimed });
    return claimed;
  });
  return {
    log,
    rememberPitch(messageId: string, url: string, now = Date.now()) {
      db.prepare('DELETE FROM pending_pitches WHERE expires <= ?').run(now);
      db.prepare('INSERT INTO pending_pitches VALUES(?,?,?)')
        .run(messageId, parseSource(url).url, now + 86_400_000);
    },
    takePitch(messageId: string, now = Date.now()) {
      const row = db.prepare('DELETE FROM pending_pitches WHERE message_id=? AND expires>? RETURNING url')
        .get(messageId, now) as {url: string} | undefined;
      return row?.url;
    },
    growth: db.transaction((repos: { url: string; stars: number }[], day = Math.floor(Date.now() / 86400000)) => {
      db.prepare('DELETE FROM stars WHERE day < ?').run(day - 7);
      const first = db.prepare('SELECT count FROM stars WHERE url=? ORDER BY day LIMIT 1');
      const save = db.prepare('INSERT OR IGNORE INTO stars VALUES(?,?,?)');
      return repos.map(({ url, stars }) => {
        save.run(url, day, stars);
        return { url, gain: stars - (first.get(url) as { count: number }).count };
      });
    }),
    unseen(urls: string[]) {
      return [...new Set(urls.map(s => parseSource(s).url))].filter(url => !exists.get(url));
    },
    mark(urls: string[], limit = urls.length, run = '') {
      return reserve.immediate(urls, limit, run);
    },
    scripted: db.transaction((input: string, run: string) => {
      const url = parseSource(input).url;
      complete.run(url);
      log('scripted', { run, url });
    }),
    stats() {
      return db.prepare('SELECT count(*) seen, count(scripted_at) scripted FROM sources').get() as
        { seen: number; scripted: number };
    },
    close: () => db.close(),
  };
}
export type Store = ReturnType<typeof openStore>;
