import { Chess } from '/vendor/chess.js';
import { configure, search } from './engine.js';
import { winPercent, classify, accuracy, tiers } from './classifier.js';

export const ANALYSIS_VERSION = 5;

function cleanPgn(pgn) {
  return String(pgn || '')
    .replace(/\{\s*\[%[^}]*\]\s*\}/g, '')
    .replace(/\[%[^\]]*\]/g, '')
    .replace(/\uFEFF/g, '')
    .trim();
}

export function pgnGame(pgn, id) {
  const chess = new Chess();
  try { chess.loadPgn(cleanPgn(pgn), { strict: false }); }
  catch { throw new Error('Não consegui ler este PGN. Confira a partida e tente novamente.'); }
  const history = chess.history({ verbose: true });
  if (!history.length) throw new Error('Esta partida não tem lances válidos para analisar.');
  const replay = new Chess(history[0].before);
  const moves = history.map(move => {
    const before = replay.fen();
    const played = replay.move(move);
    return {
      san: played.san,
      uci: `${move.from}${move.to}${move.promotion || ''}`,
      before,
      after: replay.fen(),
      color: move.color,
      capture: Boolean(move.captured),
      pawn: move.piece === 'p',
    };
  });
  const headers = chess.getHeaders();
  const mate = chess.isCheckmate();
  return {
    id, pgn: cleanPgn(pgn), headers, moves,
    result: headers.Result || (mate ? (chess.turn() === 'w' ? '0-1' : '1-0') : '*'),
    white: headers.White || 'Brancas', black: headers.Black || 'Pretas',
    whiteRating: headers.WhiteElo || null, blackRating: headers.BlackElo || null,
    date: headers.Date || new Date().toISOString().slice(0, 10), timeControl: headers.TimeControl || '—',
  };
}

function material(fen, color) {
  const values = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
  return new Chess(fen).board().flat().reduce((total, piece) => total + (piece ? (piece.color === color ? 1 : -1) * values[piece.type] : 0), 0);
}

function scoreToWhite(fen, info) {
  if (!info || !['mate', 'cp'].includes(info.kind) || !Number.isFinite(info.value)) throw new Error('Stockfish não retornou uma avaliação válida. Tente novamente.');
  const raw = info.kind === 'mate' ? (info.value > 0 ? 1000 : -1000) : info.value;
  return fen.split(' ')[1] === 'w' ? raw : -raw;
}

function mateWinner(fen, info) {
  if (info?.kind !== 'mate') return null;
  const sideToMove = fen.split(' ')[1];
  return info.value > 0 ? sideToMove : sideToMove === 'w' ? 'b' : 'w';
}

function sideWin(whiteScore, color) {
  const whiteWin = winPercent(whiteScore);
  return color === 'w' ? whiteWin : 100 - whiteWin;
}

// Only a capture of the piece just moved can support this conservative label.
export function sacrificeReplies(move) {
  const destination = move.uci.slice(2, 4);
  const piece = new Chess(move.after).get(destination);
  if (!piece || piece.type === 'p' || piece.type === 'k' || move.pawn) return [];
  const balance = material(move.before, move.color);
  return new Chess(move.after).moves({ verbose: true }).filter(reply =>
    reply.to === destination && reply.captured === piece.type &&
    balance - material(reply.after, move.color) >= 2);
}

