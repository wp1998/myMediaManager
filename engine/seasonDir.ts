/**
 * 识别季目录名并返回季号（0 表示特别篇），无法识别时返回 null。
 * 覆盖常见规范与发布组/中文命名，例如：
 * - Season 3 / season03 / Season.3 / Season 3 (2026) / Season 3 - 副标题
 * - S03 / s 3 / Tin.Star.S03 / No.Mans.Land.S02 / Show.S03.1080p
 * - 第3季 / 第三季 / 第十一季
 * - Specials / Special
 * 若同一目录名中出现多个不同季号（如 S01-S03）则视为无法判断，返回 null。
 */
const CN_DIGITS: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

function parseChineseNumber(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d{1,2}$/.test(s)) return Number(s);
  if (s === '十') return 10;
  if (s.length === 1) return CN_DIGITS[s] ?? null;
  const idx = s.indexOf('十');
  if (idx < 0) return null;
  const left = idx === 0 ? 1 : CN_DIGITS[s.slice(0, idx)];
  const rightRaw = s.slice(idx + 1);
  const right = rightRaw === '' ? 0 : rightRaw.length === 1 ? CN_DIGITS[rightRaw] : undefined;
  if (left == null || right == null) return null;
  return left * 10 + right;
}

export function parseSeasonDirName(name: string): number | null {
  const input = String(name || '').trim();
  if (!input) return null;
  const found = new Set<number>();

  // Season 3 / S03 / Show.Name.S03 / Season.3 / Season 3 (2026)
  const enRe = /(?:^|[^a-z0-9])(?:season|s)[\s._-]*(\d{1,2})(?![a-z0-9])/gi;
  let m: RegExpExecArray | null;
  while ((m = enRe.exec(input)) !== null) {
    const n = Number(m[1]);
    if (Number.isInteger(n) && n >= 0 && n <= 99) found.add(n);
  }

  // 第3季 / 第三季 / 第十一季
  const cnRe = /第\s*([0-9]{1,2}|[零一二两三四五六七八九十]{1,3})\s*季/g;
  while ((m = cnRe.exec(input)) !== null) {
    const n = parseChineseNumber(m[1]);
    if (n != null && n >= 0 && n <= 99) found.add(n);
  }

  // Specials / Special => 第 0 季
  if (/(?:^|[^a-z0-9])specials?(?![a-z0-9])/i.test(input)) found.add(0);

  if (found.size !== 1) return null;
  return Array.from(found)[0];
}
