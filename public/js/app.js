import {Chess} from '/vendor/chess.js';
import * as Store from './storage.js';
import * as Cloud from './cloud.js';
import * as Pending from './pending.js';
import * as GameCache from './game-cache.js';
import { recentArchives } from './sync.js';
import { inferChessUsername } from './identity.js';
import { resumeImport } from './history-import.js';
import { compareGameDates, displayGameDate } from './game-dates.js';
import {pgnGame,analyze,ANALYSIS_VERSION} from './analyzer.js';
import {start, search, configure} from './engine.js';
import {winPercent, classify, tiers} from './classifier.js';
import {drawArrows} from './boardOverlay.js';
import {pieceSvg} from './pieces.js';
import {runExclusive, isBusy} from './busy.js';

const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)];
let games=Store.read().games.slice(),active=null,ply=0,flipped=false,gameFilter='all', archiveUser='';
let hydrationOwner = null;
let pageOffset = 0, cloudHasMore = false, pageLoading = false, visibleLimit = 500, librarySyncing = false;
let freeMode=false, variation=[], variationCursor=0, selectedSquare=null, showBest=false, liveResult=null, liveRequest=0, analysisRunning=false;
function currentChess(){ const start=active?.moves?.[0]?.before; const chess=start?new Chess(start):new Chess(); for(let i=0;i<ply;i++)chess.move(active.moves[i].san); for(let i=0;i<variationCursor;i++)chess.move(variation[i]); return chess; }
function resetVariation(){ variation=[]; variationCursor=0; selectedSquare=null; liveResult=null; liveRequest++; }
function displayEval(cp){return `${cp>=0?'+':''}${(cp/100).toFixed(1)}`;}
async function evaluateVariation() {
  if (!freeMode || !active || !variationCursor) return;
  const chess = currentChess();
  const fen = chess.fen();
  const last = variation[variationCursor - 1];
  const ticket = ++liveRequest;
  const isCurrent = () => ticket === liveRequest && freeMode && currentChess().fen() === fen;
  const whiteCp = (info, position) => {
    if (!info?.kind) throw new Error('Avaliação indisponível.');
    const score = info.kind === 'mate' ? (info.value > 0 ? 1000 : -1000) : info.value;
    return score * (position.turn() === 'w' ? 1 : -1);
  };
  liveResult = null;
  renderGame();
  try {
    await configure({ skill: 20, elo: 2800, unlimited: true });
    if (!isCurrent()) return;
    const result = chess.isGameOver() ? {
      best: null, info: chess.isCheckmate() ? { kind: 'mate', value: 0 } : { kind: 'cp', value: 0 },
    } : await search(fen, { depth: 12 });
    if (!isCurrent()) return;

    const cp = whiteCp(result.info, chess);
    const before = new Chess(last.before);
    const baseline = Number.isFinite(last.beforeCp) ? { cp: last.beforeCp, best: last.beforeBest } : null;
    const beforeSearch = baseline ? null : await search(last.before, { depth: 12 });
    if (!isCurrent()) return;
    const beforeCp = baseline?.cp ?? whiteCp(beforeSearch.info, before);
    const moverWin = score => last.color === 'w' ? winPercent(score) : 100 - winPercent(score);
    const beforeWin = moverWin(beforeCp);
    const afterWin = moverWin(cp);
    const category = classify({
      loss: Math.max(0, beforeWin - afterWin), bestMatch: last.uci === (baseline?.best ?? beforeSearch?.best),
      beforeWin, afterWin, sacrifice: false, pawn: last.piece === 'p', forcedMateMiss: false,
    });
    const side = chess.turn() === 'w' ? 1 : -1;
    const mate = result.info.kind === 'mate' ? (result.info.value || -0.1) * side : null;
    liveResult = { cp, mate, best: result.best, category };
  } catch {
    if (!isCurrent()) return;
    liveResult = { error: true };
  }
  renderGame();
}

let partialAnalysis, analysisError=false;

async function saveGames(items) {
  Store.merge(items);
  if (!Cloud.signedIn()) return;
  const owner = Store.owner();
  try {
    const marked = Store.markDirty(items);
    if (hydrationOwner === owner) return;
    await Cloud.save(items);
    if (Store.owner() === owner) Store.clearDirty(marked);
  } catch (error) { notice(Store.isDurable() ? error.message : `${error.message} Mantenha a página aberta para não perder os dados.`, true); }
}

