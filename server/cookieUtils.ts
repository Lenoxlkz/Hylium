export type CookiePayloadFormat = 'netscape' | 'json' | 'header' | 'none';

export interface ParsedCookiesResult {
  header: string | null;
  rawNetscape: string | null;
  format: CookiePayloadFormat;
  count: number;
}

interface CookieRecord {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  expiresSec: number;
}

const HEADER_INVALID_RE = /[\r\n\t;]/;
const COOKIE_NAME_INVALID_RE = /[\r\n\t;=\s]/;

function normalizeEscapedNewlines(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (!trimmed.includes('\n') && trimmed.includes('\\n')) {
    return trimmed.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\\t/g, '\t').trim();
  }
  return trimmed;
}

function matchesDomain(cookieDomain: string, domainFilter: string[]): boolean {
  if (!cookieDomain || domainFilter.length === 0) return true;
  const clean = cookieDomain.toLowerCase().replace(/^\./, '');
  return domainFilter.some((f) => {
    const target = f.toLowerCase().replace(/^\./, '');
    return clean === target || clean.endsWith(`.${target}`) || clean.includes(target);
  });
}

function normalizeExpiryToSeconds(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  // Convert millisecond timestamps (rare browser exports) to epoch seconds
  return num > 10_000_000_000 ? Math.floor(num / 1000) : Math.floor(num);
}

function recordsToHeader(records: CookieRecord[]): string | null {
  const pairs: string[] = [];
  const seen = new Set<string>();
  for (const r of records) {
    if (seen.has(r.name)) continue;
    seen.add(r.name);
    pairs.push(`${r.name}=${r.value}`);
  }
  return pairs.length > 0 ? pairs.join('; ') : null;
}

function recordsToNetscape(records: CookieRecord[], defaultDomain: string): string | null {
  if (records.length === 0) return null;
  const fallbackExpires = Math.floor(Date.now() / 1000) + 86_400;
  const lines = ['# Netscape HTTP Cookie File'];
  for (const r of records) {
    const domain = r.domain || defaultDomain;
    const includeSub = domain.startsWith('.') ? 'TRUE' : 'FALSE';
    const path = r.path && !/[\r\n\t]/.test(r.path) ? r.path : '/';
    const secure = r.secure ? 'TRUE' : 'FALSE';
    const expires = r.expiresSec > 0 ? r.expiresSec : fallbackExpires;
    const prefix = r.httpOnly ? '#HttpOnly_' : '';
    lines.push(`${prefix}${domain}\t${includeSub}\t${path}\t${secure}\t${expires}\t${r.name}\t${r.value}`);
  }
  return lines.length > 1 ? lines.join('\n') + '\n' : null;
}

function unwrapQuotedPayload(raw: string): string {
  let out = raw.trim();
  for (let i = 0; i < 2; i++) {
    if (
      (out.startsWith("'") && out.endsWith("'") && out.length >= 2) ||
      (out.startsWith('"') && out.endsWith('"') && out.length >= 2)
    ) {
      if (out.startsWith('"')) {
        try {
          const unquoted = JSON.parse(out);
          if (typeof unquoted === 'string') {
            out = unquoted.trim();
            continue;
          }
        } catch {
          // Fall through to simple strip
        }
      }
      out = out.slice(1, -1).trim();
      continue;
    }
    break;
  }
  return out;
}

function tryParseJsonCookies(
  text: string,
  domainFilter: string[],
  defaultDomain: string
): ParsedCookiesResult | null {
  let trimmed = unwrapQuotedPayload(text.trim());
  if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // Handle escaped JSON strings pasted from .env / hosting panels (e.g. [{\"name\":\"c_user\",...}])
    if (trimmed.includes('\\"')) {
      try {
        parsed = JSON.parse(trimmed.replace(/\\"/g, '"'));
      } catch {
        return null;
      }
    } else {
      return null;
    }
  }

  // Handle double-encoded JSON string
  if (typeof parsed === 'string') {
    const inner = parsed.trim();
    if (inner.startsWith('[') || inner.startsWith('{')) {
      try {
        parsed = JSON.parse(inner);
      } catch {
        return null;
      }
    }
  }

  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { cookies?: unknown }).cookies)
      ? (parsed as { cookies: unknown[] }).cookies
      : null;

  if (!list || list.length === 0) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  const records: CookieRecord[] = [];

  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const name = typeof rec.name === 'string' ? rec.name.trim() : '';
    const value =
      typeof rec.value === 'string'
        ? rec.value.trim()
        : typeof rec.value === 'number' || typeof rec.value === 'boolean'
          ? String(rec.value)
          : '';
    if (!name || !value || COOKIE_NAME_INVALID_RE.test(name) || HEADER_INVALID_RE.test(value)) {
      continue;
    }
    const rawDomain = typeof rec.domain === 'string' ? rec.domain.trim() : '';
    // Keep domain-less {name, value} entries (common stripped exports), filter when domain is present
    if (rawDomain && !matchesDomain(rawDomain, domainFilter)) {
      continue;
    }
    const expiresSec = normalizeExpiryToSeconds(rec.expirationDate ?? rec.expires ?? rec.expiry);
    if (expiresSec > 0 && expiresSec < nowSec) {
      continue;
    }
    records.push({
      name,
      value,
      domain: rawDomain || defaultDomain,
      path: typeof rec.path === 'string' && rec.path.trim() ? rec.path.trim() : '/',
      secure: rec.secure !== false,
      httpOnly: Boolean(rec.httpOnly),
      expiresSec,
    });
  }

  if (records.length === 0) {
    return { header: null, rawNetscape: null, format: 'json', count: 0 };
  }

  return {
    header: recordsToHeader(records),
    rawNetscape: recordsToNetscape(records, defaultDomain),
    format: 'json',
    count: records.length,
  };
}

