import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { webcrypto } from 'node:crypto';

const storageSource = await readFile('public/js/storage.js', 'utf8');
const syncSource = await readFile('public/js/sync.js', 'utf8');
const { recentArchives } = await import(`data:text/javascript;base64,${Buffer.from(syncSource).toString('base64')}`);

function storage() {
  const values = new Map();
  globalThis.localStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
  };
  globalThis.crypto ||= webcrypto;
  return values;
}

const loadStore = async () => import(`data:text/javascript;base64,${Buffer.from(storageSource + `\n// ${Math.random()}`).toString('base64')}`);

test('legacy library migrates once and stays isolated between accounts', async () => {
  const values = storage();
  const game = { id: 'game1', pgn: '1. e4 *', moves: [], analysis: { version: 8, analyzedAt: '2026-01-01' } };
  values.set('peleleca_data_v1', JSON.stringify({ games: [game] }));
  const store = await loadStore();
  store.setOwner('first');
  assert.equal(store.read().games[0].id, 'game1');
  assert.ok(store.dirty().game1);
  store.setOwner('second');
  assert.equal(store.read().games.length, 0);
  store.setOwner(null);
  assert.equal(store.read().games.length, 0);
  store.setOwner('first');
  assert.equal(store.read().games[0].analysis.version, 8);
});

test('reconciliation keeps unsent analysis and respects remote deletions', async () => {
  storage();
  const store = await loadStore();
  store.setOwner('first');
  store.merge([{ id: 'old', moves: [] }, { id: 'pending', moves: [], analysis: { version: 8 } }]);
  const marked = store.markDirty([store.get('pending')]);
  store.reconcile([{ id: 'pending', moves: [] }]);
  assert.equal(store.read().games.length, 1);
  assert.equal(store.get('pending').analysis.version, 8);
  store.markDirty([store.get('pending')]);
  store.clearDirty(marked);
  assert.ok(store.dirty().pending);
});

test('incremental sync fetches the last month and later months', () => {
  const archives = ['https://api.chess.com/pub/player/a/games/2026/10', 'https://api.chess.com/pub/player/a/games/2026/11', 'https://api.chess.com/pub/player/a/games/2026/12'];
  assert.deepEqual(recentArchives(archives, null), ['2026/12']);
  assert.deepEqual(recentArchives(archives, '2026-11-15T12:30:00Z'), ['2026/11', '2026/12']);
});
