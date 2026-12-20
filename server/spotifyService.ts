import {
  searchYouTube,
  downloadYouTubeVoiceNote,
  type DownloadedVoiceMedia,
  type YouTubeSearchItem,
} from './youtubeService.js';

const ALLOWED_SPOTIFY_HOSTS = new Set(['open.spotify.com']);
const ALLOWED_SPOTIFY_COVER_SUFFIXES = ['scdn.co', 'spotifycdn.com'];
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const SPOTIFY_MAX_ALBUM_BATCH = 10;
export const SPOTIFY_SESSION_TTL_MS = 15 * 60 * 1000;

export interface SpotifyTrackItem {
  index: number; // 1-based inside album, 1 for standalone track
  id: string;
  url: string;
  title: string;
  artists: string;
  durationSeconds: number;
  coverUrl?: string;
}

export interface SpotifyAlbumMeta {
  kind: 'album';
  id: string;
  url: string;
  title: string;
  artists: string;
  releaseDate?: string;
  coverUrl?: string;
  totalTracks: number;
  tracks: SpotifyTrackItem[];
}

export interface SpotifyTrackMeta {
  kind: 'track';
  id: string;
  url: string;
  track: SpotifyTrackItem;
  releaseDate?: string;
}

export type SpotifyMeta = SpotifyTrackMeta | SpotifyAlbumMeta;

export interface DownloadedSpotifyTrack {
  track: SpotifyTrackItem;
  matchedYouTube: YouTubeSearchItem;
  voice: DownloadedVoiceMedia;
}

function cleanText(raw: unknown): string {
  return String(raw || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatSpotifyDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${String(sec).padStart(2, '0')}`;
}

function isAllowedCoverUrl(urlStr: string | undefined): boolean {
  if (!urlStr) return false;
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_SPOTIFY_COVER_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
  } catch {
    return false;
  }
}

export function extractSpotifyTarget(input: string): {
  kind: 'track' | 'album';
  id: string;
  url: string;
} {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Debes indicar un enlace de canción o álbum de Spotify.');
  }
  const match = trimmed.match(/https?:\/\/[^\s]+/i);
  const candidate = match ? match[0] : trimmed;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('El enlace de Spotify no es válido.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Solo se permiten enlaces oficiales de Spotify (open.spotify.com).');
  }
  if (!ALLOWED_SPOTIFY_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error('Solo se permiten enlaces de open.spotify.com.');
  }

  // Matches /track/<id>, /album/<id>, and optional /intl-es/track/<id>
  const m = parsed.pathname.match(/^\/(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?(track|album)\/([A-Za-z0-9]{15,30})/i);
  if (!m) {
    throw new Error(
      'Solo se admiten enlaces de canción (/track/...) o álbum (/album/...) de Spotify.'
    );
  }

  const kind = m[1].toLowerCase() === 'album' ? 'album' : 'track';
  const id = m[2];
  return {
    kind,
    id,
    url: `https://open.spotify.com/${kind}/${id}`,
  };
}

function extractEntityIdFromUri(uri: unknown): string {
  const s = String(uri || '');
  const parts = s.split(':');
  return parts.length >= 3 ? parts[parts.length - 1] : '';
}

function pickCoverUrl(entity: any): string | undefined {
  const sources: any[] =
    entity?.visualIdentity?.image ||
    entity?.coverArt?.sources ||
    [];
  if (!Array.isArray(sources) || sources.length === 0) return undefined;
  const valid = sources
    .filter((s) => typeof s?.url === 'string' && isAllowedCoverUrl(s.url))
    .sort((a, b) => Number(b.maxWidth || b.width || 0) - Number(a.maxWidth || a.width || 0));
  return valid[0]?.url || undefined;
}

