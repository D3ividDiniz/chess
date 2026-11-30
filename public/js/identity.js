export function inferChessUsername(games) {
  const counts = new Map();
  let total = 0;
  for (const game of games) {
    if (!String(game.id).startsWith('https://www.chess.com/')) continue;
    const players = new Set([game.white, game.black].filter(Boolean).map(name => name.toLowerCase()));
    if (players.size !== 2) continue;
    total++;
    for (const player of players) counts.set(player, (counts.get(player) || 0) + 1);
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const [winner, count] = ranked[0] || [];
  return count >= 2 && count / total >= 0.7 && count > (ranked[1]?.[1] || 0) * 2 ? winner : '';
}
