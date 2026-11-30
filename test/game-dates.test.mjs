import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const source = await readFile('public/js/game-dates.js', 'utf8');
const { compareGameDates, displayGameDate } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
test('orders games using their full date and time', () => {
  const games = [{id:'old',date:'2025.12.31'}, {id:'early',playedAt:'2026-01-01T08:00:00Z'}, {id:'late',playedAt:'2026-01-01T21:00:00Z'}];
  assert.deepEqual(games.sort(compareGameDates).map(game => game.id), ['late','early','old']);
});
test('shows the year only for a different year', () => {
  assert.equal(displayGameDate({date:'2026.11.30'}, 2026), '30/11');
  assert.equal(displayGameDate({date:'2026.11.30'}, 2027), '30/11/26');
  assert.equal(displayGameDate({playedAt:'2025-01-01T10:00:00Z'}, 2027), '01/01/25');
  assert.equal(displayGameDate({date:'????.??.??'}, 2027), '');
});
