import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const source = await readFile('public/js/identity.js', 'utf8');
const { inferChessUsername } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const game = (white, black, id) => ({ white, black, id: `https://www.chess.com/game/live/${id}` });
test('infers the recurring player regardless of color', () => {
  assert.equal(inferChessUsername([game('MinhaConta', 'A', 1), game('B', 'minhaconta', 2), game('MinhaConta', 'C', 3)]), 'minhaconta');
});
test('does not guess from one or ambiguous games', () => {
  assert.equal(inferChessUsername([game('A', 'B', 1)]), '');
  assert.equal(inferChessUsername([game('A', 'B', 1), game('B', 'A', 2)]), '');
});
