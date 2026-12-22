import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB per chunk
export const DEFAULT_CHUNK_CONCURRENCY = 3;
const MIN_SIZE_FOR_CHUNKED_BYTES = 6 * 1024 * 1024; // 6 MB threshold

let activeTempDirCache: string | null = null;
let initialOsTmpDir: string | null = null;

function getFreeBytesForDir(dir: string): number {
  try {
    if (typeof fs.statfsSync !== 'function') return -1;
    const stat = fs.statfsSync(dir);
    const free = Number(stat.bavail) * Number(stat.bsize);
    return Number.isFinite(free) && free >= 0 ? free : -1;
  } catch {
    return -1;
  }
}

function isDirWritable(dir: string): boolean {
  const probe = path.join(dir, `.probe-${process.pid}-${Date.now()}`);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(probe, 'ok', { mode: 0o600 });
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function sweepStaleTempEntries(baseDir: string, maxAgeMs = 30 * 60_000): void {
  try {
    const now = Date.now();
    for (const name of fs.readdirSync(baseDir)) {
      if (!name.startsWith('hylium-') && !name.startsWith('wa-')) continue;
      const full = path.join(baseDir, name);
      try {
        const st = fs.statSync(full);
        if (now - st.mtimeMs > maxAgeMs) {
          fs.rmSync(full, { recursive: true, force: true });
        }
      } catch {
        // Ignore entries removed concurrently
      }
    }
  } catch {
    // Ignore unreadable dir
  }
}

export function resolveBestTempDir(forceRefresh = false): string {
  if (!initialOsTmpDir) {
    initialOsTmpDir = os.tmpdir();
  }
  if (activeTempDirCache && !forceRefresh && fs.existsSync(activeTempDirCache)) {
    return activeTempDirCache;
  }

  const dbPath = path.resolve(process.cwd(), process.env.SQLITE_DB_PATH || './data/bot.sqlite');
  const rawCandidates = [
    process.env.HYLIUM_TMP_DIR?.trim() || '',
    path.join(path.dirname(dbPath), '.tmp'),
    path.resolve(process.cwd(), '.tmp'),
    '/var/tmp',
    initialOsTmpDir,
  ].filter(Boolean);

  const uniqueCandidates: string[] = [];
  const seen = new Set<string>();
  for (const c of rawCandidates) {
    const abs = path.resolve(c);
    if (!seen.has(abs)) {
      seen.add(abs);
      uniqueCandidates.push(abs);
    }
  }

  let bestDir = initialOsTmpDir;
  let bestFree = -1;
  const diag: string[] = [];

  for (const dir of uniqueCandidates) {
    if (!isDirWritable(dir)) continue;
    const freeBytes = getFreeBytesForDir(dir);
    diag.push(`${dir}=${freeBytes >= 0 ? `${formatMb(freeBytes)}MB` : 'ok'}`);
    // Prefer candidate with strictly larger free space (or first writable disk path when statfs is unavailable)
    if (freeBytes > bestFree || (bestFree === -1 && freeBytes === -1 && bestDir === initialOsTmpDir)) {
      bestFree = freeBytes;
      bestDir = dir;
    }
  }

  activeTempDirCache = bestDir;
  // Redirect TMPDIR/TMP/TEMP so Baileys (-enc upload temp files), ffmpeg, yt-dlp, and os.tmpdir()
  // all use the largest writable volume instead of a small /tmp tmpfs mount.
  process.env.TMPDIR = bestDir;
  process.env.TMP = bestDir;
  process.env.TEMP = bestDir;

  sweepStaleTempEntries(bestDir);

  if (forceRefresh || diag.length > 0) {
    console.log(
      `[Storage] temp=${bestDir} libre=${bestFree >= 0 ? `${(bestFree / 1024 / 1024).toFixed(1)} MB` : 'desconocido'} | ${diag.join(', ')}`
    );
  }

  return bestDir;
}

export function createTempJobDir(prefix: string): string {
  const base = resolveBestTempDir();
  return fs.mkdtempSync(path.join(base, prefix));
}

export const MAX_INLINE_MEDIA_MB = Math.max(10, Math.min(95, Number(process.env.YT_MAX_MEDIA_MB) || 55));
export const MAX_INLINE_MEDIA_BYTES = MAX_INLINE_MEDIA_MB * 1024 * 1024;

// Upper cap for videos sent as downloadable MP4 documents (never buffered in RAM)
export const MAX_DOC_MEDIA_MB = Math.max(
  MAX_INLINE_MEDIA_MB,
  Math.min(1024, Number(process.env.MAX_DOC_MEDIA_MB) || 700)
);
export const MAX_DOC_MEDIA_BYTES = MAX_DOC_MEDIA_MB * 1024 * 1024;

export interface ChunkedDownloadOptions {
  maxBytes: number;
  headers?: Record<string, string>;
  chunkBytes?: number;
  concurrency?: number;
  timeoutMs?: number;
  retriesPerChunk?: number;
  validateUrl?: (url: string) => boolean;
  logLabel?: string;
}

export interface ChunkedDownloadResult {
  totalBytes: number;
  contentType: string;
  finalUrl: string;
  usedChunks: boolean;
  chunksCount: number;
}

export function formatMb(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

export function sanitizeMp4Filename(title: string, fallback = 'video'): string {
  const cleaned = String(title || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s._-]+/gu, ' ')
    .replace(/\.{2,}/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s_-]+|[.\s_-]+$/g, '')
    .trim()
    .slice(0, 68)
    .replace(/\.mp4$/i, '')
    .trim();
  const base = cleaned || fallback;
  return `${base}.mp4`;
}

