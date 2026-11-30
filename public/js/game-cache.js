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
export async function put(owner, games) {
  if (!games.length) return;
  return transact('readwrite', store => {
    for (const game of games) store.put({ key: `${owner}:${game.id}`, owner, id: game.id, pgn: game.pgn, playedAt: game.playedAt || null });
  });
}
