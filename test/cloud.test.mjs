import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = (await readFile('public/js/cloud.js', 'utf8')).replace(
  "import { pgnGame } from './analyzer.js';",
  'const pgnGame = (pgn, id) => ({ pgn, id, moves: [] });',
);
const load = () => import(`data:text/javascript;base64,${Buffer.from(source + `\n// ${Math.random()}`).toString('base64')}`);

test('uploads games in batches with their analysis and stable identifiers', async () => {
  const cloud = await load();
  const calls = [];
  cloud.connect({ rpc: async (name, data) => { calls.push({ name, data }); return { error: null }; } }, { id: 'user1' });
  const games = Array.from({ length: 101 }, (_, index) => ({
    id: `https://www.chess.com/game/live/${index}`, pgn: '1. e4 *',
    analysis: index === 0 ? { version: 8, analyzedAt: '2026-11-30T00:00:00Z' } : undefined,
  }));
  await cloud.save(games);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].name, 'save_chess_games_for_user');
  assert.equal(calls[0].data.expected_user, 'user1');
  assert.equal(calls[0].data.games.length, 100);
  assert.equal(calls[1].data.games.length, 1);
  assert.equal(calls[0].data.games[0].source, 'chesscom');
  assert.equal(calls[0].data.games[0].analysis.version, 8);
});

test('a queued write cannot run under a different account', async () => {
  const cloud = await load();
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const calls = [];
  const client = { rpc: async (_name, data) => { calls.push(data); await wait; return { error: null }; } };
  cloud.connect(client, { id: 'user1' });
  const first = cloud.save([{ id: 'local-1', pgn: '1. e4 *' }]);
  const second = cloud.save([{ id: 'local-2', pgn: '1. d4 *' }]);
  await Promise.resolve();
  cloud.connect(client, { id: 'user2' });
  release();
  await assert.rejects(first, /conta mudou/);
  await assert.rejects(second, /conta mudou/);
  assert.equal(calls.length, 1);
});

test('stores the Chess.com username even when no cursor exists yet', async () => {
  const cloud = await load();
  const calls = [];
  cloud.connect({ rpc: async (name, data) => { calls.push({ name, data }); return { error: null }; } }, { id: 'user1' });
  await cloud.advance('example', null);
  assert.equal(calls[0].name, 'advance_chess_sync_for_user');
  assert.equal(calls[0].data.latest, null);
  assert.equal(calls[0].data.expected_user, 'user1');
});

test('quick analyses and games use one request per hundred', async () => {
  const cloud = await load();
  const calls = [];
  cloud.connect({ rpc: async (name, data) => { calls.push({ name, data }); return { error: null }; } }, { id: 'user1' });
  const games = Array.from({ length: 101 }, (_, index) => ({
    id: `local-${index}`, pgn: '1. e4 *', quickAnalysis: { version: 1, whiteAccuracy: 85 },
  }));
  await cloud.saveQuick(games);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].name, 'save_chess_quick_analyses');
  assert.equal(calls[0].data.items.length, 100);
  assert.equal(calls[0].data.items[0].game.pgn, '1. e4 *');
  assert.equal(calls[0].data.items[0].data.whiteAccuracy, 85);
});
