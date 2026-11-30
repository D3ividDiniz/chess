const LEGACY_KEY = 'peleleca_data_v1';
const OWNER_KEY = 'peleleca_legacy_owner_v1';
let currentOwner = null;
let memory = null;
let dirtyMemory = null;
let durable = true;
const storageKey = () => currentOwner ? `${LEGACY_KEY}:${currentOwner}` : `${LEGACY_KEY}:guest`;

export function owner() { return currentOwner; }

export function setOwner(userId) {
  currentOwner = userId || null;
  memory = null;
  dirtyMemory = null;
  durable = true;
  if (!userId) return;
  try {
    const legacyOwner = localStorage.getItem(OWNER_KEY);
    const legacy = localStorage.getItem(`${LEGACY_KEY}:guest`) || localStorage.getItem(LEGACY_KEY);
    if (!legacyOwner && legacy && !localStorage.getItem(storageKey())) {
      localStorage.setItem(storageKey(), legacy);
      localStorage.setItem(OWNER_KEY, userId);
      const imported = JSON.parse(legacy);
      markDirty(Array.isArray(imported.games) ? imported.games : []);
    }
  } catch { /* The existing library remains available in the original storage. */ }
}

function persist(db) {
  memory = db;
  try {
    localStorage.setItem(storageKey(), JSON.stringify(db));
    durable = true;
  } catch (error) {
    durable = false;
    throw error;
  }
}

export function isDurable() { return durable; }

const empty = () => ({ version: 1, games: [] });

export function read() {
  try {
    const saved = memory || JSON.parse(localStorage.getItem(storageKey()) || (currentOwner || localStorage.getItem(OWNER_KEY) ? '{}' : localStorage.getItem(LEGACY_KEY) || '{}'));
    return { ...empty(), ...saved, games: Array.isArray(saved.games) ? saved.games : [] };
  } catch {
    return empty();
  }
}

export function get(id) {
  return read().games.find(game => game.id === id);
}

export function save(game) {
  if (!game?.id || !Array.isArray(game.moves)) throw new Error('A partida não está completa para salvar.');
  const db = read();
  const index = db.games.findIndex(item => item.id === game.id);
  const saved = { ...game, updatedAt: new Date().toISOString() };
  if (index < 0) db.games.unshift(saved);
  else db.games[index] = saved;
  try {
    persist(db);
    return true;
  } catch {
    throw new Error('O armazenamento do navegador está cheio. Exporte a biblioteca e remova partidas antigas.');
  }
}

export function remove(id) {
  const db = read();
  db.games = db.games.filter(game => game.id !== id);
  persist(db);
}

export function clear() {
  memory = empty();
  localStorage.setItem(storageKey(), JSON.stringify(memory));
}

export function exportData() {
  const blob = new Blob([JSON.stringify(read(), null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `peleleca-backup-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export async function importData(file) {
  if (!file) throw new Error('Selecione um arquivo de backup.');
  let incoming;
  try {
    incoming = JSON.parse(await file.text());
  } catch {
    throw new Error('Não consegui ler este arquivo JSON.');
  }
  const games = Array.isArray(incoming) ? incoming : incoming?.games;
  if (!Array.isArray(games)) throw new Error('Este arquivo não parece ser um backup Peleleca.');

  const db = read();
  const byId = new Map(db.games.map((game, index) => [game.id, index]));
  let imported = 0;
  for (const game of games) {
    if (!game?.id || typeof game.pgn !== 'string' || !Array.isArray(game.moves)) continue;
    const index = byId.get(game.id);
    if (index === undefined) {
      byId.set(game.id, db.games.length);
      db.games.push(game);
    } else {
      db.games[index] = game;
    }
    imported += 1;
  }

  try {
    persist({ ...empty(), games: db.games });
  } catch {
    throw new Error('O backup excede o espaço disponível neste navegador. Remova partidas antigas e tente novamente.');
  }
  return imported;
}

export function usage() {
  return new Blob([JSON.stringify(read())]).size;
}

export function merge(games) {
  const db = read();
  const byId = new Map(db.games.map(game => [game.id, game]));
  for (const incoming of games) {
    const existing = byId.get(incoming.id);
    if (!existing) { byId.set(incoming.id, incoming); continue; }
    const localAnalysis = existing.analysis;
    const remoteAnalysis = incoming.analysis;
    const localIsNewer = localAnalysis && (!remoteAnalysis ||
      (localAnalysis.version || 0) > (remoteAnalysis.version || 0) ||
      ((localAnalysis.version || 0) === (remoteAnalysis.version || 0) &&
        (localAnalysis.analyzedAt || '') > (remoteAnalysis.analyzedAt || '')));
    byId.set(incoming.id, { ...existing, ...incoming, analysis: localIsNewer ? localAnalysis : remoteAnalysis });
  }
  const next = { ...db, games: [...byId.values()] };
  try { persist(next); } catch { memory = next; }
}

function dirtyKey() { return `${storageKey()}:pending`; }

export function dirty() {
  if (dirtyMemory) return { ...dirtyMemory };
  try { return JSON.parse(localStorage.getItem(dirtyKey()) || '{}'); }
  catch { return {}; }
}

export function markDirty(games) {
  if (!currentOwner) return {};
  const pending = dirty();
  const marked = {};
  for (const game of games) marked[game.id] = pending[game.id] = crypto.randomUUID();
  dirtyMemory = pending;
  try { localStorage.setItem(dirtyKey(), JSON.stringify(pending)); } catch { durable = false; }
  return marked;
}

export function clearDirty(marked) {
  const pending = dirty();
  for (const [id, revision] of Object.entries(marked)) {
    if (pending[id] === revision) delete pending[id];
  }
  dirtyMemory = pending;
  try { localStorage.setItem(dirtyKey(), JSON.stringify(pending)); } catch { durable = false; }
}

export function reconcile(remote) {
  const pending = dirty();
  const localPending = read().games.filter(game => pending[game.id]);
  memory = { ...empty(), games: remote };
  merge(localPending);
}