function notice(msg,error=false){const el=$('#notice');el.textContent=msg;el.classList.toggle('error',error);el.hidden=false;clearTimeout(notice.timer);notice.timer=setTimeout(()=>el.hidden=true,4000)}
function squareName(r,c){return'abcdefgh'[flipped?7-c:c]+(flipped?r+1:8-r)}
function reviewSound(move){try{const C=window.AudioContext||window.webkitAudioContext,ctx=new C(),osc=ctx.createOscillator(),gain=ctx.createGain();osc.type='sine';osc.frequency.value=move?.checkmate||move?.san?.includes('#')?790:move?.check||move?.san?.includes('+')?670:move?.capture?300:450;gain.gain.setValueAtTime(.035,ctx.currentTime);gain.gain.exponentialRampToValueAtTime(.001,ctx.currentTime+.075);osc.connect(gain);gain.connect(ctx.destination);osc.start();osc.stop(ctx.currentTime+.08);osc.onended=()=>ctx.close()}catch{}}
function renderBoard(target, chess) {
  const previous = target._boardState;
  const state = { game: active?.id, ply, variationCursor, flipped, fen: chess.fen(), selectedSquare, freeMode };
  if (previous && Object.keys(state).every(key => previous[key] === state[key])) return;
  const squares = document.createDocumentFragment();
  const matrix = chess.board();
  const move = variationCursor ? variation[variationCursor - 1] : active?.moves[ply - 1];
  const legal = selectedSquare && freeMode ? new Set(chess.moves({ square: selectedSquare, verbose: true }).map(item => item.to)) : new Set();
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const square = document.createElement('div');
      const name = squareName(row, col);
      square.className = `square ${(row + col) % 2 ? 'dark' : 'light'}`;
      square.dataset.square = name;
      const piece = matrix[flipped ? 7 - row : row][flipped ? 7 - col : col];
      if (piece) {
        const span = document.createElement('span');
        span.className = 'piece';
        span.innerHTML = pieceSvg(piece);
        square.append(span);
      }
      if (name === move?.uci?.slice(0, 2)) square.classList.add('last-from');
      if (name === move?.uci?.slice(2, 4)) square.classList.add('last-to');
      if (name === selectedSquare) square.classList.add('selected-square');
      if (legal.has(name)) square.classList.add(piece ? 'capture' : 'legal');
      if (!col || row === 7) {
        const coordinate = document.createElement('span');
        coordinate.className = `square-coordinate ${!col ? 'square-rank' : 'square-file'}`;
        coordinate.textContent = name[!col ? 1 : 0];
        coordinate.setAttribute('aria-hidden', 'true');
        square.append(coordinate);
      }
      if (!col && row === 7) {
        const file = document.createElement('span');
        file.className = 'square-coordinate square-file';
        file.textContent = name[0];
        file.setAttribute('aria-hidden', 'true');
        square.append(file);
      }
      squares.append(square);
    }
  }
  target.replaceChildren(squares);
  target._boardState = state;
  if (previous && previous.game === state.game && previous.flipped === flipped &&
      !previous.variationCursor && !variationCursor && Math.abs(previous.ply - ply) === 1 &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const forward = ply > previous.ply;
    const moved = active?.moves[(forward ? ply : previous.ply) - 1];
    const from = moved?.uci?.slice(forward ? 0 : 2, forward ? 2 : 4);
    const to = moved?.uci?.slice(forward ? 2 : 0, forward ? 4 : 2);
    const origin = from && target.querySelector(`[data-square="${from}"]`);
    const destination = to && target.querySelector(`[data-square="${to}"]`);
    const piece = destination?.querySelector('.piece');
    if (origin && piece) {
      const start = origin.getBoundingClientRect(), end = destination.getBoundingClientRect();
      destination.style.overflow = 'visible';
      destination.style.zIndex = '4';
      const animation = piece.animate([{ transform: `translate(${start.left - end.left}px, ${start.top - end.top}px)` }, { transform: 'translate(0, 0)' }], { duration: 140, easing: 'ease-out' });
      animation.onfinish = () => { destination.style.overflow = ''; destination.style.zIndex = ''; };
    }
  }
}

function renderPlayer(target, white, analysis) {
  const name = white ? active.white : active.black;
  const rating = white ? active.whiteRating : active.blackRating;
  const accuracy = white ? analysis?.whiteAccuracy : analysis?.blackAccuracy;
  const dot = document.createElement('span');
  dot.className = white ? 'player-color' : 'player-color black';
  dot.setAttribute('aria-label', white ? 'Brancas' : 'Pretas');
  const label = document.createElement('strong');
  label.textContent = rating ? `${name} · ${rating}` : name;
  target.replaceChildren(dot, label);
  if (accuracy != null) {
    const score = document.createElement('span');
    score.className = 'player-accuracy';
    score.textContent = `${accuracy}%`;
    score.title = 'Precisão estimada';
    target.append(score);
  }
}

function renderGame() {
  if (!active) return;
  const chess = currentChess();
  const analysis = active.analysis?.version === ANALYSIS_VERSION ? active.analysis : partialAnalysis;
  const currentMove = active.moves[ply - 1];
  const tag = !freeMode && currentMove ? analysis?.tags[ply - 1] : null;
  renderBoard($('#board'), chess);
  renderPlayer($('#player-top'), flipped, analysis);
  renderPlayer($('#player-bottom'), !flipped, analysis);

  const cp = variationCursor ? liveResult?.cp : analysis?.evals[ply];
  const mate = variationCursor ? liveResult?.mate : analysis?.mates[ply];
  const evaluation = cp == null ? '—' : mate != null
    ? `${mate > 0 ? '+' : '−'}M${Math.floor(Math.abs(mate))}` : displayEval(cp);
  $('#eval-label').textContent = evaluation;
  $('.eval-meter').setAttribute('aria-label', cp == null ? 'Avaliação indisponível' : `Avaliação: ${evaluation}`);
  const whiteShare = mate != null ? (mate > 0 ? 100 : 0) : winPercent(cp);
  $('#eval-white').style.width = `${flipped ? 100 - whiteShare : whiteShare}%`;
  $('#eval-white').style.background = flipped ? '#16171b' : '#f5eee3';
  $('.eval-meter').style.background = flipped ? '#f5eee3' : '#16171b';

  const best = variationCursor ? liveResult?.best : analysis?.bestMoves[freeMode ? ply : ply - 1];
  drawArrows(showBest && (freeMode || best !== currentMove?.uci) ? best : null, null, flipped);
  const category = variationCursor ? liveResult?.category : tag?.category;
  const currentTag = tiers[category];
  const waiting = variationCursor ? !liveResult : analysisRunning && (!analysis || !analysis.tags[ply - 1]);
  const feedback = $('.move-feedback');
  const badge = $('#insight-badge');
  const title = $('#insight-title');
  const label = waiting ? 'Analisando…' : variationCursor
    ? liveResult?.category || (liveResult?.error ? 'Avaliação indisponível' : '')
    : tag?.category || '';
  feedback.dataset.tone = waiting ? '' : currentTag?.tone || '';
  badge.hidden = !waiting && !currentTag;
  badge.classList.toggle('loading', waiting);
  badge.textContent = waiting ? '' : currentTag?.symbol || '';
  title.hidden = !label;
  title.textContent = label;
  $('#analyze-button').hidden = !analysisError;
  $('#prev-move').disabled = ply === 0 && !variationCursor;
  $('#next-move').disabled = variation.length ? variationCursor >= variation.length : ply >= active.moves.length;
  $('#mode-toggle').lastChild.textContent = freeMode ? 'Revisão' : 'Análise livre';
  $('#best-toggle').textContent = showBest ? 'Ocultar melhor lance' : 'Mostrar melhor lance';

  const brilliantSelect = $('#brilliant-moves');
  const brilliantPlies = (analysis?.tags || []).flatMap((entry, index) => entry.category === 'Brilhante' ? [index + 1] : []);
  brilliantSelect.hidden = !brilliantPlies.length;
  brilliantSelect.replaceChildren(new Option(`Brilhantes (${brilliantPlies.length})`, ''));
  for (const index of brilliantPlies) brilliantSelect.add(new Option(moveLabel(active.moves[index - 1]), String(index)));

  const worstButton = $('#worst-move');
  const worst = analysis?.worstMove;
  worstButton.hidden = !worst || worst.loss < 0.05;
  if (!worstButton.hidden) {
    const loss = worst.loss.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
    worstButton.dataset.jumpPly = worst.ply;
    worstButton.textContent = `Maior perda · ${moveLabel(active.moves[worst.ply - 1])} (−${loss} p.p.)`;
  }

  const variationLine = $('#variation-line');
  variationLine.hidden = !variation.length;
  variationLine.textContent = variation.length ? 'Variante: ' + variation.map(move => move.san).join(' ') : '';
  renderMoveStrip(analysis);
}