export async function resolveSpotifyMeta(rawInput: string): Promise<SpotifyMeta> {
  const target = extractSpotifyTarget(rawInput);
  const embedUrl = `https://open.spotify.com/embed/${target.kind}/${target.id}`;
  const res = await fetch(embedUrl, {
    headers: {
      'User-Agent': BROWSER_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) {
    throw new Error(`Spotify respondió HTTP ${res.status}.`);
  }
  const html = await res.text();
  const nextDataMatch = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!nextDataMatch?.[1]) {
    throw new Error('No se pudieron leer los datos públicos de Spotify.');
  }

  let parsed: any;
  try {
    parsed = JSON.parse(nextDataMatch[1]);
  } catch {
    throw new Error('Respuesta inválida de Spotify.');
  }

  const entity = parsed?.props?.pageProps?.state?.data?.entity;
  if (!entity || !entity.type) {
    throw new Error('Spotify no devolvió información para este enlace (puede no estar disponible).');
  }

  const coverUrl = pickCoverUrl(entity);
  const releaseDate =
    typeof entity?.releaseDate?.isoString === 'string'
      ? entity.releaseDate.isoString.slice(0, 10)
      : undefined;

  if (target.kind === 'track') {
    const title = cleanText(entity.title || entity.name);
    const artists = Array.isArray(entity.artists)
      ? entity.artists.map((a: any) => cleanText(a?.name)).filter(Boolean).join(', ')
      : cleanText(entity.subtitle) || 'Artista desconocido';
    const durationSeconds = Math.max(0, Math.round(Number(entity.duration || 0) / 1000));
    if (!title) {
      throw new Error('No se pudo obtener el título de la canción en Spotify.');
    }
    return {
      kind: 'track',
      id: target.id,
      url: target.url,
      releaseDate,
      track: {
        index: 1,
        id: target.id,
        url: target.url,
        title,
        artists,
        durationSeconds,
        coverUrl,
      },
    };
  }

  // Album
  const albumTitle = cleanText(entity.title || entity.name);
  const albumArtists = cleanText(entity.subtitle) ||
    (Array.isArray(entity.artists)
      ? entity.artists.map((a: any) => cleanText(a?.name)).filter(Boolean).join(', ')
      : 'Varios artistas');
  const rawList: any[] = Array.isArray(entity.trackList) ? entity.trackList : [];
  const tracks: SpotifyTrackItem[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    const tid = extractEntityIdFromUri(item?.uri) || `track-${i + 1}`;
    const title = cleanText(item?.title);
    if (!title) continue;
    tracks.push({
      index: tracks.length + 1,
      id: tid,
      url: /^[A-Za-z0-9]{15,30}$/.test(tid) ? `https://open.spotify.com/track/${tid}` : target.url,
      title,
      artists: cleanText(item?.subtitle) || albumArtists,
      durationSeconds: Math.max(0, Math.round(Number(item?.duration || 0) / 1000)),
      ...(coverUrl ? { coverUrl } : {}),
    });
  }

  if (tracks.length === 0) {
    throw new Error('El álbum de Spotify no tiene canciones visibles.');
  }

  return {
    kind: 'album',
    id: target.id,
    url: target.url,
    title: albumTitle || 'Álbum de Spotify',
    artists: albumArtists,
    releaseDate,
    coverUrl,
    totalTracks: tracks.length,
    tracks,
  };
}

export async function downloadSpotifyCover(coverUrl: string | undefined): Promise<Buffer | undefined> {
  if (!isAllowedCoverUrl(coverUrl) || !coverUrl) return undefined;
  try {
    const res = await fetch(coverUrl, {
      headers: { 'User-Agent': BROWSER_UA },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return undefined;
    const len = Number(res.headers.get('content-length') || 0);
    if (len > 2 * 1024 * 1024) return undefined;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > 0 && buf.length <= 2 * 1024 * 1024 ? buf : undefined;
  } catch {
    return undefined;
  }
}

export function formatSpotifyAlbumList(album: SpotifyAlbumMeta, prefix: string): string {
  const year = album.releaseDate ? ` (${album.releaseDate.slice(0, 4)})` : '';
  const header =
    `🎵 *${album.title}*${year}\n` +
    `👤 ${album.artists}\n` +
    `📀 ${album.totalTracks} ${album.totalTracks === 1 ? 'canción' : 'canciones'} encontradas\n\n`;

  const lines = album.tracks.map(
    (t) =>
      `${t.index}. ${t.title} — ${t.artists}` +
      (t.durationSeconds > 0 ? ` (${formatSpotifyDuration(t.durationSeconds)})` : '')
  );

  // Keep WhatsApp message comfortably readable (< 3800 chars)
  const bodyLines: string[] = [];
  let charCount = header.length;
  let omitted = 0;
  for (const line of lines) {
    if (charCount + line.length + 1 > 3400) {
      omitted++;
      continue;
    }
    bodyLines.push(line);
    charCount += line.length + 1;
  }
  const omittedNote =
    omitted > 0 ? `\n_(+${omitted} canciones adicionales disponibles por número)_` : '';

  const footer =
    `\n\nResponde con los números separados por comas (máx. ${SPOTIFY_MAX_ALBUM_BATCH}):\n` +
    `• Ejemplo: *1, 3, 5*  o  *${prefix}sp 1, 3, 5*\n` +
    `• Ver lista de nuevo: *${prefix}sp lista*\n` +
    `• Cancelar selección: *${prefix}sp cancelar*`;

  return header + bodyLines.join('\n') + omittedNote + footer;
}

export function parseTrackSelection(
  raw: string,
  totalTracks: number,
  maxBatch: number = SPOTIFY_MAX_ALBUM_BATCH
): { selected: number[]; invalid: number[]; truncated: boolean } {
  const tokens = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const seen = new Set<number>();
  const valid: number[] = [];
  const invalid: number[] = [];

  for (const tok of tokens) {
    if (!/^\d+$/.test(tok)) {
      throw new Error('Usa solo números separados por comas (ejemplo: 1, 3, 5).');
    }
    const n = Number(tok);
    if (!Number.isInteger(n) || n < 1 || n > totalTracks) {
      if (!invalid.includes(n)) invalid.push(n);
      continue;
    }
    if (!seen.has(n)) {
      seen.add(n);
      valid.push(n);
    }
  }

  const truncated = valid.length > maxBatch;
  const selected = truncated ? valid.slice(0, maxBatch) : valid;
  return { selected, invalid, truncated };
}

function normalizeForMatch(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const UNWANTED_KEYWORDS = [
  'slowed',
  'sped up',
  'speed up',
  'nightcore',
  'reverb',
  '8d',
  '1 hour',
  '10 hours',
  'karaoke',
  'reaction',
  'tutorial',
  'cover',
  'bass boosted',
  'lyrics video 1 hour',
  'loop',
];

function scoreCandidate(track: SpotifyTrackItem, cand: YouTubeSearchItem): number {
  const trackNorm = normalizeForMatch(track.title);
  const firstArtist = track.artists.split(',')[0]?.trim() || track.artists;
  const artistNorm = normalizeForMatch(firstArtist);
  const candTitle = normalizeForMatch(cand.title);
  const candAuthor = normalizeForMatch(cand.author);

  let score = 0;

  // Duration closeness is the strongest signal for matching the exact studio version
  if (track.durationSeconds > 0 && cand.durationSeconds > 0) {
    const diff = Math.abs(cand.durationSeconds - track.durationSeconds);
    if (diff <= 3) score += 50;
    else if (diff <= 8) score += 35;
    else if (diff <= 15) score += 18;
    else if (diff <= 30) score += 0;
    else if (diff <= 60) score -= 35;
    else score -= 80;
  }

  // Title inclusion & token overlap
  if (trackNorm && candTitle.includes(trackNorm)) {
    score += 35;
  } else if (trackNorm) {
    const tokens = trackNorm.split(' ').filter((w) => w.length >= 2);
    if (tokens.length > 0) {
      const hits = tokens.filter((w) => candTitle.includes(w)).length;
      score += Math.round((hits / tokens.length) * 28);
    }
  }

  // Artist match
  if (artistNorm) {
    if (candTitle.includes(artistNorm) || candAuthor.includes(artistNorm)) {
      score += 22;
    }
  }

  // Official music / Topic channel boosts
  if (cand.author.toLowerCase().endsWith('- topic')) score += 20;
  if (cand.author.toLowerCase().includes('vevo')) score += 10;
  if (candTitle.includes('official audio') || candTitle.includes('audio')) score += 8;

  // Penalize unwanted edits/versions unless the Spotify title itself includes them
  for (const kw of UNWANTED_KEYWORDS) {
    if (!trackNorm.includes(kw) && candTitle.includes(kw)) {
      score -= 45;
    }
  }
  if (!trackNorm.includes('remix') && candTitle.includes('remix')) score -= 35;
  if (!trackNorm.includes('live') && /\blive\b/.test(candTitle)) score -= 30;
  if (!trackNorm.includes('instrumental') && candTitle.includes('instrumental')) score -= 35;
  if (!trackNorm.includes('extended') && candTitle.includes('extended')) score -= 20;

  return score;
}

export async function findYouTubeMatchForSpotifyTrack(track: SpotifyTrackItem): Promise<YouTubeSearchItem> {
  const firstArtist = track.artists.split(',')[0]?.trim() || track.artists;
  const query = `${firstArtist} - ${track.title} audio`;
  let candidates = await searchYouTube(query, 8);
  if (candidates.length === 0) {
    candidates = await searchYouTube(`${track.title} ${track.artists}`, 8);
  }
  if (candidates.length === 0) {
    throw new Error(`No encontré una coincidencia de audio para "${track.title}".`);
  }
  const ranked = [...candidates].sort((a, b) => scoreCandidate(track, b) - scoreCandidate(track, a));
  return ranked[0];
}

export async function downloadSpotifyTrackAudio(track: SpotifyTrackItem): Promise<DownloadedSpotifyTrack> {
  const matchedYouTube = await findYouTubeMatchForSpotifyTrack(track);
  const voice = await downloadYouTubeVoiceNote(matchedYouTube.url);
  console.log(
    `[Spotify] audio OK "${track.title}" - "${track.artists}" -> yt=${matchedYouTube.videoId} (${voice.seconds}s, ${voice.engine})`
  );
  return { track, matchedYouTube, voice };
}
