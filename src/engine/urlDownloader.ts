import { AudioFormatId, getFileExtension } from './formats';
import { ffmpegEngine } from './ffmpegClient';

export type DownloadMediaMode = 'audio' | 'video';
export type VideoQualityOption = 'best' | '1080' | '720' | '480';
export type VideoFormatOption = 'mp4' | 'mkv' | 'webm';

export interface HelperHealth {
  online: boolean;
  remote?: boolean;
  authRequired?: boolean;
  version?: string;
  ytdlp?: string | null;
  ffmpeg?: boolean;
  jsRuntime?: string | null;
  cookiesConfigured?: boolean;
  defaultDir?: string;
}

export interface HelperJobSnapshot {
  id: string;
  url: string;
  status: 'queued' | 'downloading' | 'processing' | 'done' | 'error' | 'cancelled';
  progress: number;
  speed: string;
  eta: string;
  title: string;
  fileName: string;
  savedPath: string;
  fileSize: number;
  error: string | null;
}

export interface DirectoryHandleLike {
  name: string;
  getFileHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<{
    createWritable(): Promise<{
      write(data: Blob): Promise<void>;
      close(): Promise<void>;
    }>;
  }>;
}

export function isDirectoryPickerSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'showDirectoryPicker' in window &&
    typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker ===
      'function'
  );
}

export async function pickBrowserDirectory(): Promise<DirectoryHandleLike | null> {
  if (!isDirectoryPickerSupported()) return null;
  try {
    const picker = (
      window as unknown as {
        showDirectoryPicker: (opts?: { mode?: string }) => Promise<DirectoryHandleLike>;
      }
    ).showDirectoryPicker;
    return await picker({ mode: 'readwrite' });
  } catch {
    return null;
  }
}

export async function saveBlobToDirectory(
  dir: DirectoryHandleLike,
  fileName: string,
  blob: Blob,
): Promise<string> {
  const safeName = fileName.replace(/[\\/:*?"<>|]/g, '_').trim() || 'download.bin';
  const fileHandle = await dir.getFileHandle(safeName, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(blob);
  await writable.close();
  return `${dir.name}/${safeName}`;
}

export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function isLocalEndpoint(urlStr: string): boolean {
  try {
    const u = new URL(normalizeBaseUrl(urlStr));
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  } catch {
    return false;
  }
}

function isAsciiHeaderSafe(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}

function authHeaders(apiKey?: string, includeJson = false): Record<string, string> {
  const h: Record<string, string> = {};
  if (includeJson) h['Content-Type'] = 'application/json';
  const trimmed = apiKey?.trim();
  // HTTP headers only support ASCII/ISO-8859-1; Unicode/Hebrew keys are sent safely via ?key=
  if (trimmed && isAsciiHeaderSafe(trimmed)) {
    h['X-API-Key'] = trimmed;
  }
  return h;
}

function withAuthQuery(url: string, apiKey?: string): string {
  const trimmed = apiKey?.trim();
  if (!trimmed) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}key=${encodeURIComponent(trimmed)}`;
}

export const DEFAULT_CLOUD_ENDPOINT = 'https://format-factory-helper.onrender.com';
export const DEFAULT_LOCAL_ENDPOINT = 'http://127.0.0.1:8787';

export async function checkHelperHealth(baseUrl: string): Promise<HelperHealth> {
  const clean = normalizeBaseUrl(baseUrl);
  if (!clean) return { online: false };
  const ctrl = new AbortController();
  const timeoutMs = isLocalEndpoint(clean) ? 2500 : 65000;
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${clean}/health`, {
      method: 'GET',
      signal: ctrl.signal,
    });
    if (!res.ok) return { online: false };
    const data = await res.json();
    return {
      online: Boolean(data?.ok),
      remote: Boolean(data?.remote) || !isLocalEndpoint(clean),
      authRequired: Boolean(data?.authRequired),
      version: data?.version,
      ytdlp: data?.ytdlp ?? null,
      ffmpeg: Boolean(data?.ffmpeg),
      jsRuntime: data?.jsRuntime ?? null,
      cookiesConfigured: Boolean(data?.cookiesConfigured),
      defaultDir: data?.defaultDir ?? '',
    };
  } catch {
    return { online: false };
  } finally {
    window.clearTimeout(timer);
  }
}