function moveLabel(move) {
  return `${move.before.split(' ')[5]}${move.color === 'w' ? '.' : '…'} ${move.san}`;
}

function renderMoveStrip(analysis) {
  const host = $('#moves');
  const scroll = host.scrollLeft;
  const fragment = document.createDocumentFragment();
  for (const [index, move] of active.moves.entries()) {
    const button = document.createElement('button');
    const tag = analysis?.tags[index];
    const selected = ply === index + 1;
    button.type = 'button';
    button.className = 'move-btn' + (selected ? ' active' : '');
    button.dataset.ply = index + 1;
    button.textContent = moveLabel(move);
    if (selected) button.setAttribute('aria-current', 'step');
    if (tag) button.setAttribute('aria-label', `${button.textContent}, ${tag.category}`);
    fragment.append(button);
  }
  host.replaceChildren(fragment);
  host.scrollLeft = scroll;
  const selected = host.querySelector('.active');
  if (selected && host.clientWidth && (selected.offsetLeft < scroll || selected.offsetLeft + selected.offsetWidth > scroll + host.clientWidth)) {
    host.scrollLeft = selected.offsetLeft - host.clientWidth / 2 + selected.offsetWidth / 2;
  } else if (!ply) host.scrollLeft = 0;
}

function rememberUsername(username) {
  try { localStorage.setItem(`dabliu-chess-username:${Store.owner() || 'guest'}`, username); } catch {}
}
function knownUsername() {
  try { return localStorage.getItem(`dabliu-chess-username:${Store.owner() || 'guest'}`) || ''; } catch { return ''; }
}

function gameSide(game) {
  if (!archiveUser) return null;
  return game.white.toLowerCase() === archiveUser ? 'w'
    : game.black.toLowerCase() === archiveUser ? 'b' : null;
}

function renderGameList() {
  const host = $('#games-list');
  const saved = new Map(Store.read().games.map(game => [game.id, game]));
  const visible = games.slice().sort(compareGameDates).filter(game => gameFilter === 'all' || (gameFilter === 'saved'
    ? saved.has(game.id)
    : saved.get(game.id)?.analysis?.version === ANALYSIS_VERSION && saved.get(game.id).analysis.tags.some(tag => tag.category === 'Brilhante')));
  $('#list-heading').hidden = !games.length;
  $('#game-count').textContent = `${Math.min(visible.length, visibleLimit)} partidas${visible.length > visibleLimit || cloudHasMore ? ' carregadas' : ''}`;
  $('#filter-select').hidden = !games.some(game => saved.has(game.id)) && gameFilter === 'all';
  host.replaceChildren();
  if (!visible.length) {
    const state = document.createElement('div');
    state.className = 'empty-list';
    state.textContent = games.length ? 'Nenhuma partida neste filtro.' : 'Busque suas partidas ou importe um PGN.';
    host.append(state);
  }
  for (const game of visible.slice(0, visibleLimit)) {
    const side = gameSide(game);
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'game-row';
    const result = document.createElement('span');
    const win = side === 'w' ? '1-0' : '0-1';
    const draw = game.result === '1/2-1/2';
    result.className = 'result-mark';
    result.textContent = side ? (draw ? '=' : game.result === '*' ? '–' : game.result === win ? '+' : '−') : '–';
    if (side && !draw && game.result !== '*') result.classList.add(game.result === win ? 'win' : 'loss');
    result.setAttribute('aria-label', side && !draw && game.result !== '*' ? (game.result === win ? 'Vitória' : 'Derrota') : draw ? 'Empate' : game.result);
    const name = document.createElement('strong');
    name.textContent = side === 'w' ? game.black : side === 'b' ? game.white : `${game.white} × ${game.black}`;
    const meta = document.createElement('small');
    const date = displayGameDate(game);
    const time = /^(\d+)(?:\+(\d+))?$/.exec(game.timeControl);
    const clock = time && Number(time[1]) % 60 === 0 ? `${Number(time[1]) / 60}+${time[2] || '0'}` : '';
    meta.textContent = [clock, date].filter(Boolean).join(' · ');
    const stats = document.createElement('small');
    stats.className = 'game-stats';
    const rating = side === 'w' ? game.whiteRating : side === 'b' ? game.blackRating : null;
    const analysis = Store.dirty()[game.id] ? (saved.get(game.id)?.analysis || game.analysis) : (game.analysis || saved.get(game.id)?.analysis);
    const accuracy = analysis?.version === ANALYSIS_VERSION ? (side === 'w' ? analysis.whiteAccuracy : side === 'b' ? analysis.blackAccuracy : null) : null;
    const quick = game.quickAnalysis || saved.get(game.id)?.quickAnalysis;
    const estimate = side === 'w' ? quick?.whiteAccuracy : side === 'b' ? quick?.blackAccuracy : null;
    stats.textContent = [accuracy != null ? `${accuracy}%` : estimate != null ? `≈${estimate}%` : '', rating].filter(Boolean).join(' · ');
    if (accuracy != null) stats.setAttribute('aria-label', `Seu rating ${rating || 'indisponível'}, precisão ${accuracy}%`);
    meta.className = 'game-details';
    row.append(result, name, stats, meta);
    row.onclick = () => selectGame(game.id);
    host.append(row);
  }
  if (visible.length > visibleLimit || cloudHasMore || librarySyncing) {
    const more = document.createElement('button');
    more.className = 'load-more-games';
    more.textContent = pageLoading || (librarySyncing && visible.length <= visibleLimit) ? 'Carregando…' : 'Carregar mais partidas';
    more.disabled = pageLoading || (librarySyncing && visible.length <= visibleLimit);
    more.onclick = loadMoreGames;
    host.append(more);
  }
}

