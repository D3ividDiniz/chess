export function gameDateKey(game) {
  return (game.playedAt || game.date || '').replaceAll('.', '-');
}
export function compareGameDates(a, b) {
  return gameDateKey(b).localeCompare(gameDateKey(a)) || String(a.id).localeCompare(String(b.id));
}
export function displayGameDate(game, currentYear = new Date().getFullYear()) {
  const date = gameDateKey(game).slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return '';
  const [, year, month, day] = match;
  return `${day}/${month}${Number(year) === currentYear ? '' : '/' + year.slice(-2)}`;
}
