export function resumeImport(months, checkpoint) {
  const index = checkpoint?.lastMonth ? months.indexOf(checkpoint.lastMonth) : -1;
  return {
    startIndex: index + 1,
    imported: index >= 0 && Number.isSafeInteger(checkpoint.imported) && checkpoint.imported >= 0 ? checkpoint.imported : 0,
  };
}