async function attachQuick(games) {
  const quick = await Cloud.loadQuickFor(games);
  const byId = new Map(games.map(game => [game.id, game]));
  for (const item of quick) { const game = byId.get(item.source_game_id); if (game) game.quickAnalysis = item.data; }
}

async function loadMoreGames() {
  if (pageLoading) return;
  pageLoading = true;
  const owner = Store.owner();
  renderGameList();
  try {
    if (cloudHasMore && !librarySyncing) {
      const page = await Cloud.loadPage(pageOffset);
      await attachQuick(page.games);
      if (Store.owner() !== owner) return;
      pageOffset += page.count;
      cloudHasMore = page.count === 500;
      Store.merge(page.games);
      const all = new Map(games.map(game => [game.id, game]));
      const saved = new Map(Store.read().games.map(game => [game.id, game]));
      for (const game of page.games) all.set(game.id, saved.get(game.id) || game);
      games = [...all.values()];
    }
    visibleLimit += 500;
  } catch (error) { notice(error.message, true); }
  finally { pageLoading = false; if (Store.owner() === owner) renderGameList(); }
}
function selectGame(id) {
  const listed = games.find(game => game.id === id);
  const stored = Store.get(id);
  active = listed ? { ...(stored || {}), ...listed, analysis: Store.dirty()[id] ? (stored?.analysis || listed.analysis) : (listed.analysis || stored?.analysis), quickAnalysis: listed.quickAnalysis || stored?.quickAnalysis } : stored;
  ply = 0;
  flipped = gameSide(active) === 'b';
  freeMode = false;
  partialAnalysis = null;
  analysisError = false;
  resetVariation();
  switchView('review');
  $('#view-review').scrollTop = 0;
  renderGame();
  if (active.analysis?.version !== ANALYSIS_VERSION) runAnalysis();
}
function switchView(view) { $$('.view').forEach(el => el.classList.toggle('active', el.id === `view-${view}`)); $('body').classList.toggle('board-mode', view === 'review'); }
async function fetchGames(url, timeout = 25000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      const error = new Error(response.status === 404 ? 'Usuário ou arquivo não encontrado.' : response.status === 429 ? 'Chess.com limitou as buscas.' : 'Chess.com não respondeu.');
      error.retryable = response.status === 429 || response.status >= 500;
      throw error;
    }
    return await response.json();
  } catch (error) {
    if (error.name === 'AbortError' || error instanceof TypeError) {
      const failure = new Error('A consulta ao Chess.com demorou demais ou perdeu a conexão.');
      failure.retryable = true;
      throw failure;
    }
    throw error;
  } finally { clearTimeout(timer); }
}

async function fetchHistory(url, label) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try { return await fetchGames(url, 50000); }
    catch (error) {
      if (!error.retryable || attempt === 3 || batchPause) throw error;
      batchStatus(`Chess.com demorou no ${label}. Tentando novamente (${attempt + 1} de 3)…`);
      await new Promise(resolve => setTimeout(resolve, attempt * 2000));
    }
  }
}

function setLoading(activeLoading,message='') { const indicator=$('#loading-indicator');indicator.hidden=!activeLoading;indicator.textContent=message||'Processando…'; }
document.addEventListener('peleleca:busy',event=>setLoading(event.detail.active,event.detail.message));
document.addEventListener('click',event=>{if(isBusy()&&event.target.closest('button,input,select,textarea,[role="button"]')){event.preventDefault();event.stopImmediatePropagation()}},true);
document.addEventListener('submit',event=>{if(isBusy()){event.preventDefault();event.stopImmediatePropagation()}},true);
document.addEventListener('keydown',event=>{if(isBusy()){event.preventDefault();event.stopImmediatePropagation()}},true);
async function runAnalysis() {
  const game = active;
  const owner = Store.owner();
  if (!game || analysisRunning || game.analysis?.version === ANALYSIS_VERSION) return;
  analysisRunning = true;
  analysisError = false;
  partialAnalysis = null;
  renderGame();
  try {
    await start();
    const result = await analyze(game, 15, (index, total, snapshot) => {
      if (active !== game) return;
      partialAnalysis = snapshot;
      if (!index || index === total || index === ply) renderGame();
    });
    if (Store.owner() !== owner) return;
    games = games.map(item => item.id === result.id ? result : item);
    if (active === game) active = result;
    if (Store.owner() === owner) await saveGames([result]);
    renderGameList();
  } catch (error) {
    if (active === game) {
      analysisError = true;
      notice(error.message, true);
    }
  } finally {
    analysisRunning = false;
    renderGame();
    if (active?.id !== game.id && active?.analysis?.version !== ANALYSIS_VERSION && $('#view-review').classList.contains('active')) runAnalysis();

  }
}

$('#back-to-hub').onclick = () => switchView('analyze');
$('#search-options').onclick = event => {
  const tools = $('#archive-tools');
  tools.hidden = !tools.hidden;
  event.currentTarget.setAttribute('aria-expanded', String(!tools.hidden));
};
const currentDate = new Date();
$('#month').value = `${currentDate.getFullYear()}-${String(currentDate.getMonth()+1).padStart(2,'0')}`;

