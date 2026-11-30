import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const root = process.cwd();
const chessUrl = pathToFileURL(path.join(root, 'node_modules/chess.js/dist/esm/chess.js')).href;
const classifierUrl = pathToFileURL(path.join(root, 'public/js/classifier.js')).href;
// Deterministic UCI scores simulate a position with a forced mate before Qxf7#.
const mock = `export async function configure() {}\nexport async function search(fen) {\n const [board, turn] = fen.split(' ');\n if(board.startsWith('7k/8/5KQ1')) return {best:'g6g7',info:{kind:'mate',value:1}};\n return {best:'e2e4',info:{kind:'cp',value:turn==='w'?10:-10}};\n}`;
const mockUrl = `data:text/javascript;base64,${Buffer.from(mock).toString('base64')}`;
const source = (await readFile('public/js/analyzer.js', 'utf8')).replace("'/vendor/chess.js'", JSON.stringify(chessUrl)).replace("'./engine.js'", JSON.stringify(mockUrl)).replace("'./classifier.js'", JSON.stringify(classifierUrl));
const { pgnGame, analyze } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

test('PGN validation rejects invalid and empty input', () => {
  assert.throws(() => pgnGame('not a chess game', 'invalid'));
  assert.throws(() => pgnGame('', 'empty'));
});

test('PGN with setup preserves initial FEN and moves', () => {
  const pgn = '[SetUp "1"]\n[FEN "7k/8/5KQ1/8/8/8/8/8 w - - 0 1"]\n\n1. Qg7# 1-0';
  const game = pgnGame(pgn, 'mate');
  assert.equal(game.moves[0].before, '7k/8/5KQ1/8/8/8/8/8 w - - 0 1');
  assert.equal(game.moves[0].san, 'Qg7#');
});

test('checkmate is not classified as a missed mate and is displayed as mate', async () => {
  const pgn = '[SetUp "1"]\n[FEN "7k/8/5KQ1/8/8/8/8/8 w - - 0 1"]\n\n1. Qg7# 1-0';
  const game = pgnGame(pgn, 'mate');
  const result = await analyze(game, 8);
  assert.notEqual(result.analysis.tags[0].category, 'Erro Grave');
  assert.ok(result.analysis.mates[1] > 0);
  assert.equal(result.analysis.evals.length, game.moves.length + 1);
  assert.equal(result.analysis.bestMoves.length, game.moves.length + 1);
});