async function verifiedSacrifice(move, depth, beforeWin, afterWin, loss) {
  if (depth < 12 || loss > 2.5 || beforeWin >= 92 || afterWin < 50) return null;
  const replies = sacrificeReplies(move);
  if (!replies.length) return null;
  const verificationDepth = Math.min(19, depth + 2);
  const best = await search(move.before, { depth: verificationDepth });
  const played = best.best === move.uci ? best : await search(move.before, { depth: verificationDepth, onlyMove: move.uci });
  const bestScore = sideWin(scoreToWhite(move.before, best.info), move.color);
  const playedScore = sideWin(scoreToWhite(move.before, played.info), move.color);
  if (playedScore < 50 || playedScore >= 100 || bestScore - playedScore > 1.25 || bestScore >= 92) return null;

  const balance = material(move.before, move.color);
  for (const reply of replies) {
    const probe = new Chess(reply.after);
    if (probe.isGameOver()) continue;
    // Ordinary recaptures that immediately restore the material aren't sacrifices.
    if (probe.moves({ verbose: true }).some(next => next.to === reply.to && next.captured &&
        balance - material(next.after, move.color) < 2)) continue;
    const response = await search(reply.after, { depth: verificationDepth });
    const acceptedScore = sideWin(scoreToWhite(reply.after, response.info), move.color);
    if (acceptedScore < playedScore - 2.5 || !response.info.pv?.length) continue;
    for (const uci of response.info.pv.slice(0, 2)) {
      probe.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    }
    if (balance - material(probe.fen(), move.color) >= 2) return reply.san;
  }
  return null;
}

export async function analyze(game, depth, onProgress = () => {}) {
  const losses = { w: [], b: [] }, evals = [], mates = [], bestMoves = [], tags = [];
  await configure({ skill: 20, elo: 2800, unlimited: true });
  const initial = await search(game.moves[0].before, { depth });
  let before = { whiteCp: scoreToWhite(game.moves[0].before, initial.info), best: initial.best, mateWinner: mateWinner(game.moves[0].before, initial.info) };
  bestMoves.push(before.best);
  evals.push(before.whiteCp);
  mates.push(initial.info?.kind === 'mate' ? initial.info.value * (game.moves[0].before.split(' ')[1] === 'w' ? 1 : -1) : null);
  const snapshot = { evals, mates, bestMoves, tags };
  onProgress(0, game.moves.length, snapshot);
  for (let index = 0; index < game.moves.length; index += 1) {
    const move = game.moves[index];
    const afterPosition = new Chess(move.after);
    const afterSearch = afterPosition.isCheckmate() ? { best: null, info: {kind:'mate', value: 0} } : afterPosition.isDraw() ? {best:null, info:{kind:'cp', value:0}} : await search(move.after, { depth });
    const afterWhiteCp = scoreToWhite(move.after, afterSearch.info);
    const beforeWin = sideWin(before.whiteCp, move.color);
    const afterWin = sideWin(afterWhiteCp, move.color);
    const loss = Math.max(0, beforeWin - afterWin);
    const sacrificeReply = await verifiedSacrifice(move, depth, beforeWin, afterWin, loss);
    const preservesWinningMate = afterSearch.info?.kind === 'mate' && afterSearch.info.value <= 0;
    const forcedMateMiss = before.mateWinner === move.color && !preservesWinningMate;
    const category = classify({
      loss, bestMatch: move.uci === before.best, beforeWin, afterWin,
      sacrifice: Boolean(sacrificeReply), pawn: move.pawn, forcedMateMiss,
    });
    tags.push({ category, symbol: tiers[category].symbol, tone: tiers[category].tone, loss: Number(loss.toFixed(1)), ...(category === 'Brilhante' ? { sacrificeReply } : {}) });
    losses[move.color].push(loss);
    evals.push(afterWhiteCp);
    mates.push(afterSearch.info?.kind === 'mate' ? (afterSearch.info.value === 0 ? (afterPosition.turn() === 'w' ? -0.1 : 0.1) : afterSearch.info.value * (afterPosition.turn() === 'w' ? 1 : -1)) : null);
    bestMoves.push(afterSearch.best);
    before = { whiteCp: afterWhiteCp, best: afterSearch.best, mateWinner: mateWinner(move.after, afterSearch.info) };
    onProgress(index + 1, game.moves.length, snapshot);
  }
  return {
    ...game,
    analysis: {
      version: ANALYSIS_VERSION, depth, evals, mates, bestMoves, tags,
      whiteAccuracy: accuracy(losses.w), blackAccuracy: accuracy(losses.b),
      analyzedAt: new Date().toISOString(),
    },
  };
}
