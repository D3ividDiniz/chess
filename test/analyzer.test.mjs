import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const root = process.cwd();
const chessUrl = pathToFileURL(path.join(root, 'node_modules/chess.js/dist/esm/chess.js')).href;
const classifierUrl = pathToFileURL(path.join(root, 'public/js/classifier.js')).href;
const mock = `
export const calls = [];
export async function configure() {}
export async function search(fen, options) {
  calls.push({ fen, ...options });
  const [board, turn, , , , number] = fen.split(' ');
  if (board.startsWith('7k/8/5KQ1')) return { best: 'g6g7', info: { kind: 'mate', value: 1 } };
  const best = options.onlyMove ?? (number === '1' ? (turn === 'w' ? 'e2e4' : 'c7c5') : 'g1f3');
  const value = options.onlyMove ? (turn === 'w' ? -100 : -300) : 100;
  return { best, info: { kind: 'cp', value } };
}`;
const mockUrl = `data:text/javascript;base64,${Buffer.from(mock).toString('base64')}`;
const { calls } = await import(mockUrl);
const { accuracy, winPercent } = await import(classifierUrl);
const source = (await readFile('public/js/analyzer.js', 'utf8')).replace("'/vendor/chess.js'", JSON.stringify(chessUrl)).replace("'./engine.js'", JSON.stringify(mockUrl)).replace("'./classifier.js'", JSON.stringify(classifierUrl));
const { pgnGame, analyze, sacrificeReplies } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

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
  assert.equal(result.analysis.worstMove, null);
  assert.equal(result.analysis.whiteAccuracy, 100);
});

test('accuracy compares both players at the same root and depth and skips the engine best move', async () => {
  const game = pgnGame('1. d4 d5 2. Nf3 *', 'accuracy');
  calls.length = 0;
  const { analysis } = await analyze(game, 8);
  const whiteLoss = winPercent(100) - winPercent(-100);
  const blackLoss = winPercent(100) - winPercent(-300);
  assert.deepEqual(calls.filter(call => call.onlyMove), game.moves.slice(0, 2).map(move => ({
    fen: move.before, depth: 8, onlyMove: move.uci,
  })));
  assert.equal(analysis.whiteAccuracy, accuracy([whiteLoss, 0]));
  assert.equal(analysis.blackAccuracy, accuracy([blackLoss]));
  assert.equal(analysis.worstMove.ply, 2);
  assert.ok(Math.abs(analysis.worstMove.loss - blackLoss) < 1e-10);
});

test('13.Bxb5 is a pawn capture; the available queen exchange is unrelated', () => {
  const game = pgnGame('[SetUp "1"]\n[FEN "r1bqr1k1/2p2pbp/2n2np1/1p2p3/1P2P3/5N1P/PB2BPP1/RN1Q1RK1 w - - 0 13"]\n\n13. Bxb5 *', 'bx-b5');
  assert.equal(game.moves[0].san, 'Bxb5');
  assert.deepEqual(sacrificeReplies(game.moves[0]), []);
});

test('a newly offered knight can be captured by a pawn', () => {
  const game = pgnGame('[SetUp "1"]\n[FEN "4k3/4p3/8/8/4N3/8/8/4K3 w - - 0 1"]\n\n1. Nd6+ *', 'offer');
  assert.deepEqual(sacrificeReplies(game.moves[0]).map(reply => reply.san), ['exd6']);
});

test('16.Nd5 offers a real sacrifice to exd5 while Nxd5 allows an even exchange', () => {
  const position = '3r1rk1/1p1qb1pp/p2ppn2/1Pp3N1/2P5/P1NQP2P/1B3PP1/R3K2R w KQ - 0 16';
  const game = pgnGame(`[SetUp "1"]\n[FEN "${position}"]\n\n16. Nd5 *`, 'nd5');
  assert.deepEqual(sacrificeReplies(game.moves[0]).map(reply => reply.san), ['exd5']);
});

test('17.Nxf7 does not offer a knight that could escape the trap on h8', () => {
  const position = '1r5N/3k1pp1/2pqbn1p/p2p4/8/P1P5/1P3PPP/RN1Q1RK1 w - - 1 17';
  const game = pgnGame(`[SetUp "1"]\n[FEN "${position}"]\n\n17. Nxf7 *`, 'nxf7');
  assert.deepEqual(sacrificeReplies(game.moves[0]), []);
});

test('quick review returns accuracy and candidate classifications at its requested depth', async () => {
  const game = pgnGame('1. d4 d5 2. Nf3 *', 'quick');
  calls.length = 0;
  const result = await analyze(game, 8, () => {}, { quick: true });
  assert.equal(result.analysis.depth, 8);
  assert.equal(result.analysis.tags.length, game.moves.length);
  assert.ok(Number.isFinite(result.analysis.whiteAccuracy));
  assert.ok(Number.isFinite(result.analysis.blackAccuracy));
  assert.ok(calls.every(call => call.depth === 8));
});

test('a game without moves is distinguishable from malformed PGN', () => {
  assert.throws(() => pgnGame('[Event "Aborted"]\n\n*', 'aborted'), error => error.code === 'PGN_EMPTY');
  assert.throws(() => pgnGame('1. e4 e9', 'invalid'), error => error.code !== 'PGN_EMPTY');
});
