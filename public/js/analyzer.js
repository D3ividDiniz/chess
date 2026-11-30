import { Chess } from '/vendor/chess.js';
import { configure, search } from './engine.js';
import { winPercent, classify, accuracy, tiers } from './classifier.js';

export const ANALYSIS_VERSION = 8;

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
  if (!history.length) {
    const error = new Error('Esta partida não tem lances válidos para analisar.');
    error.code = 'PGN_EMPTY';
    throw error;
  }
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

function outcomeWin(whiteScore, winner, color) {
  return winner ? (winner === color ? 100 : 0) : sideWin(whiteScore, color);
}

// Resolve exchanges on the offered square. Either side may decline a recapture.
function exchangeBalance(fen, square, mover) {
  const position = new Chess(fen);
  const balance = material(fen, mover);
  const replies = position.moves({ verbose: true })
    .filter(move => move.to === square && move.captured);
  const choose = position.turn() === mover ? Math.max : Math.min;
  return replies.reduce((best, reply) => choose(best, exchangeBalance(reply.after, square, mover)), balance);
}

function losingCaptures(position, square, mover, balance) {
  return position.moves({ verbose: true }).filter(reply =>
    reply.to === square && reply.captured &&
    balance - exchangeBalance(reply.after, square, mover) >= 2);
}

export function sacrificeReplies(move) {
  const origin = move.uci.slice(0, 2);
  const destination = move.uci.slice(2, 4);
  const position = new Chess(move.after);
  const piece = position.get(destination);
  if (!piece || piece.type === 'p' || piece.type === 'k' || move.pawn || position.isCheckmate()) return [];

  const balance = material(move.before, move.color);
  const replies = losingCaptures(position, destination, move.color, balance);
  if (!replies.length) return replies;

  // Check whether the move offers a piece that could have been saved.
  const before = new Chess(move.before);
  if (before.isCheck()) return replies;
  const threatFen = move.before.split(' ');
  threatFen[1] = position.turn();
  threatFen[3] = '-';
  const threatened = losingCaptures(new Chess(threatFen.join(' ')), origin, move.color, balance).length;
  if (!threatened) return replies;

  const escape = before.moves({ square: origin, verbose: true }).some(escapeMove =>
    !losingCaptures(new Chess(escapeMove.after), escapeMove.to, move.color, balance).length);
  return escape ? replies : [];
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
  if (playedScore < 50 || bestScore - playedScore > 1.25 || bestScore >= 92) return null;

  for (const reply of replies) {
    if (new Chess(reply.after).isGameOver()) continue;
    const response = await search(reply.after, { depth: verificationDepth });
    const acceptedScore = sideWin(scoreToWhite(reply.after, response.info), move.color);
    // Tactical payback is the compensation; it may recover material immediately elsewhere.
    if (acceptedScore >= playedScore - 2.5) return reply.san;
  }
  return null;
}

export async function analyze(game, depth, onProgress = () => {}, { quick = false } = {}) {
  const losses = { w: [], b: [] }, evals = [], mates = [], bestMoves = [], tags = [];
  let worstMove = null;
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
    const terminalScore = afterPosition.isCheckmate() ? { kind: 'mate', value: 0 }
      : afterPosition.isDraw() ? { kind: 'cp', value: 0 } : null;
    const afterSearch = terminalScore ? { best: null, info: terminalScore } : await search(move.after, { depth });
    const afterWhiteCp = scoreToWhite(move.after, afterSearch.info);
    const afterMateWinner = mateWinner(move.after, afterSearch.info);
    const beforeWin = sideWin(before.whiteCp, move.color);
    const afterWin = sideWin(afterWhiteCp, move.color);
    const loss = Math.max(0, beforeWin - afterWin);
    const sacrificeReply = quick
      ? (loss <= 2.5 && beforeWin < 92 && afterWin >= 50 && sacrificeReplies(move).length ? 'possível sacrifício' : null)
      : await verifiedSacrifice(move, depth, beforeWin, afterWin, loss);
    const preservesWinningMate = afterSearch.info?.kind === 'mate' && afterSearch.info.value <= 0;
    const forcedMateMiss = before.mateWinner === move.color && !preservesWinningMate;
    const category = classify({
      loss, bestMatch: move.uci === before.best, beforeWin, afterWin,
      sacrifice: Boolean(sacrificeReply), pawn: move.pawn, forcedMateMiss,
    });
    tags.push({ category, symbol: tiers[category].symbol, tone: tiers[category].tone, loss: Number(loss.toFixed(1)), ...(category === 'Brilhante' ? { sacrificeReply } : {}) });

    let accuracyLoss = 0;
    if (move.uci !== before.best) {
      const bestWin = outcomeWin(before.whiteCp, before.mateWinner, move.color);
      let playedWin = outcomeWin(afterWhiteCp, afterMateWinner, move.color);
      if (!terminalScore) {
        const { info } = await search(move.before, { depth, onlyMove: move.uci });
        playedWin = outcomeWin(scoreToWhite(move.before, info), mateWinner(move.before, info), move.color);
      }
      accuracyLoss = Math.max(0, bestWin - playedWin);
    }
    losses[move.color].push(accuracyLoss);
    if (accuracyLoss > (worstMove?.loss ?? 0)) worstMove = { ply: index + 1, loss: accuracyLoss };
    evals.push(afterWhiteCp);
    mates.push(afterSearch.info?.kind === 'mate' ? (afterSearch.info.value === 0 ? (afterPosition.turn() === 'w' ? -0.1 : 0.1) : afterSearch.info.value * (afterPosition.turn() === 'w' ? 1 : -1)) : null);
    bestMoves.push(afterSearch.best);
    before = { whiteCp: afterWhiteCp, best: afterSearch.best, mateWinner: afterMateWinner };
    onProgress(index + 1, game.moves.length, snapshot);
  }
  return {
    ...game,
    analysis: {
      version: ANALYSIS_VERSION, depth, evals, mates, bestMoves, tags,
      whiteAccuracy: accuracy(losses.w), blackAccuracy: accuracy(losses.b), worstMove,
      analyzedAt: new Date().toISOString(),
    },
  };
}