async function loadArchive(latest) {
  const username = $('#username').value.trim().toLowerCase();
  if (!username) return notice('Digite seu usuário primeiro.', true);
  const base = `/api/chess/${encodeURIComponent(username)}/games`;
  await runExclusive(async () => {
    try {
      const monthInput = $('#month');
      if (latest) {
        const archives = await fetchGames(`${base}/archives`);
        const month = archives.archives?.at(-1)?.match(/(\d{4})\/(\d{2})$/);
        if (!month) return notice('Nenhum mês com partidas.', true);
        monthInput.value = `${month[1]}-${month[2]}`;
      }
      const [year, month] = monthInput.value.split('-');
      if (!year || !month) return notice('Escolha o mês das partidas.', true);
      const data = await fetchGames(`${base}/${year}/${month}`);
      games = (data.games || []).slice().reverse().flatMap((game, index) => {
        if (game.rules && game.rules !== 'chess') return [];
        try {
          const parsed = pgnGame(game.pgn, game.url || `${username}-${year}-${month}-${index}`);
          if (Number.isFinite(game.end_time)) parsed.playedAt = new Date(game.end_time * 1000).toISOString();
          return [parsed];
        }
        catch { return []; }
      });
      await saveGames(games);
      games = Store.read().games.slice().sort((a, b) => (b.playedAt || b.date || '').localeCompare(a.playedAt || a.date || ''));
      archiveUser = username;
      rememberUsername(username);
      if (Cloud.signedIn()) await Cloud.advance(username, null);
      gameFilter = 'all';
      $('#filter-select').textContent = 'Todas';
      $('#archive-tools').hidden = true;
      $('#search-options').setAttribute('aria-expanded', 'false');
      renderGameList();
      $('#games-list').scrollTop = 0;
      if (!games.length) notice('Nenhuma partida de xadrez padrão neste mês.');
    } catch (error) { notice(error.message, true); }
  }, 'Buscando partidas…');
}

async function syncRecentGames() {
  if (!Cloud.signedIn()) return notice('Entre na conta para sincronizar suas partidas.', true);
  const username = $('#username').value.trim().toLowerCase();
  if (!username) return notice('Digite seu usuário do Chess.com.', true);
  const owner = Store.owner();
  await runExclusive(async () => {
    try {
      const base = `/api/chess/${encodeURIComponent(username)}/games`;
      const since = await Cloud.cursor(username);
      const archives = (await fetchGames(`${base}/archives`)).archives || [];
      const selected = recentArchives(archives, since);
      let latest = since ? Date.parse(since) : 0;
      let imported = 0;
      for (const month of selected) {
        const data = await fetchGames(`${base}/${month}`);
        const batch = [];
        for (const item of data.games || []) {
          if (item.rules && item.rules !== 'chess') continue;
          if (!item.url || !Number.isFinite(item.end_time)) throw new Error('O Chess.com retornou uma partida sem identificação ou horário. Tente sincronizar novamente.');
          const played = item.end_time * 1000;
          if (since && played < Date.parse(since)) continue;
          try {
            const game = pgnGame(item.pgn, item.url);
            game.playedAt = new Date(played).toISOString();
            batch.push(game);
            latest = Math.max(latest, played);
          } catch { throw new Error('Não foi possível ler uma partida do Chess.com. Tente sincronizar novamente.'); }
        }
        if (Store.owner() !== owner) throw new Error('A conta mudou durante a sincronização.');
        await Cloud.save(batch);
        Store.merge(batch);
        imported += batch.length;
      }
      await Cloud.advance(username, latest ? new Date(latest).toISOString() : null);
      archiveUser = username;
      rememberUsername(username);
      games = Store.read().games.slice().sort((a, b) => (b.playedAt || b.date || '').localeCompare(a.playedAt || a.date || ''));
      gameFilter = 'all';
      $('#filter-select').textContent = 'Todas';
      renderGameList();
      notice(imported ? 'Partidas sincronizadas.' : 'Suas partidas estão atualizadas.');
    } catch (error) { notice(error.message, true); }
  }, 'Sincronizando partidas…');
}
$('#sync-games').onclick = syncRecentGames;

function libraryStatus(message) {
  const status = $('#library-status');
  status.textContent = message;
  status.hidden = !message;
}

document.addEventListener('dabliu:session', async event => {
  const { client, user } = event.detail;
  const owner = user?.id || null;
  if (owner === Store.owner() && Cloud.signedIn() === Boolean(owner)) return;
  Cloud.connect(client, user);
  hydrationOwner = owner;
  $('#sync-games').disabled = Boolean(owner);
  Store.setOwner(owner);
  active = null;
  resetVariation();
  switchView('analyze');
  pageOffset = 0; cloudHasMore = false; visibleLimit = 500; librarySyncing = false;
  games = Store.read().games.slice().sort(compareGameDates);
  archiveUser = knownUsername() || inferChessUsername(games);
  $('#username').value = archiveUser;
  libraryStatus(owner ? 'Abrindo partidas salvas no aparelho…' : '');
  renderGameList();
  if (!owner) return;
  let localAvailable = true;
  const cached = new Map();
  try {
    try {
      const records = await GameCache.list(owner);
      if (Store.owner() !== owner) return;
      const local = new Map(games.map(game => [game.id, game]));
      for (const record of records) {
        try {
          const game = pgnGame(record.pgn, record.id);
          if (record.playedAt) game.playedAt = record.playedAt;
          cached.set(record.id, record);
          if (!local.has(game.id)) local.set(game.id, game);
        } catch { /* A damaged cached PGN will be downloaded again. */ }
      }
      games = [...local.values()];
      renderGameList();
    } catch { localAvailable = false; }
    const queued = await Pending.list(owner);
    if (Store.owner() !== owner) return;
    const pending = Store.dirty();
    const unsent = Store.read().games.filter(game => pending[game.id]);
    await Cloud.save(unsent);
    if (Store.owner() !== owner) return;
    Store.clearDirty(pending);
    const remote = new Map();
    librarySyncing = true; cloudHasMore = true;
    let checked = 0;
    for (;;) {
      libraryStatus(`Sincronizando com a conta · ${checked} partidas verificadas…`);
      const page = await Cloud.loadPage(checked, localAvailable ? cached : null);
      await attachQuick(page.games);
      if (Store.owner() !== owner) return;
      if (localAvailable) {
        try {
          await GameCache.put(owner, page.games);
          for (const game of page.games) cached.set(game.id, { pgn: game.pgn });
        } catch { localAvailable = false; }
      }
      if (Store.owner() !== owner) return;
      for (const game of page.games) remote.set(game.id, game);
      checked += page.count;
      pageOffset = checked;
      cloudHasMore = page.count === 500;
      const shown = new Map(games.map(game => [game.id, game]));
      for (const game of page.games) {
        const current = shown.get(game.id);
        // Local analyses that have not reached the server must not be discarded.
        shown.set(game.id, Store.dirty()[game.id] && current ? { ...game, ...current } : game);
      }
      for (const item of queued) shown.set(item.game.id, { ...shown.get(item.game.id), ...item.game });
      games = [...shown.values()];
      renderGameList();
      if (!cloudHasMore) break;
    }
    // Flush edits made while the background sync was in progress.
    const changed = new Map();
    while (Store.owner() === owner) {
      const latestDirty = Store.dirty();
      const latestLocal = Store.read().games.filter(game => latestDirty[game.id]);
      if (!latestLocal.length) break;
      await Cloud.save(latestLocal);
      if (Store.owner() !== owner) return;
      Store.clearDirty(latestDirty);
      for (const game of latestLocal) changed.set(game.id, game);
    }
    const remaining = new Map(remote);
    for (const game of changed.values()) remaining.set(game.id, { ...remaining.get(game.id), ...game });
    for (const item of queued) remaining.set(item.game.id, { ...remaining.get(item.game.id), ...item.game });
    for (const game of unsent) remaining.set(game.id, { ...remaining.get(game.id), ...game });
    games = [...remaining.values()];
    libraryStatus(localAvailable ? `${games.length} partidas sincronizadas · análises atualizadas` : `${games.length} partidas sincronizadas · cache local indisponível`);
    const username = await Cloud.lastUsername();
    if (Store.owner() !== owner) return;
    archiveUser = username || knownUsername() || inferChessUsername(games);
    $('#username').value = archiveUser;
    if (queued.length && navigator.onLine) flushPending(owner).catch(() => {});
  } catch (error) {
    if (Store.owner() === owner) libraryStatus(`Não foi possível concluir a sincronização. ${error.message} As partidas disponíveis neste aparelho continuam acessíveis.`);
  } finally {
    if (Store.owner() === owner) {
      librarySyncing = false; hydrationOwner = null; $('#sync-games').disabled = false;
      renderGameList();
    }
  }
});

