import { pgnGame } from './analyzer.js';

let client = null;
let currentUser = null;
let generation = 0;
let mutations = Promise.resolve();

function enqueueMutation(task) {
  const result = mutations.then(task, task);
  mutations = result.catch(() => {});
  return result;
}

export function connect(supabase, user) {
  client = supabase;
  currentUser = user?.id || null;
  generation++;
}

export function signedIn() { return Boolean(client && currentUser); }

function checkSession(user, ticket) {
  if (user !== currentUser || ticket !== generation) throw new Error('A conta mudou durante a sincronização.');
}

function source(game) {
  if (game.id.startsWith('https://www.chess.com/')) return 'chesscom';
  return game.id.startsWith('local-') ? 'pgn' : 'dabliu';
}

function row(game) {
  return {
    source: source(game), source_game_id: game.id, pgn: game.pgn,
    played_at: game.playedAt || null,
    analysis: game.analysis || null,
    analysis_version: game.analysis?.version || null,
  };
}

export async function save(games) {
  if (!signedIn() || !games.length) return;
  const user = currentUser, ticket = generation;
  return enqueueMutation(async () => {
    for (let offset = 0; offset < games.length; offset += 100) {
      checkSession(user, ticket);
      const { error } = await client.rpc('save_chess_games_for_user', { games: games.slice(offset, offset + 100).map(row), expected_user: user });
      if (error) throw new Error('Não foi possível salvar as partidas na conta. Tente sincronizar novamente.');
    }
    checkSession(user, ticket);
  });
}

export async function loadPage(offset = 0, cached = null, limit = 500) {
  if (!signedIn()) return { games: [], count: 0 };
  const user = currentUser, ticket = generation;
  const { data, error } = await client.from('chess_games')
    .select(cached ? 'source_game_id,played_at,analysis' : 'source_game_id,pgn,played_at,analysis')
    .eq('user_id', user).order('played_at', { ascending: false, nullsFirst: false })
    .order('source').order('source_game_id').range(offset, offset + limit - 1);
  if (error) throw new Error('Não foi possível carregar as partidas da conta.');
  checkSession(user, ticket);
  const missing = cached ? data.filter(record => !cached.has(record.source_game_id)) : [];
  const pgds = new Map();
  for (let start = 0; start < missing.length; start += 50) {
    const ids = missing.slice(start, start + 50).map(record => record.source_game_id);
    const response = await client.from('chess_games').select('source_game_id,pgn')
      .eq('user_id', user).in('source_game_id', ids);
    if (response.error) throw new Error('Não foi possível carregar os PGNs das partidas.');
    checkSession(user, ticket);
    for (const item of response.data) pgds.set(item.source_game_id, item.pgn);
  }
  const games = [];
  for (const record of data) {
    try {
      const pgn = record.pgn || cached?.get(record.source_game_id)?.pgn || pgds.get(record.source_game_id);
      const game = pgnGame(pgn, record.source_game_id);
      if (record.played_at) game.playedAt = record.played_at;
      if (record.analysis) game.analysis = record.analysis;
      games.push(game);
    } catch { /* Continue loading other games if a PGN is invalid. */ }
  }
  return { games, count: data.length };
}

export async function load() {
  const games = [];
  for (let offset = 0; ; offset += 500) {
    const page = await loadPage(offset);
    games.push(...page.games);
    if (page.count < 500) return games;
  }
}

export async function loadAnalysisFor(game) {
  if (!signedIn()) return null;
  const user = currentUser, ticket = generation;
  const result = await client.from('chess_games').select('analysis')
    .eq('user_id', user).eq('source', source(game)).eq('source_game_id', game.id).maybeSingle();
  if (result.error) throw new Error('Não foi possível carregar a análise salva.');
  checkSession(user, ticket);
  return result.data?.analysis || null;
}

export async function loadQuickFor(games) {
  if (!signedIn() || !games.length) return [];
  const user = currentUser, ticket = generation;
  const batches = [];
  for (let offset = 0; offset < games.length; offset += 50) batches.push(games.slice(offset, offset + 50).map(game => game.id));
  const results = await Promise.all(batches.map(ids => client.from('chess_quick_analyses').select('source_game_id,data')
    .eq('user_id', user).in('source_game_id', ids)));
  checkSession(user, ticket);
  if (results.some(result => result.error)) throw new Error('Não foi possível carregar as análises rápidas.');
  const result = results.flatMap(page => page.data);

  return result;
}

export async function cursor(username) {
  const user = currentUser, ticket = generation;
  const { data, error } = await client.from('chess_sync_state').select('last_game_at')
    .eq('user_id', user).eq('username', username).maybeSingle();
  if (error) throw new Error('Não foi possível consultar a última sincronização.');
  checkSession(user, ticket);
  return data?.last_game_at || null;
}

export async function advance(username, timestamp) {
  const user = currentUser, ticket = generation;
  const { error } = await client.rpc('advance_chess_sync_for_user', { account: username, latest: timestamp, expected_user: user });
  if (error) throw new Error('Os jogos foram salvos, mas não foi possível registrar a sincronização.');
  checkSession(user, ticket);
}

export async function remove(game) {
  if (!signedIn()) return;
  const user = currentUser, ticket = generation;
  return enqueueMutation(async () => {
    checkSession(user, ticket);
    const { error } = await client.from('chess_games').delete().eq('user_id', user)
      .eq('source', source(game)).eq('source_game_id', game.id);
    if (error) throw new Error('Não foi possível remover a partida da conta.');
    checkSession(user, ticket);
  });
}

export async function lastUsername() {
  const user = currentUser, ticket = generation;
  const { data, error } = await client.from('chess_sync_state').select('username')
    .eq('user_id', user).order('updated_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error('Não foi possível carregar o usuário do Chess.com.');
  checkSession(user, ticket);
  return data?.username || '';
}

export async function saveQuick(games) {
  if (!signedIn() || !games.length) return;
  const user = currentUser, ticket = generation;
  return enqueueMutation(async () => {
    for (let offset = 0; offset < games.length; offset += 100) {
      checkSession(user, ticket);
      const batch = games.slice(offset, offset + 100);
      const { error } = await client.rpc('save_chess_quick_analyses', {
        items: batch.map(game => ({ source: source(game), source_game_id: game.id, data: game.quickAnalysis, game: row(game) })),
        expected_user: user,
      });
      if (error) throw new Error('Não foi possível enviar as análises rápidas.');
    }
    checkSession(user, ticket);
  });
}

export async function loadQuick() {
  if (!signedIn()) return [];
  const user = currentUser, ticket = generation;
  const all = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await client.from('chess_quick_analyses').select('source_game_id,data')
      .eq('user_id', user).order('source').order('source_game_id').range(offset, offset + 499);
    if (error) throw new Error('Não foi possível carregar as análises rápidas.');
    checkSession(user, ticket);
    all.push(...data);
    if (data.length < 500) return all;
  }
}
