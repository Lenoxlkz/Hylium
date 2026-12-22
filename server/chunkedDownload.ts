import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB per chunk
export const DEFAULT_CHUNK_CONCURRENCY = 3;
const MIN_SIZE_FOR_CHUNKED_BYTES = 6 * 1024 * 1024; // 6 MB threshold

export interface ChunkedDownloadOptions {
  maxBytes: number;
  headers?: Record<string, string>;
  chunkBytes?: number;
  concurrency?: number;
  timeoutMs?: number;
  retriesPerChunk?: number;
  validateUrl?: (url: string) => boolean;
}

export interface ChunkedDownloadResult {
  totalBytes: number;
  contentType: string;
  finalUrl: string;
  usedChunks: boolean;
  chunksCount: number;
}

function formatMb(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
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
  const probeTimeout = Math.min(10_000, Math.max(4_000, Math.floor(timeoutMs / 3)));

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
    // Proceed without probe; single-stream download will surface exact HTTP error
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
  const timer = setTimeout(() => controller.abort(), timeoutMs);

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
      throw new Error(
        `El archivo pesa ${formatMb(contentLen)} MB y supera el límite permitido (${Math.round(maxBytes / 1024 / 1024)} MB).`
      );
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
                reject(
                  new Error(
                    `El archivo supera el límite permitido (${Math.round(maxBytes / 1024 / 1024)} MB).`
                  )
                );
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
  timeoutMs: number,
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
        signal: AbortSignal.timeout(Math.min(35_000, timeoutMs)),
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
        const nonRetryable = new Error(`RANGE_UNSUPPORTED:${res.status}`);
        throw nonRetryable;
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
        await sleep(300 * (attempt + 1));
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
    concurrency = DEFAULT_CHUNK_CONCURRENCY,
    timeoutMs = 60_000,
    retriesPerChunk = 2,
    validateUrl,
  } = options;

  if (validateUrl && !validateUrl(url)) {
    throw new Error('La URL no pertenece a un CDN permitido.');
  }

  // Clamp chunk size to 5-10 MB range when caller uses defaults/custom values
  const safeChunkBytes = Math.max(2 * 1024 * 1024, Math.min(12 * 1024 * 1024, chunkBytes));
  const safeConcurrency = Math.max(1, Math.min(5, concurrency));

  const probe = await probeRemoteFile(url, headers, timeoutMs, validateUrl);
  if (probe.totalBytes && probe.totalBytes > maxBytes) {
    throw new Error(
      `El archivo pesa ${formatMb(probe.totalBytes)} MB y supera el límite permitido (${Math.round(maxBytes / 1024 / 1024)} MB).`
    );
  }

  const shouldUseChunks =
    probe.supportsRange &&
    probe.totalBytes !== null &&
    probe.totalBytes >= Math.max(MIN_SIZE_FOR_CHUNKED_BYTES, Math.floor(safeChunkBytes * 0.75));

  if (!shouldUseChunks || probe.totalBytes === null) {
    return downloadSingleStreamToFile(probe.finalUrl, destPath, {
      ...options,
      timeoutMs,
    });
  }

  const totalBytes = probe.totalBytes;
  const ranges: Array<{ start: number; end: number }> = [];
  for (let start = 0; start < totalBytes; start += safeChunkBytes) {
    const end = Math.min(totalBytes - 1, start + safeChunkBytes - 1);
    ranges.push({ start, end });
  }

  let fh: fsp.FileHandle | null = null;
  let rangeFailed = false;
  let chunkError: unknown = null;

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
            timeoutMs,
            retriesPerChunk,
            validateUrl
          );
          if (!fh || chunkError) return;
          await fh.write(buf, 0, buf.length, start);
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
        return downloadSingleStreamToFile(probe.finalUrl, destPath, options);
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
      return downloadSingleStreamToFile(probe.finalUrl, destPath, options);
    }
    throw err;
  }
}

export async function downloadBufferChunked(
  url: string,
  options: ChunkedDownloadOptions
): Promise<{ buffer: Buffer; contentType: string; usedChunks: boolean; chunksCount: number }> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hylium-dl-'));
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