function tryParseNetscapeCookies(
  text: string,
  domainFilter: string[]
): ParsedCookiesResult | null {
  if (!text.includes('\t')) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  const records: CookieRecord[] = [];
  const keptLines: string[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || (line.startsWith('#') && !line.startsWith('#HttpOnly_'))) continue;
    const httpOnly = line.startsWith('#HttpOnly_');
    const clean = httpOnly ? line.slice('#HttpOnly_'.length) : line;
    const parts = clean.split('\t');
    if (parts.length < 7) continue;

    const domain = parts[0].trim();
    if (!matchesDomain(domain, domainFilter)) continue;

    const expiresSec = normalizeExpiryToSeconds(parts[4]);
    if (expiresSec > 0 && expiresSec < nowSec) continue;

    const name = parts[5].trim();
    const value = parts[6].trim();
    if (!name || !value || COOKIE_NAME_INVALID_RE.test(name) || HEADER_INVALID_RE.test(value)) {
      continue;
    }

    records.push({
      name,
      value,
      domain,
      path: parts[2].trim() || '/',
      secure: parts[3].trim().toUpperCase() === 'TRUE',
      httpOnly,
      expiresSec,
    });
    keptLines.push(line);
  }

  if (records.length === 0) return null;

  return {
    header: recordsToHeader(records),
    rawNetscape: ['# Netscape HTTP Cookie File', ...keptLines].join('\n') + '\n',
    format: 'netscape',
    count: records.length,
  };
}

function maybeDecodeBase64Payload(raw: string, hints: string[]): string | null {
  const compact = raw.replace(/\s+/g, '');
  if (compact.length < 28 || compact.includes(';') || compact.startsWith('[') || compact.startsWith('{')) {
    return null;
  }
  const eqIndex = compact.indexOf('=');
  if (eqIndex !== -1 && eqIndex < compact.length - 2) return null;
  if (!/^[A-Za-z0-9+/=_-]+$/.test(compact)) return null;

  try {
    const normalized = compact.replace(/-/g, '+').replace(/_/g, '/');
    const decoded = Buffer.from(normalized, 'base64').toString('utf8').trim();
    if (!decoded) return null;
    if (
      decoded.includes('# Netscape') ||
      decoded.startsWith('[') ||
      decoded.startsWith('{') ||
      decoded.includes('\t') ||
      hints.some((h) => decoded.includes(h))
    ) {
      return decoded;
    }
  } catch {
    return null;
  }
  return null;
}

export function parseCookiesInput(
  raw: string,
  domainFilter: string[],
  defaultDomain: string,
  base64Hints: string[] = []
): ParsedCookiesResult {
  const initial = unwrapQuotedPayload(normalizeEscapedNewlines(raw));
  if (!initial) {
    return { header: null, rawNetscape: null, format: 'none', count: 0 };
  }

  const decoded = maybeDecodeBase64Payload(initial, [...domainFilter, ...base64Hints]) || initial;

  const jsonParsed = tryParseJsonCookies(decoded, domainFilter, defaultDomain);
  if (jsonParsed) return jsonParsed;

  const netscapeParsed = tryParseNetscapeCookies(decoded, domainFilter);
  if (netscapeParsed) return netscapeParsed;

  const cleanedHeader = unwrapQuotedPayload(decoded).replace(/^cookie:\s*/i, '').trim();
  if (!cleanedHeader || !cleanedHeader.includes('=')) {
    return { header: null, rawNetscape: null, format: 'none', count: 0 };
  }

  // Reject unparsed JSON fragments so they are never sent as literal Cookie headers
  if (cleanedHeader.startsWith('[') || cleanedHeader.startsWith('{')) {
    return { header: null, rawNetscape: null, format: 'none', count: 0 };
  }

  const validPairs: string[] = [];
  const seen = new Set<string>();
  for (const chunk of cleanedHeader.split(';')) {
    const eq = chunk.indexOf('=');
    if (eq === -1) continue;
    const name = chunk.slice(0, eq).trim();
    const value = chunk.slice(eq + 1).trim();
    if (!name || !value || COOKIE_NAME_INVALID_RE.test(name) || HEADER_INVALID_RE.test(value) || seen.has(name)) {
      continue;
    }
    seen.add(name);
    validPairs.push(`${name}=${value}`);
  }

  return {
    header: validPairs.length > 0 ? validPairs.join('; ') : null,
    rawNetscape: null,
    format: validPairs.length > 0 ? 'header' : 'none',
    count: validPairs.length,
  };
}