let batchRunning = false;
let batchPause = false;
const historyStatus = $('#history-status');
const historyProgress = $('#history-progress');

function batchStatus(message, done, total) {
  historyStatus.textContent = message;
  historyProgress.hidden = !total;
  if (total) historyProgress.value = Math.round(done / total * 100);
}

async function flushPending(user) {
  if (!user || Store.owner() !== user || !Cloud.signedIn()) return;
  while (Store.owner() === user) {
    const entries = (await Pending.list(user)).slice(0, 100);
    if (!entries.length) return;
    await Cloud.saveQuick(entries.map(entry => entry.game));
    if (Store.owner() !== user) return;
    await Pending.remove(entries);
  }
}

function renderQuickCandidates() {
  const host = $('#history-candidates');
  host.replaceChildren();
  const player = $('#history-username').value.trim().toLowerCase();
  for (const game of Store.read().games) {
    const candidates = (game.quickAnalysis?.candidates || []).filter(item =>
      !player || (item.color === 'w' ? game.white : game.black).toLowerCase() === player);
    if (!candidates.length) continue;
    const button = document.createElement('button');
    button.className = 'history-candidate';
    button.textContent = `${game.white} × ${game.black} · ${candidates.length} possível(is) brilhante(s)`;
    button.onclick = () => { batchPause = true; games = Store.read().games.slice(); selectGame(game.id); };
    host.append(button);
  }
}

$('#open-history').onclick = () => {
  $('#history-username').value = archiveUser || $('#username').value;
  renderQuickCandidates();
  switchView('history');
};
$('#history-back').onclick = () => { batchPause = true; switchView('analyze'); };
$('#history-pause').onclick = () => { batchPause = true; batchStatus('Pausando após a partida atual…'); };

$('#history-import').onclick = async () => {
  const user = Store.owner();
  if (!user || !Cloud.signedIn()) return notice('Entre na conta para importar o histórico.', true);
  if (batchRunning) return;
  const username = $('#history-username').value.trim().toLowerCase();
  if (!username) return notice('Digite seu usuário do Chess.com.', true);
  const from = $('#history-from').value, to = $('#history-to').value;
  if (from && to && from > to) return notice('A data inicial deve vir antes da final.', true);
  batchRunning = true; batchPause = false;
  $('#history-pause').hidden = false;
  let imported = 0, skipped = 0;
  const selection = $('#history-import-count').value;
  const limit = selection === 'all' ? Infinity : Number(selection);
  const checkpointKey = `dabliu-import:${user}:${username}:${selection}:${from}:${to}`;
  let checkpoint = null;
  try { checkpoint = JSON.parse(localStorage.getItem(checkpointKey) || 'null'); } catch {}
  try {
    const base = `/api/chess/${encodeURIComponent(username)}/games`;
    const result = await fetchHistory(`${base}/archives`, 'histórico');
    const months = (result.archives || []).map(url => url.match(/(\d{4}\/\d{2})$/)?.[1]).filter(Boolean)
      .filter(month => (!from || month >= from.slice(0, 7).replace('-', '/')) && (!to || month <= to.slice(0, 7).replace('-', '/'))).reverse();
    const resumed = resumeImport(months, checkpoint);
    imported = resumed.imported;
    if (resumed.startIndex > 0 && Number.isSafeInteger(checkpoint?.skipped) && checkpoint.skipped >= 0) skipped = checkpoint.skipped;
    const startIndex = resumed.startIndex;
    for (const [index, month] of months.entries()) {
      if (index < startIndex) continue;
      if (batchPause || imported >= limit || Store.owner() !== user) break;
      batchStatus(`Importando mês ${index + 1} de ${months.length} · ${imported} partidas`, index, months.length);
      const data = await fetchHistory(`${base}/${month}`, `mês ${month}`);
      const selected = [];
      for (const item of (data.games || []).slice().reverse()) {
        if (selected.length + imported >= limit) break;
        if ((item.rules && item.rules !== 'chess') || !item.url || !Number.isFinite(item.end_time)) continue;
        const date = new Date(item.end_time * 1000).toISOString();
        if ((from && date.slice(0, 10) < from) || (to && date.slice(0, 10) > to)) continue;
        try {
          const game = pgnGame(item.pgn, item.url);
          game.playedAt = date;
          selected.push(game);
        } catch (error) {
          if (error.code !== 'PGN_EMPTY') throw error;
          skipped++;
        }
      }
      await Cloud.save(selected);
      if (Store.owner() !== user) throw new Error('A conta mudou durante a importação.');
      Store.merge(selected); imported += selected.length;
      try { localStorage.setItem(checkpointKey, JSON.stringify({ lastMonth: month, imported, skipped })); } catch {}
      games = Store.read().games.slice();
      archiveUser = username;
      renderGameList();
    }
    if (Store.owner() !== user) throw new Error('A conta mudou durante a importação.');
    await Cloud.advance(username, null);
    archiveUser = username; rememberUsername(username); $('#username').value = username;
    games = Store.read().games.slice().sort((a,b) => (b.playedAt || b.date || '').localeCompare(a.playedAt || a.date || ''));
    renderGameList();
    if (!batchPause) { try { localStorage.removeItem(checkpointKey); } catch {} }
    batchStatus(`${batchPause ? 'Importação pausada' : 'Importação concluída'} · ${imported} partidas${skipped ? ` · ${skipped} sem lances ignoradas` : ''}.`);
  } catch (error) { batchStatus(`${error.message} ${imported} partidas já foram salvas${skipped ? ` e ${skipped} sem lances ignoradas` : ''}. Toque em Importar para continuar.`); }
  finally { batchRunning = false; $('#history-pause').hidden = true; }
};