export async function pickHelperFolder(
  baseUrl: string,
  initialDir: string,
  apiKey?: string,
): Promise<string | null> {
  const clean = normalizeBaseUrl(baseUrl);
  const res = await fetch(withAuthQuery(`${clean}/pick-folder`, apiKey), {
    method: 'POST',
    headers: authHeaders(apiKey, true),
    body: JSON.stringify({ initialDir }),
  });
  if (!res.ok) return null;
  const data = await res.json();
  return data?.path || null;
}

export interface HelperDownloadRequest {
  url: string;
  mode: DownloadMediaMode;
  audioFormat: AudioFormatId;
  audioQuality: string;
  videoQuality: VideoQualityOption;
  videoFormat: VideoFormatOption;
  saveDir: string;
  allowPlaylist: boolean;
}

export async function startHelperDownload(
  baseUrl: string,
  req: HelperDownloadRequest,
  apiKey?: string,
): Promise<string> {
  const clean = normalizeBaseUrl(baseUrl);
  const res = await fetch(withAuthQuery(`${clean}/download`, apiKey), {
    method: 'POST',
    headers: authHeaders(apiKey, true),
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `HTTP ${res.status}`);
  }
  const data = await res.json();
  if (!data?.jobId) throw new Error('Helper did not return jobId');
  return data.jobId as string;
}

export async function pollHelperJob(
  baseUrl: string,
  jobId: string,
  apiKey?: string,
): Promise<HelperJobSnapshot> {
  const clean = normalizeBaseUrl(baseUrl);
  const res = await fetch(withAuthQuery(`${clean}/status/${encodeURIComponent(jobId)}`, apiKey), {
    headers: authHeaders(apiKey),
  });
  if (!res.ok) throw new Error(`Status check failed (${res.status})`);
  return (await res.json()) as HelperJobSnapshot;
}

export async function cancelHelperJob(
  baseUrl: string,
  jobId: string,
  apiKey?: string,
): Promise<void> {
  const clean = normalizeBaseUrl(baseUrl);
  await fetch(withAuthQuery(`${clean}/cancel/${encodeURIComponent(jobId)}`, apiKey), {
    method: 'POST',
    headers: authHeaders(apiKey),
  }).catch(() => {});
}

export function getHelperFileUrl(
  baseUrl: string,
  jobId: string,
  apiKey?: string,
): string {
  const base = `${normalizeBaseUrl(baseUrl)}/file/${encodeURIComponent(jobId)}`;
  return apiKey?.trim() ? `${base}?key=${encodeURIComponent(apiKey.trim())}` : base;
}

export async function fetchHelperFileBlob(
  baseUrl: string,
  jobId: string,
  apiKey?: string,
): Promise<Blob> {
  const url = getHelperFileUrl(baseUrl, jobId, apiKey);
  const res = await fetch(url, { headers: authHeaders(apiKey) });
  if (!res.ok) throw new Error(`Failed to fetch downloaded file (HTTP ${res.status})`);
  return await res.blob();
}

const DIRECT_MEDIA_EXTS = new Set([
  'mp3',
  'wav',
  'm4a',
  'aac',
  'flac',
  'ogg',
  'opus',
  'wma',
  'aiff',
  'mp4',
  'webm',
  'mkv',
  'mov',
  'avi',
  'ogv',
]);

export function parseBatchUrls(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const seen = new Set<string>();
  const valid: string[] = [];

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        const href = parsed.href;
        if (!seen.has(href)) {
          seen.add(href);
          valid.push(href);
        }
      }
    } catch {
      // ignore invalid lines
    }
  }
  return valid;
}

