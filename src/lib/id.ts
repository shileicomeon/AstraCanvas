export function shortId(prefix = ''): string {
  const rnd = Math.random().toString(36).slice(2, 8);
  return prefix ? `${prefix}_${rnd}` : rnd;
}
