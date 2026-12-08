export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return '-';
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  const day = Math.floor(hour / 24);
  if (day < 30) return `${day} 天前`;
  return formatDate(iso).slice(0, 10);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export function slugify(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^\w\u4e00-\u9fa5-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function versionLabel(n: number): string {
  return `V${Math.floor(n / 10)}.${n % 10}`;
}

export function nextVersionLabel(prev: string | null | undefined): string {
  if (!prev) return 'V1.0';
  const m = prev.match(/^V(\d+)\.(\d+)$/);
  if (!m) return 'V1.0';
  return `V${m[1]}.${Number(m[2]) + 1}`;
}

export function suggestReleaseVersion(versions: string[]): string {
  const used = new Set(versions.map(value => value.trim().toLowerCase()));
  const style = versions.map(value => value.trim().match(/^([vV]?)([0-9]+)\.([0-9]+)(?:\.([0-9]+))?(?:[-+].*)?$/)).find(Boolean);
  if (style) {
    const [, prefix, major, minor, patch] = style;
    let next = BigInt(patch ?? minor) + 1n;
    for (;;) {
      const candidate = patch === undefined ? `${prefix}${major}.${next}` : `${prefix}${major}.${minor}.${next}`;
      if (!used.has(candidate.toLowerCase())) return candidate;
      next++;
    }
  }
  let minor = 0;
  while (used.has(`v1.${minor}`)) minor++;
  return `V1.${minor}`;
}