export function detectPlatform(urlStr: string): {
  label: string;
  color: string;
  isDirectMedia: boolean;
  requiresServer: boolean;
} {
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase();
    const ext = getFileExtension(u.pathname);

    if (host.includes('youtube.com') || host.includes('youtu.be')) {
      return { label: 'YouTube', color: '#dc2626', isDirectMedia: false, requiresServer: true };
    }
    if (host.includes('tiktok.com')) {
      return { label: 'TikTok', color: '#0f172a', isDirectMedia: false, requiresServer: true };
    }
    if (host.includes('instagram.com')) {
      return { label: 'Instagram', color: '#db2777', isDirectMedia: false, requiresServer: true };
    }
    if (host.includes('vimeo.com')) {
      return { label: 'Vimeo', color: '#0284c7', isDirectMedia: false, requiresServer: true };
    }
    if (host.includes('soundcloud.com')) {
      return { label: 'SoundCloud', color: '#ea580c', isDirectMedia: false, requiresServer: true };
    }
    if (host.includes('twitter.com') || host.includes('x.com')) {
      return { label: 'X / Twitter', color: '#334155', isDirectMedia: false, requiresServer: true };
    }
    if (host.includes('facebook.com') || host.includes('fb.watch')) {
      return { label: 'Facebook', color: '#2563eb', isDirectMedia: false, requiresServer: true };
    }
    if (host.includes('twitch.tv')) {
      return { label: 'Twitch', color: '#7c3aed', isDirectMedia: false, requiresServer: true };
    }
    if (DIRECT_MEDIA_EXTS.has(ext)) {
      return {
        label: `Direct ${ext.toUpperCase()}`,
        color: '#059669',
        isDirectMedia: true,
        requiresServer: false,
      };
    }
    return {
      label: host.replace(/^www\./, ''),
      color: '#4f46e5',
      isDirectMedia: false,
      requiresServer: false,
    };
  } catch {
    return { label: 'URL', color: '#64748b', isDirectMedia: false, requiresServer: false };
  }
}

export async function downloadDirectUrlInBrowser(
  urlStr: string,
  mode: DownloadMediaMode,
  audioFormat: AudioFormatId,
  audioBitrate: string,
  signal: AbortSignal,
  onProgress: (pct: number, stage: 'downloading' | 'processing') => void,
): Promise<{ blob: Blob; url: string; fileName: string; size: number }> {
  const res = await fetch(urlStr, { signal });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} (${res.statusText})`);
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('text/html')) {
    throw new Error('NEEDS_HELPER');
  }

  const total = Number(res.headers.get('content-length') || '0');
  let rawBlob: Blob;

  if (res.body && total > 0) {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.length;
        const pct = Math.min(90, Math.round((received / total) * (mode === 'audio' ? 60 : 95)));
        onProgress(pct, 'downloading');
      }
    }
    const merged = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    rawBlob = new Blob([merged.buffer], { type: contentType || 'application/octet-stream' });
  } else {
    onProgress(35, 'downloading');
    rawBlob = await res.blob();
    onProgress(mode === 'audio' ? 60 : 95, 'downloading');
  }

  const u = new URL(urlStr);
  const pathSeg = decodeURIComponent(u.pathname.split('/').pop() || 'media');
  const cleanBase = pathSeg.replace(/[\\/:*?"<>|]/g, '_') || 'media';
  const ext = getFileExtension(cleanBase);

  // If audio mode requested and source isn't already the requested audio format, transcode via FFmpeg WASM
  if (mode === 'audio' && ext !== audioFormat) {
    onProgress(65, 'processing');
    const tempFile = new File([rawBlob], ext ? cleanBase : `${cleanBase}.mp4`, {
      type: rawBlob.type || 'video/mp4',
    });
    const converted = await ffmpegEngine.convertAudio(
      tempFile,
      {
        format: audioFormat,
        bitrate: audioBitrate,
        sampleRate: 'original',
        channels: 'original',
        volume: 100,
        normalize: false,
      },
      (p) => onProgress(65 + Math.round(p * 0.34), 'processing'),
    );
    return converted;
  }

  const finalName = ext ? cleanBase : `${cleanBase}.${mode === 'audio' ? audioFormat : 'mp4'}`;
  const objUrl = URL.createObjectURL(rawBlob);
  onProgress(100, 'downloading');
  return {
    blob: rawBlob,
    url: objUrl,
    fileName: finalName,
    size: rawBlob.size,
  };
}
