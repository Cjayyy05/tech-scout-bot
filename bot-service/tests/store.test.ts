import { expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/store.js';

const repo = 'https://github.com/team/repo';
const alias = repo + '/tree/main';
it('consumes only the matching message once and expires after 24 hours', () => {
  const store = openStore(':memory:');
  try {
    store.rememberPitch('a',repo,0);
    store.rememberPitch('b',repo,0);
    expect(store.takePitch('other',1)).toBeUndefined();
    expect(store.takePitch('a',86399999)).toBe(repo);
    expect(store.takePitch('a',86399999)).toBeUndefined();
    expect(store.takePitch('b',86400000)).toBeUndefined();
  } finally { store.close(); }
});
it('persists claims across connections and counts manual scripts once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tech-bot-'));
  const db = join(dir, 'test.sqlite');
  const a = openStore(db), b = openStore(db);
  try {
    expect(a.unseen([repo,alias])).toEqual([repo]);
    expect(b.unseen([alias])).toEqual([repo]);
    expect(a.mark([repo,alias])).toEqual([repo]);
    expect(b.mark([alias])).toEqual([]);
    b.scripted(alias,'1');
    a.scripted(repo,'2');
    a.scripted('https://example.com/','3');
    expect(b.stats()).toEqual({seen:2, scripted:2});
    expect(b.unseen([alias])).toEqual([]);
  } finally {
    a.close(); b.close(); rmSync(dir, { recursive:true });
  }
});
it('claims the highest ranked unclaimed URLs only, rolling back invalid batches', () => {
  const db = openStore(':memory:');
  try {
    expect(() => db.mark([repo,'broken'])).toThrow();
    expect(db.mark([repo,alias,'https://example.org','https://example.com'],2))
      .toEqual([repo,'https://example.org/']);
    expect(db.unseen(['https://example.com'])).toEqual(['https://example.com/']);
  } finally { db.close(); }
});
it('uses observed gains in the last seven days and drops stale baselines', () => {
  const db = openStore(':memory:');
  try {
    const observe = (day:number,stars:number) => db.growth([{url:repo,stars}],day)[0]?.gain;
    expect(observe(1,100)).toBe(0);
    expect(observe(8,140)).toBe(40);
    expect(observe(9,160)).toBe(20);
    expect(observe(20,180)).toBe(0);
  } finally { db.close(); }
});