export function checkDiskSpaceForBytes(dir: string, requiredBytes: number): { ok: boolean; freeBytes?: number; checkedDir?: string } {
  try {
    if (typeof fs.statfsSync !== 'function') return { ok: true };
    const stat = fs.statfsSync(dir);
    const freeBytes = Number(stat.bavail) * Number(stat.bsize);
    if (!Number.isFinite(freeBytes) || freeBytes <= 0) return { ok: true };
    // Keep at least 64 MB breathing room + 15% overhead for Baileys encrypted upload temp file
    const needed = Math.ceil(requiredBytes * 1.15) + 64 * 1024 * 1024;
    return { ok: freeBytes >= needed, freeBytes, checkedDir: dir };
  } catch {
    return { ok: true };
  }
}

function parseTotalFromContentRange(header: string | null): number | null {
  if (!header) return null;
  const match = header.match(/bytes\s+\d+-\d+\/(\d+)/i);
  if (!match) return null;
  const total = Number(match[1]);
  return Number.isFinite(total) && total > 0 ? total : null;
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function computeAdaptiveTimeoutMs(totalBytes: number | null, baseTimeoutMs: number): number {
  if (!totalBytes || totalBytes <= 15 * 1024 * 1024) return baseTimeoutMs;
  // Assume a conservative ~768 KB/s sustained floor so large videos (200-700 MB) don't abort mid-way
  const estimatedMs = Math.ceil(totalBytes / (768 * 1024)) * 1000;
  return Math.max(baseTimeoutMs, Math.min(10 * 60_000, estimatedMs));
}

function buildOversizeError(actualBytes: number | null, maxBytes: number): Error {
  const limitMb = Math.round(maxBytes / (1024 * 1024));
  if (actualBytes && actualBytes > 0) {
    return new Error(
      `El archivo pesa ${formatMb(actualBytes)} MB y supera el límite máximo permitido (${limitMb} MB).`
    );
  }
  return new Error(`El archivo supera el límite máximo permitido (${limitMb} MB).`);
}

async function probeRemoteFile(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  validateUrl?: (u: string) => boolean
): Promise<{
  totalBytes: number | null;
  supportsRange: boolean;
  contentType: string;
  finalUrl: string;
}> {
  const probeTimeout = Math.min(12_000, Math.max(4_000, Math.floor(timeoutMs / 3)));

  try {
    const headRes = await fetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      headers,
      signal: AbortSignal.timeout(probeTimeout),
    });

    if (headRes.url && validateUrl && !validateUrl(headRes.url)) {
      throw new Error('Redirección fuera de los dominios permitidos.');
    }

    if (headRes.ok) {
      const contentLen = Number(headRes.headers.get('content-length') || 0);
      const acceptRanges = (headRes.headers.get('accept-ranges') || '').toLowerCase();
      const ct = (headRes.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (contentLen > 0) {
        return {
          totalBytes: contentLen,
          supportsRange: acceptRanges.includes('bytes'),
          contentType: ct,
          finalUrl: headRes.url || url,
        };
      }
    }
  } catch (err: any) {
    if (err?.message?.includes('dominios permitidos')) throw err;
    // Fall through to 1-byte Range probe
  }

  // Fallback probe: GET bytes=0-0 (works even when CDNs block HEAD or omit Accept-Ranges)
  try {
    const rangeRes = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        ...headers,
        Range: 'bytes=0-0',
      },
      signal: AbortSignal.timeout(probeTimeout),
    });

    if (rangeRes.url && validateUrl && !validateUrl(rangeRes.url)) {
      rangeRes.body?.cancel().catch(() => {});
      throw new Error('Redirección fuera de los dominios permitidos.');
    }

    const ct = (rangeRes.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const totalFromRange = parseTotalFromContentRange(rangeRes.headers.get('content-range'));
    const finalUrl = rangeRes.url || url;

    if (rangeRes.status === 206 && totalFromRange) {
      rangeRes.body?.cancel().catch(() => {});
      return {
        totalBytes: totalFromRange,
        supportsRange: true,
        contentType: ct,
        finalUrl,
      };
    }

    const contentLen = Number(rangeRes.headers.get('content-length') || 0);
    rangeRes.body?.cancel().catch(() => {});
    if (rangeRes.ok) {
      return {
        totalBytes: contentLen > 0 ? contentLen : null,
        supportsRange: false,
        contentType: ct,
        finalUrl,
      };
    }
  } catch (err: any) {
    if (err?.message?.includes('dominios permitidos')) throw err;
  }

  return {
    totalBytes: null,
    supportsRange: false,
    contentType: '',
    finalUrl: url,
  };
}

