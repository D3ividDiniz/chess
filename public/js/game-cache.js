// A disposable, account-scoped copy of PGNs. Supabase remains the source of truth.
const DATABASE = 'dabliu-chess-games';
function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('games', { keyPath: 'key' });
      store.createIndex('owner', 'owner');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function transact(mode, operation) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('games', mode);
    const request = operation(tx.objectStore('games'));
    tx.oncomplete = () => { db.close(); resolve(request?.result); };
    tx.onerror = tx.onabort = () => { db.close(); reject(tx.error || new Error('Armazenamento local indisponível.')); };
  });
}
export async function list(owner) {
  return transact('readonly', store => store.index('owner').getAll(owner));
}
export async function replace(owner, games) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('games', 'readwrite');
    const store = tx.objectStore('games');
    const cursor = store.index('owner').openCursor(IDBKeyRange.only(owner));
    cursor.onsuccess = () => {
      const entry = cursor.result;
      if (entry) { entry.delete(); entry.continue(); return; }
      for (const game of games.slice(0, 500)) store.put(record(owner, game));
    };
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = tx.onabort = () => { db.close(); reject(tx.error || new Error('Armazenamento local indisponível.')); };
  });
}
function record(owner, game) {
  return { key: `${owner}:${game.id}`, owner, id: game.id, pgn: game.pgn,
    playedAt: game.playedAt || null, analysis: game.analysis || null,
    quickAnalysis: game.quickAnalysis || null, cacheVersion: 2 };
}
export async function put(owner, games) {
  if (!games.length) return;
  return transact('readwrite', store => {
    for (const game of games) store.put(record(owner, game));
  });
}

// Update only an existing recent entry; an analysis of an older game must not grow the cache.
export async function update(owner, game) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('games', 'readwrite');
    const store = tx.objectStore('games');
    const request = store.get(`${owner}:${game.id}`);
    request.onsuccess = () => {
      if (request.result) store.put(record(owner, { ...request.result, ...game }));
    };
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = tx.onabort = () => { db.close(); reject(tx.error || new Error('Armazenamento local indisponível.')); };
  });
}
