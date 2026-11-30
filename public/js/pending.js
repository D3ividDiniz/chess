const DB = 'dabliu-chess-queue';
function database() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('pending', { keyPath: 'key' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('Não foi possível abrir o armazenamento local.'));
  });
}
async function transaction(mode, operation) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('pending', mode);
    const request = operation(tx.objectStore('pending'));
    tx.oncomplete = () => { db.close(); resolve(request?.result); };
    tx.onerror = () => { db.close(); reject(new Error('Não foi possível guardar o progresso no aparelho.')); };
    tx.onabort = tx.onerror;
  });
}
export function put(user, game) {
  return transaction('readwrite', store => store.put({ key: `${user}:${game.id}`, user, game, revision: crypto.randomUUID() }));
}
export async function list(user) {
  const values = await transaction('readonly', store => store.getAll());
  return values.filter(entry => entry.user === user);
}
export async function remove(entries) {
  await transaction('readwrite', store => {
    for (const entry of entries) {
      const request = store.get(entry.key);
      request.onsuccess = () => { if (request.result?.revision === entry.revision) store.delete(entry.key); };
    }
  });
}
