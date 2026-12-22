import fs from 'node:fs';
import path from 'node:path';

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

const HEADER_INVALID_RE = /[\r\n\t;\0]/;
const COOKIE_NAME_INVALID_RE = /[\r\n\t;=\s\0]/;
const DOMAIN_INVALID_RE = /[\r\n\t\s;\0]/;
const PATH_INVALID_RE = /[\r\n\t\0]/;
const COOKIE_FILE_MAX_BYTES = 512 * 1024;

function stripBom(raw: string): string {
  return raw.replace(/^\uFEFF+/, '');
}

function normalizeEscapedNewlines(raw: string): string {
  const trimmed = stripBom(raw).trim();
  if (!trimmed) return '';
  // Do not alter escape sequences inside JSON payloads (JSON.parse handles them accurately)
  const looksLikeJson = /^(?:['"]\s*){0,2}[\[{]/.test(trimmed);
  if (!looksLikeJson && !trimmed.includes('\n') && trimmed.includes('\\n')) {
    return stripBom(
      trimmed.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\\t/g, '\t')
    ).trim();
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
    if (
      !domain ||
      DOMAIN_INVALID_RE.test(domain) ||
      !r.name ||
      COOKIE_NAME_INVALID_RE.test(r.name) ||
      !r.value ||
      HEADER_INVALID_RE.test(r.value)
    ) {
      continue;
    }
    const includeSub = domain.startsWith('.') ? 'TRUE' : 'FALSE';
    const cookiePath = r.path && !PATH_INVALID_RE.test(r.path) ? r.path : '/';
    const secure = r.secure ? 'TRUE' : 'FALSE';
    const expires = r.expiresSec > 0 ? r.expiresSec : fallbackExpires;
    const prefix = r.httpOnly ? '#HttpOnly_' : '';
    lines.push(`${prefix}${domain}\t${includeSub}\t${cookiePath}\t${secure}\t${expires}\t${r.name}\t${r.value}`);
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
  let trimmed = unwrapQuotedPayload(stripBom(text).trim());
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
    const inner = stripBom(parsed).trim();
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
    if (rawDomain && DOMAIN_INVALID_RE.test(rawDomain)) {
      continue;
    }
    // Keep domain-less {name, value} entries (common stripped exports), filter when domain is present
    if (rawDomain && !matchesDomain(rawDomain, domainFilter)) {
      continue;
    }
    const expiresSec = normalizeExpiryToSeconds(rec.expirationDate ?? rec.expires ?? rec.expiry);
    if (expiresSec > 0 && expiresSec < nowSec) {
      continue;
    }
    const rawPath = typeof rec.path === 'string' ? rec.path.trim() : '';
    const safePath = rawPath && !PATH_INVALID_RE.test(rawPath) ? rawPath : '/';
    records.push({
      name,
      value,
      domain: rawDomain || defaultDomain,
      path: safePath,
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

  for (const rawLine of stripBom(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || (line.startsWith('#') && !line.startsWith('#HttpOnly_'))) continue;
    const httpOnly = line.startsWith('#HttpOnly_');
    const clean = httpOnly ? line.slice('#HttpOnly_'.length) : line;
    const parts = clean.split('\t');
    if (parts.length < 7) continue;

    const domain = parts[0].trim();
    if (!domain || DOMAIN_INVALID_RE.test(domain) || !matchesDomain(domain, domainFilter)) continue;

    const expiresSec = normalizeExpiryToSeconds(parts[4]);
    if (expiresSec > 0 && expiresSec < nowSec) continue;

    const rawPath = parts[2].trim();
    if (rawPath && PATH_INVALID_RE.test(rawPath)) continue;
    const safePath = rawPath || '/';

    const name = parts[5].trim();
    const value = parts[6].trim();
    if (!name || !value || COOKIE_NAME_INVALID_RE.test(name) || HEADER_INVALID_RE.test(value)) {
      continue;
    }

    records.push({
      name,
      value,
      domain,
      path: safePath,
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
    const decoded = stripBom(Buffer.from(normalized, 'base64').toString('utf8')).trim();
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

export function readCookieFileSafe(rawPath: string): string | null {
  const trimmed = rawPath.trim();
  if (!trimmed || /[\r\n;\0]/.test(trimmed)) return null;
  try {
    const resolved = path.resolve(process.cwd(), trimmed);
    const stat = fs.statSync(resolved);
    if (!stat.isFile() || stat.size <= 0 || stat.size > COOKIE_FILE_MAX_BYTES) {
      return null;
    }
    return fs.readFileSync(resolved, 'utf8');
  } catch {
    return null;
  }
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

interface PlatformCookieSpec {
  id: string;
  envPrefix: string;
  domains: string[];
  defaultDomain: string;
  hints: string[];
  checkAuth: (header: string) => boolean;
}

const PLATFORM_COOKIE_SPECS: PlatformCookieSpec[] = [
  {
    id: 'FB',
    envPrefix: 'FB_COOKIES',
    domains: ['facebook.com'],
    defaultDomain: '.facebook.com',
    hints: ['c_user', 'xs', 'datr'],
    checkAuth: (h) => /(?:^|;\s*)c_user=/.test(h) && /(?:^|;\s*)xs=/.test(h),
  },
  {
    id: 'IG',
    envPrefix: 'IG_COOKIES',
    domains: ['instagram.com'],
    defaultDomain: '.instagram.com',
    hints: ['sessionid', 'csrftoken', 'ds_user_id'],
    checkAuth: (h) => /(?:^|;\s*)sessionid=[^;\s]+/.test(h),
  },
  {
    id: 'X',
    envPrefix: 'X_COOKIES',
    domains: ['x.com', 'twitter.com'],
    defaultDomain: '.x.com',
    hints: ['auth_token', 'ct0'],
    checkAuth: (h) => /(?:^|;\s*)auth_token=/.test(h),
  },
  {
    id: 'YT',
    envPrefix: 'YT_COOKIES',
    domains: ['youtube.com', 'google.com'],
    defaultDomain: '.youtube.com',
    hints: ['SAPISID', 'SID', '__Secure-3PSID', '__Secure-3PAPISID', 'LOGIN_INFO'],
    checkAuth: (h) =>
      /(?:^|;\s*)(?:SAPISID|SID|__Secure-1PSID|__Secure-3PSID|__Secure-1PAPISID|__Secure-3PAPISID)=/i.test(h),
  },
  {
    id: 'TT',
    envPrefix: 'TIKTOK_COOKIES',
    domains: ['tiktok.com'],
    defaultDomain: '.tiktok.com',
    hints: ['sessionid', 'ttwid', 'msToken'],
    checkAuth: (h) => /(?:^|;\s*)(?:sessionid|ttwid)=/.test(h),
  },
  {
    id: 'PIN',
    envPrefix: 'PIN_COOKIES',
    domains: ['pinterest'],
    defaultDomain: '.pinterest.com',
    hints: ['_pinterest_sess'],
    checkAuth: (h) => /(?:^|;\s*)_pinterest_sess=/.test(h),
  },
  {
    id: 'SP',
    envPrefix: 'SP_COOKIES',
    domains: ['spotify'],
    defaultDomain: '.spotify.com',
    hints: ['sp_dc'],
    checkAuth: (h) => /(?:^|;\s*)sp_dc=/.test(h),
  },
];

export interface PlatformCookieDiagnostic {
  id: string;
  source: string;
  format: CookiePayloadFormat;
  count: number;
  hasAuth: boolean;
  invalidVar?: string;
}

export function inspectPlatformCookies(
  env: NodeJS.ProcessEnv = process.env
): PlatformCookieDiagnostic[] {
  const results: PlatformCookieDiagnostic[] = [];

  for (const spec of PLATFORM_COOKIE_SPECS) {
    const candidates: Array<{ name: string; raw: string; isPath: boolean }> = [
      { name: `${spec.envPrefix}_B64`, raw: env[`${spec.envPrefix}_B64`]?.trim() || '', isPath: false },
      { name: spec.envPrefix, raw: env[spec.envPrefix]?.trim() || '', isPath: false },
      { name: `${spec.envPrefix}_PATH`, raw: env[`${spec.envPrefix}_PATH`]?.trim() || '', isPath: true },
    ];

    let found: PlatformCookieDiagnostic | null = null;
    let firstInvalid: PlatformCookieDiagnostic | null = null;

    for (const c of candidates) {
      if (!c.raw) continue;
      const content = c.isPath ? readCookieFileSafe(c.raw) : c.raw;
      if (!content) {
        firstInvalid = firstInvalid || {
          id: spec.id,
          source: 'none',
          format: 'none',
          count: 0,
          hasAuth: false,
          invalidVar: c.name,
        };
        continue;
      }
      const parsed = parseCookiesInput(content, spec.domains, spec.defaultDomain, spec.hints);
      if (parsed.header) {
        found = {
          id: spec.id,
          source: c.name,
          format: parsed.format,
          count: parsed.count,
          hasAuth: spec.checkAuth(parsed.header),
        };
        break;
      }
      firstInvalid = firstInvalid || {
        id: spec.id,
        source: 'none',
        format: parsed.format,
        count: parsed.count,
        hasAuth: false,
        invalidVar: c.name,
      };
    }

    results.push(
      found ||
        firstInvalid || {
          id: spec.id,
          source: 'none',
          format: 'none',
          count: 0,
          hasAuth: false,
        }
    );
  }

  return results;
}

export function logPlatformCookieSummary(env: NodeJS.ProcessEnv = process.env): void {
  const diags = inspectPlatformCookies(env);
  const parts = diags.map((d) => {
    if (d.source === 'none') {
      return d.invalidVar ? `${d.id}=invalid(${d.invalidVar},${d.format})` : `${d.id}=none`;
    }
    return `${d.id}=${d.source}(${d.format},${d.count},auth=${d.hasAuth})`;
  });
  console.log(`[Cookies] ${parts.join(' ')}`);

  const warnings: string[] = [];
  for (const d of diags) {
    if (d.invalidVar && d.source === 'none') {
      warnings.push(`${d.id}: no se pudo leer ${d.invalidVar}`);
    } else if (d.source !== 'none' && !d.hasAuth) {
      warnings.push(`${d.id}: ${d.source} cargado sin cookie principal de sesión`);
    }
  }
  if (warnings.length > 0) {
    console.warn(`[Cookies] avisos: ${warnings.join(' | ')}`);
  }
}
