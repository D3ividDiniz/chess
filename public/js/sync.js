export function recentArchives(archives, since) {
  const cutoff = since ? since.slice(0, 7).replace('-', '/') : null;
  const months = archives.map(url => url.match(/(\d{4}\/\d{2})$/)?.[1]).filter(Boolean);
  return cutoff ? months.filter(month => month >= cutoff) : months.slice(-1);
}