$('#history-analyze').onclick = async () => {
  const user = Store.owner();
  if (!user || !Cloud.signedIn()) return notice('Entre na conta para salvar as análises.', true);
  if (batchRunning || analysisRunning) return notice('Aguarde a análise atual terminar.', true);
  batchRunning = true; batchPause = false;
  $('#history-pause').hidden = false;
  const limit = $('#history-analysis-count').value === 'all' ? Infinity : Number($('#history-analysis-count').value);
  const from = $('#history-from').value, to = $('#history-to').value;
  if (from && to && from > to) { batchRunning = false; $('#history-pause').hidden = true; return notice('A data inicial deve vir antes da final.', true); }
  let available = [...new Map([...Store.read().games, ...games].map(game => [game.id, game])).values()];
  if (Cloud.signedIn() && (cloudHasMore || librarySyncing)) {
    try {
      batchStatus('Carregando partidas para análise…');
      const all = await Cloud.load();
      const quick = await Cloud.loadQuick();
      const byId = new Map(all.map(game => [game.id, game]));
      for (const item of quick) { const game = byId.get(item.source_game_id); if (game) game.quickAnalysis = item.data; }
      if (Store.owner() !== user) throw new Error('A conta mudou durante a análise.');
      Store.merge(all);
      available = Store.read().games;
    } catch (error) { batchStatus(error.message); batchRunning = false; $('#history-pause').hidden = true; return; }
  }
  const selected = available.filter(game => {
    const date = (game.playedAt || game.date || '').slice(0, 10).replaceAll('.', '-');
    return !game.quickAnalysis && game.analysis?.version !== ANALYSIS_VERSION && (!from || date >= from) && (!to || date <= to);
  }).sort((a,b) => (b.playedAt || b.date || '').localeCompare(a.playedAt || a.date || '')).slice(0, limit);
  let done = 0, unsent = 0;
  const started = Date.now();
  try {
    for (const game of selected) {
      if (batchPause || Store.owner() !== user) break;
      batchStatus(`Analisando ${done + 1} de ${selected.length} · ${Math.round(done / selected.length * 100)}%`, done, selected.length);
      const result = await analyze(game, 8, () => {}, { quick: true });
      if (Store.owner() !== user) throw new Error('A conta mudou durante a análise.');
      const player = $('#history-username').value.trim().toLowerCase();
      const side = player && game.white.toLowerCase() === player ? 'w' : player && game.black.toLowerCase() === player ? 'b' : null;
      const quickAnalysis = {
        version: 1, depth: 8, analyzedAt: new Date().toISOString(),
        whiteAccuracy: result.analysis.whiteAccuracy, blackAccuracy: result.analysis.blackAccuracy,
        candidates: result.analysis.tags.flatMap((tag, i) => tag.category === 'Brilhante' && (!side || game.moves[i].color === side) ? [{ ply: i + 1, san: game.moves[i].san, color: game.moves[i].color }] : []),
        username: player || null,
      };
      const completed = { ...game, quickAnalysis };
      await Pending.put(user, completed);
      Store.merge([completed]); done++; unsent++;
      const remaining = Math.round((Date.now() - started) / done * (selected.length - done) / 60000);
      batchStatus(`Analisadas ${done} de ${selected.length} · ${Math.round(done / selected.length * 100)}% · aproximadamente ${remaining} min restantes`, done, selected.length);
      if (unsent >= 100 && navigator.onLine) {
        try { await flushPending(user); unsent = 0; } catch { /* Saved locally; retry after the batch. */ }
      }
    }
    try { await flushPending(user); }
    catch { batchStatus(`${done} partidas analisadas. Resultados guardados no aparelho, aguardando conexão.`); return; }
    games = Store.read().games.slice(); renderGameList(); renderQuickCandidates();
    const candidates = selected.slice(0, done).reduce((count, game) => count + (Store.get(game.id)?.quickAnalysis?.candidates?.length || 0), 0);
    batchStatus(`${batchPause ? 'Análise pausada' : 'Análise concluída'} · ${done} partidas · ${candidates} possíveis brilhantes. Confirme-os na análise detalhada.`);
  } catch (error) { batchStatus(error.message); }
  finally { batchRunning = false; $('#history-pause').hidden = true; }
};

window.addEventListener('online', () => {
  const user = Store.owner();
  if (user) flushPending(user).catch(() => {});
});

