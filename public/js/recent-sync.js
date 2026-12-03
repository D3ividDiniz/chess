import { compareGameDates } from './game-dates.js';

// First load or an older cache: fetch one window. Afterwards, stop at overlap.
export async function syncRecent({ cachedGames, cacheReady, loadPage, onPage = () => {} }) {
  const cached = new Map(cachedGames.map(game => [game.id, game]));
  const remote = [];
  let offset = 0;
  const pageSize = cacheReady ? 10 : 500;
  let lastCount;
  do {
    const page = await loadPage(offset, pageSize);
    remote.push(...page.games);
    offset += page.count;
    lastCount = page.count;
    await onPage(page, offset);
    if (!cacheReady || page.games.some(game => cached.has(game.id))) break;
  } while (lastCount === pageSize && offset < 500);
  const merged = new Map((cacheReady ? cachedGames : []).map(game => [game.id, game]));
  for (const game of remote) merged.set(game.id, game);
  const games = [...merged.values()].sort(compareGameDates).slice(0, 500);
  return { games, checked: offset, hasMore: games.length === 500 };
}
