import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const dates = await readFile('public/js/game-dates.js', 'utf8');
const dateUrl = `data:text/javascript;base64,${Buffer.from(dates).toString('base64')}`;
const source = (await readFile('public/js/recent-sync.js', 'utf8')).replace("'./game-dates.js'", JSON.stringify(dateUrl));
const { syncRecent } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const game = i => ({ id: String(i), playedAt: new Date(1700000000000 + i * 1000).toISOString() });
function loader(source, calls) {
  return async (offset, size) => { calls.push([offset, size]); const games = source.slice(offset, offset + size); return { games, count: games.length }; };
}
test('cold cache loads only the 500 most recent games', async () => {
  const calls = [], remote = Array.from({length:2000}, (_,i) => game(2000-i));
  const result = await syncRecent({ cachedGames: [], cacheReady: false, loadPage: loader(remote,calls) });
  assert.deepEqual(calls, [[0,500]]);
  assert.equal(result.games.length, 500);
  assert.equal(result.games[0].id, '2000');
});
test('stops as soon as a batch overlaps the cache and keeps the newest 500', async () => {
  const calls = [], remote = Array.from({length:2000}, (_,i) => game(2000-i));
  const cache = remote.slice(21,521);
  const result = await syncRecent({ cachedGames: cache, cacheReady: true, loadPage: loader(remote,calls) });
  assert.deepEqual(calls, [[0,10],[10,10],[20,10]]);
  assert.equal(result.games.length, 500);
  assert.equal(result.games[0].id, '2000');
  assert.equal(result.games.at(-1).id, '1501');
});
test('caps remote checks at 500 when cache does not overlap', async () => {
  const calls = [], remote = Array.from({length:2000}, (_,i) => game(2000-i));
  const result = await syncRecent({ cachedGames: [game(1)], cacheReady: true, loadPage: loader(remote,calls) });
  assert.equal(calls.length, 50);
  assert.deepEqual(calls.at(-1), [490,10]);
  assert.equal(result.games.length, 500);
});
test('a short history does not request pages after the end', async () => {
  const calls = [], remote = [game(3),game(2),game(1)];
  const result = await syncRecent({ cachedGames: [game(2),game(1)], cacheReady: true, loadPage: loader(remote,calls) });
  assert.equal(calls.length,1);
  assert.equal(result.hasMore, false);
  assert.deepEqual(result.games.map(g => g.id), ['3','2','1']);
});