$('#chess-form').onsubmit = event => { event.preventDefault(); loadArchive($('#archive-tools').hidden); };
$('#archives').onclick = () => loadArchive(true);
$('#library-export').onclick = () => Store.exportData();
$('#import-trigger').onclick = () => $('#import-file').click();
$('#import-file').onchange = async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  await runExclusive(async () => {
    try {
      await Store.importData(file);
      await saveGames(Store.read().games);
      games = Store.read().games.slice();
      renderGameList();
      notice('Backup importado');
    } catch (error) { notice(error.message, true); }
    finally { event.target.value = ''; }
  }, 'Importando backup…');
};
$('#pgn-form').onsubmit=event=>{event.preventDefault();try{const game=pgnGame($('#pgn-input').value,`local-${crypto.randomUUID()}`);games.unshift(game);saveGames([game]);renderGameList();selectGame(game.id)}catch(error){notice(error.message,true)}};
$('#analyze-button').onclick=runAnalysis;
function setPly(next){if(variationCursor&&next<ply){variationCursor--;liveResult=null;renderGame();if(variationCursor)evaluateVariation();return}if(variation.length&&next>ply&&variationCursor<variation.length){variationCursor++;liveResult=null;renderGame();evaluateVariation();return}resetVariation();ply=Math.max(0,Math.min(active?.moves.length||0,next));reviewSound(active?.moves?.[ply-1]);renderGame()}
$('#first-move').onclick=()=>{$('#review-menu').close();resetVariation();setPly(0)};$('#prev-move').onclick=()=>setPly(ply-1);$('#next-move').onclick=()=>setPly(ply+1);$('#last-move').onclick=()=>{$('#review-menu').close();resetVariation();setPly(active?.moves.length||0)};$('#flip-board').onclick=()=>{flipped=!flipped;$('#review-menu').close();renderGame()};$('#moves').onclick=event=>{const button=event.target.closest('[data-ply]');if(button){resetVariation();setPly(+button.dataset.ply)}};
document.addEventListener('keydown',event=>{if(isBusy()||$('#review-menu').open||!$('#view-review').classList.contains('active')||['INPUT','TEXTAREA','SELECT'].includes(document.activeElement.tagName))return;if(event.key==='ArrowLeft')setPly(ply-1);if(event.key==='ArrowRight')setPly(ply+1);if(event.key==='Home'){resetVariation();setPly(0)}if(event.key==='End'){resetVariation();setPly(active?.moves.length||0)}});

$('#mode-toggle').onclick=()=>{freeMode=!freeMode;resetVariation();renderGame();};
$('#review-options').onclick=()=>$('#review-menu').showModal();
const themeInputs = $$('input[name="board-theme"]');
try {
  const storedTheme = localStorage.getItem('dabliu-board-theme');
  const savedTheme = themeInputs.find(input => input.value === storedTheme);
  if (savedTheme) {
    savedTheme.checked = true;
    document.body.dataset.theme = savedTheme.value;
  }
} catch { /* The current theme still works with storage disabled. */ }
for (const input of themeInputs) {
  input.onchange = () => {
    document.body.dataset.theme = input.value;
    try { localStorage.setItem('dabliu-board-theme', input.value); } catch { /* Session only. */ }
  };
}

$('#brilliant-moves').onchange=event=>{if(event.target.value){$('#review-menu').close();resetVariation();setPly(+event.target.value);}};
$('#worst-move').onclick = event => {
  $('#review-menu').close();
  freeMode = false;
  resetVariation();
  setPly(Number(event.currentTarget.dataset.jumpPly));
};
$('#best-toggle').onclick=()=>{showBest=!showBest;$('#review-menu').close();renderGame();};
function playSquare(square){if(!freeMode||!active||!square)return;const chess=currentChess(),piece=chess.get(square);if(selectedSquare){let move;const beforeCp=variationCursor?liveResult?.cp:(active.analysis?.version === ANALYSIS_VERSION ? active.analysis : partialAnalysis)?.evals?.[ply];const beforeBest=variationCursor?liveResult?.best:(active.analysis?.version === ANALYSIS_VERSION ? active.analysis : partialAnalysis)?.bestMoves?.[ply];const options=chess.moves({square:selectedSquare,verbose:true}).filter(m=>m.to===square);let promotion='q';if(options.some(m=>m.promotion)){const chosen=prompt('Promoção: D (dama), T (torre), B (bispo) ou C (cavalo)', 'D');if(chosen===null)return;promotion=({d:'q',t:'r',b:'b',c:'n'})[chosen.toLowerCase()]||'q';}try{move=chess.move({from:selectedSquare,to:square,promotion});}catch{}if(move){variation=variation.slice(0,variationCursor);variation.push({from:move.from,to:move.to,promotion:move.promotion,san:move.san,uci:move.from+move.to+(move.promotion||''),color:move.color,piece:move.piece,before:move.before,beforeCp,beforeBest});variationCursor++;selectedSquare=null;liveResult=null;renderGame();evaluateVariation();return;}}selectedSquare=piece?.color===chess.turn()?square:null;renderGame();}
let dragFrom=null, ignoreClick=false;
$('#board').addEventListener('pointerdown',event=>{dragFrom=event.target.closest('[data-square]')?.dataset.square||null;});
$('#board').addEventListener('pointerup',event=>{const to=document.elementFromPoint(event.clientX,event.clientY)?.closest('#board [data-square]')?.dataset.square;if(dragFrom&&to&&dragFrom!==to&&freeMode){playSquare(dragFrom);playSquare(to);ignoreClick=true;setTimeout(()=>{ignoreClick=false},0);}dragFrom=null;});
$('#board').addEventListener('click',event=>{if(ignoreClick)return;playSquare(event.target.closest('[data-square]')?.dataset.square);});
$('#filter-select').onclick=event=>{gameFilter=gameFilter==='all'?'saved':gameFilter==='saved'?'brilliant':'all';event.currentTarget.textContent=gameFilter==='all'?'Todas⌄':gameFilter==='saved'?'Salvas⌄':'Brilhantes⌄';renderGameList()};
archiveUser = knownUsername() || inferChessUsername(games);
if (archiveUser) $('#username').value = archiveUser;
renderBoard($('#board'),new Chess());renderGameList();