async function downloadSingleStreamToFile(
  url: string,
  destPath: string,
  options: ChunkedDownloadOptions
): Promise<ChunkedDownloadResult> {
  const { maxBytes, headers = {}, timeoutMs = 60_000, validateUrl } = options;
  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      redirect: 'follow',
      headers,
      signal: controller.signal,
    });

    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status} descargando archivo multimedia.`);
    }
    if (res.url && validateUrl && !validateUrl(res.url)) {
      res.body.cancel().catch(() => {});
      throw new Error('Redirección fuera de los dominios permitidos.');
    }

    const contentLen = Number(res.headers.get('content-length') || 0);
    if (contentLen > maxBytes) {
      res.body.cancel().catch(() => {});
      throw buildOversizeError(contentLen, maxBytes);
    }

    if (contentLen > 20 * 1024 * 1024) {
      const targetDir = path.dirname(destPath);
      const space = checkDiskSpaceForBytes(targetDir, contentLen);
      if (!space.ok) {
        res.body.cancel().catch(() => {});
        throw new Error(
          `Espacio insuficiente en disco (${space.checkedDir || targetDir}) para descargar ${formatMb(contentLen)} MB` +
            (space.freeBytes ? ` (${formatMb(space.freeBytes)} MB libres).` : '.')
        );
      }
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), computeAdaptiveTimeoutMs(contentLen, timeoutMs));
    }

    const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const writer = fs.createWriteStream(destPath);
    const reader = res.body.getReader();
    let total = 0;

    await new Promise<void>((resolve, reject) => {
      writer.on('error', reject);
      writer.on('finish', resolve);

      (async () => {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) {
              writer.end();
              break;
            }
            if (value && value.byteLength > 0) {
              total += value.byteLength;
              if (total > maxBytes) {
                writer.destroy();
                reader.cancel().catch(() => {});
                reject(buildOversizeError(total, maxBytes));
                return;
              }
              if (!writer.write(Buffer.from(value))) {
                await new Promise<void>((r) => writer.once('drain', r));
              }
            }
          }
        } catch (err) {
          writer.destroy();
          reject(err);
        }
      })();
    });

    if (total === 0) {
      throw new Error('El archivo descargado está vacío.');
    }

    return {
      totalBytes: total,
      contentType,
      finalUrl: res.url || url,
      usedChunks: false,
      chunksCount: 1,
    };
  } catch (err) {
    await fsp.rm(destPath, { force: true }).catch(() => {});
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchChunkWithRetry(
  url: string,
  start: number,
  end: number,
  headers: Record<string, string>,
  chunkTimeoutMs: number,
  retries: number,
  validateUrl?: (u: string) => boolean
): Promise<Buffer> {
  const expectedLen = end - start + 1;
  let lastErr: unknown = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        headers: {
          ...headers,
          Range: `bytes=${start}-${end}`,
        },
        signal: AbortSignal.timeout(chunkTimeoutMs),
      });

      if (res.url && validateUrl && !validateUrl(res.url)) {
        res.body?.cancel().catch(() => {});
        throw new Error('Redirección fuera de los dominios permitidos.');
      }

      if (res.status !== 206) {
        res.body?.cancel().catch(() => {});
        if (res.status === 429 || res.status >= 500) {
          throw new Error(`HTTP ${res.status} en fragmento ${start}-${end}`);
        }
        throw new Error(`RANGE_UNSUPPORTED:${res.status}`);
      }

      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length !== expectedLen) {
        throw new Error(`Fragmento incompleto (${buf.length}/${expectedLen} bytes).`);
      }
      return buf;
    } catch (err: any) {
      lastErr = err;
      if (
        typeof err?.message === 'string' &&
        (err.message.startsWith('RANGE_UNSUPPORTED:') || err.message.includes('dominios permitidos'))
      ) {
        throw err;
      }
      if (attempt < retries) {
        await sleep(350 * (attempt + 1));
      }
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('No se pudo descargar el fragmento.');
}

export async function downloadToFileChunked(
  url: string,
  destPath: string,
  options: ChunkedDownloadOptions
): Promise<ChunkedDownloadResult> {
  const {
    maxBytes,
    headers = {},
    chunkBytes = DEFAULT_CHUNK_BYTES,
    concurrency,
    timeoutMs = 60_000,
    retriesPerChunk = 3,
    validateUrl,
    logLabel,
  } = options;

  if (validateUrl && !validateUrl(url)) {
    throw new Error('La URL no pertenece a un CDN permitido.');
  }

  const safeChunkBytes = Math.max(4 * 1024 * 1024, Math.min(10 * 1024 * 1024, chunkBytes));

  const probe = await probeRemoteFile(url, headers, timeoutMs, validateUrl);
  if (probe.totalBytes && probe.totalBytes > maxBytes) {
    throw buildOversizeError(probe.totalBytes, maxBytes);
  }

  if (probe.totalBytes && probe.totalBytes > 20 * 1024 * 1024) {
    const targetDir = path.dirname(destPath);
    const space = checkDiskSpaceForBytes(targetDir, probe.totalBytes);
    if (!space.ok) {
      throw new Error(
        `Espacio insuficiente en disco (${space.checkedDir || targetDir}) para descargar ${formatMb(probe.totalBytes)} MB` +
          (space.freeBytes ? ` (${formatMb(space.freeBytes)} MB libres).` : '.')
      );
    }
  }

  const shouldUseChunks =
    probe.supportsRange &&
    probe.totalBytes !== null &&
    probe.totalBytes >= Math.max(MIN_SIZE_FOR_CHUNKED_BYTES, Math.floor(safeChunkBytes * 0.75));

  if (!shouldUseChunks || probe.totalBytes === null) {
    return downloadSingleStreamToFile(probe.finalUrl, destPath, {
      ...options,
      timeoutMs: computeAdaptiveTimeoutMs(probe.totalBytes, timeoutMs),
    });
  }

  const totalBytes = probe.totalBytes;
  const ranges: Array<{ start: number; end: number }> = [];
  for (let start = 0; start < totalBytes; start += safeChunkBytes) {
    const end = Math.min(totalBytes - 1, start + safeChunkBytes - 1);
    ranges.push({ start, end });
  }

  // Adaptive bounded concurrency: keep peak RAM ~24-32 MB even for 650+ MB files
  const defaultWorkers = totalBytes >= 80 * 1024 * 1024 ? 4 : DEFAULT_CHUNK_CONCURRENCY;
  const safeConcurrency = Math.max(1, Math.min(4, concurrency ?? defaultWorkers));
  const chunkTimeoutMs = Math.max(35_000, Math.min(60_000, timeoutMs));

  let fh: fsp.FileHandle | null = null;
  let rangeFailed = false;
  let chunkError: unknown = null;
  let completedBytes = 0;
  let lastLoggedQuarter = 0;
  const logProgress = Boolean(logLabel && totalBytes >= 64 * 1024 * 1024);

  if (logProgress) {
    console.log(
      `[${logLabel}] iniciando descarga por bloques: ${formatMb(totalBytes)} MB (${ranges.length} x ${formatMb(safeChunkBytes)} MB, hilos=${Math.min(safeConcurrency, ranges.length)})`
    );
  }

  try {
    fh = await fsp.open(destPath, 'w');
    await fh.truncate(totalBytes);

    let nextIdx = 0;
    const workerCount = Math.min(safeConcurrency, ranges.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (!chunkError) {
        const idx = nextIdx++;
        if (idx >= ranges.length) break;
        const { start, end } = ranges[idx];
        try {
          const buf = await fetchChunkWithRetry(
            probe.finalUrl,
            start,
            end,
            headers,
            chunkTimeoutMs,
            retriesPerChunk,
            validateUrl
          );
          if (!fh || chunkError) return;
          await fh.write(buf, 0, buf.length, start);
          completedBytes += buf.length;
          if (logProgress) {
            const quarter = Math.floor((completedBytes / totalBytes) * 4);
            if (quarter > lastLoggedQuarter && quarter < 4) {
              lastLoggedQuarter = quarter;
              console.log(
                `[${logLabel}] descarga ${quarter * 25}% (${formatMb(completedBytes)} / ${formatMb(totalBytes)} MB)`
              );
            }
          }
        } catch (err: any) {
          if (typeof err?.message === 'string' && err.message.startsWith('RANGE_UNSUPPORTED:')) {
            rangeFailed = true;
          }
          chunkError = err;
          return;
        }
      }
    });

    await Promise.all(workers);
    await fh.close();
    fh = null;

    if (chunkError) {
      await fsp.rm(destPath, { force: true }).catch(() => {});
      if (rangeFailed) {
        return downloadSingleStreamToFile(probe.finalUrl, destPath, {
          ...options,
          timeoutMs: computeAdaptiveTimeoutMs(totalBytes, timeoutMs),
        });
      }
      throw chunkError;
    }

    return {
      totalBytes,
      contentType: probe.contentType,
      finalUrl: probe.finalUrl,
      usedChunks: true,
      chunksCount: ranges.length,
    };
  } catch (err) {
    if (fh) {
      await fh.close().catch(() => {});
    }
    await fsp.rm(destPath, { force: true }).catch(() => {});
    if (rangeFailed) {
      return downloadSingleStreamToFile(probe.finalUrl, destPath, {
        ...options,
        timeoutMs: computeAdaptiveTimeoutMs(totalBytes, timeoutMs),
      });
    }
    throw err;
  }
}

export async function downloadBufferChunked(
  url: string,
  options: ChunkedDownloadOptions
): Promise<{ buffer: Buffer; contentType: string; usedChunks: boolean; chunksCount: number }> {
  const tmpDir = createTempJobDir('hylium-dl-');
  const tmpFile = path.join(tmpDir, 'payload.bin');
  try {
    const result = await downloadToFileChunked(url, tmpFile, options);
    const buffer = await fsp.readFile(tmpFile);
    return {
      buffer,
      contentType: result.contentType,
      usedChunks: result.usedChunks,
      chunksCount: result.chunksCount,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
