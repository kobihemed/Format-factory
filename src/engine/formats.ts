export type AudioFormatId =
  | 'mp3'
  | 'wav'
  | 'm4a'
  | 'flac'
  | 'ogg'
  | 'opus'
  | 'aiff'
  | 'ac3'
  | 'wma';

export type QualityPresetId = 'lossless' | 'high' | 'balanced' | 'compact' | 'voice';

export interface AudioFormatSpec {
  id: AudioFormatId;
  label: string;
  ext: string;
  mime: string;
  codec: string;
  lossless: boolean;
  browserPlayable: boolean;
  defaultBitrate: string;
  category: 'popular' | 'lossless' | 'extra';
  accentColor: string;
  descHe: string;
  descEn: string;
}

export const AUDIO_FORMATS: AudioFormatSpec[] = [
  {
    id: 'mp3',
    label: 'MP3',
    ext: 'mp3',
    mime: 'audio/mpeg',
    codec: 'libmp3lame',
    lossless: false,
    browserPlayable: true,
    defaultBitrate: '192k',
    category: 'popular',
    accentColor: '#ef4444',
    descHe: 'הפורמט הנפוץ ביותר, תאימות מלאה לכל מכשיר',
    descEn: 'Most universal format, plays everywhere',
  },
  {
    id: 'wav',
    label: 'WAV',
    ext: 'wav',
    mime: 'audio/wav',
    codec: 'pcm_s16le',
    lossless: true,
    browserPlayable: true,
    defaultBitrate: '',
    category: 'lossless',
    accentColor: '#2563eb',
    descHe: 'אודיו לא דחוס באיכות אולפן (PCM 16-bit)',
    descEn: 'Uncompressed studio-grade PCM audio',
  },
  {
    id: 'm4a',
    label: 'M4A / AAC',
    ext: 'm4a',
    mime: 'audio/mp4',
    codec: 'aac',
    lossless: false,
    browserPlayable: true,
    defaultBitrate: '192k',
    category: 'popular',
    accentColor: '#8b5cf6',
    descHe: 'איכות גבוהה יותר מ-MP3 באותו גודל (Apple/Web)',
    descEn: 'Better quality than MP3 at the same size',
  },
  {
    id: 'flac',
    label: 'FLAC',
    ext: 'flac',
    mime: 'audio/flac',
    codec: 'flac',
    lossless: true,
    browserPlayable: true,
    defaultBitrate: '',
    category: 'lossless',
    accentColor: '#059669',
    descHe: 'דחיסה ללא איבוד איכות (Lossless)',
    descEn: 'Lossless compression with zero quality loss',
  },
  {
    id: 'ogg',
    label: 'OGG',
    ext: 'ogg',
    mime: 'audio/ogg',
    codec: 'libvorbis',
    lossless: false,
    browserPlayable: true,
    defaultBitrate: '192k',
    category: 'popular',
    accentColor: '#ea580c',
    descHe: 'קוד פתוח, מעולה למשחקים ואינטרנט (Vorbis)',
    descEn: 'Open-source Vorbis, great for web & games',
  },
  {
    id: 'opus',
    label: 'OPUS',
    ext: 'opus',
    mime: 'audio/ogg; codecs=opus',
    codec: 'opus',
    lossless: false,
    browserPlayable: true,
    defaultBitrate: '128k',
    category: 'popular',
    accentColor: '#0891b2',
    descHe: 'דחיסה מודרנית מעולה לדיבור ומוזיקה במשקל קטן',
    descEn: 'Modern codec with top quality at low bitrates',
  },
  {
    id: 'aiff',
    label: 'AIFF',
    ext: 'aiff',
    mime: 'audio/aiff',
    codec: 'pcm_s16be',
    lossless: true,
    browserPlayable: false,
    defaultBitrate: '',
    category: 'lossless',
    accentColor: '#4f46e5',
    descHe: 'פורמט לא דחוס סטנדרטי ל-Mac ועריכת אודיו',
    descEn: 'Uncompressed Apple/studio PCM audio',
  },
  {
    id: 'ac3',
    label: 'AC3',
    ext: 'ac3',
    mime: 'audio/ac3',
    codec: 'ac3',
    lossless: false,
    browserPlayable: false,
    defaultBitrate: '256k',
    category: 'extra',
    accentColor: '#d97706',
    descHe: 'Dolby Digital — מתאים למערכות קולנוע ביתי',
    descEn: 'Dolby Digital format for home cinema',
  },
  {
    id: 'wma',
    label: 'WMA',
    ext: 'wma',
    mime: 'audio/x-ms-wma',
    codec: 'wmav2',
    lossless: false,
    browserPlayable: false,
    defaultBitrate: '192k',
    category: 'extra',
    accentColor: '#0284c7',
    descHe: 'פורמט Windows Media Audio קלאסי',
    descEn: 'Classic Windows Media Audio format',
  },
];

export const FORMAT_MAP: Record<AudioFormatId, AudioFormatSpec> = AUDIO_FORMATS.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<AudioFormatId, AudioFormatSpec>,
);

export interface QualityPreset {
  id: QualityPresetId;
  bitrate: string;
  sampleRate: string;
  labelHe: string;
  labelEn: string;
  hintHe: string;
  hintEn: string;
}

export const QUALITY_PRESETS: QualityPreset[] = [
  {
    id: 'high',
    bitrate: '320k',
    sampleRate: 'original',
    labelHe: 'איכות גבוהה',
    labelEn: 'High Quality',
    hintHe: '320 kbps',
    hintEn: '320 kbps',
  },
  {
    id: 'balanced',
    bitrate: '192k',
    sampleRate: 'original',
    labelHe: 'מאוזנת (מומלץ)',
    labelEn: 'Balanced',
    hintHe: '192 kbps',
    hintEn: '192 kbps',
  },
  {
    id: 'compact',
    bitrate: '128k',
    sampleRate: '44100',
    labelHe: 'קובץ קטן',
    labelEn: 'Compact',
    hintHe: '128 kbps',
    hintEn: '128 kbps',
  },
  {
    id: 'voice',
    bitrate: '64k',
    sampleRate: '22050',
    labelHe: 'דיבור / פודקאסט',
    labelEn: 'Voice / Podcast',
    hintHe: '64 kbps',
    hintEn: '64 kbps',
  },
];

export const BITRATE_OPTIONS = ['64k', '96k', '128k', '160k', '192k', '256k', '320k'];
export const SAMPLE_RATE_OPTIONS = [
  { value: 'original', labelHe: 'מקורי', labelEn: 'Original' },
  { value: '48000', labelHe: '48,000 Hz (וידאו / אולפן)', labelEn: '48,000 Hz (Studio)' },
  { value: '44100', labelHe: '44,100 Hz (CD סטנדרטי)', labelEn: '44,100 Hz (CD)' },
  { value: '22050', labelHe: '22,050 Hz (חיסכון במשקל)', labelEn: '22,050 Hz (Small)' },
];

const VIDEO_EXTS = new Set([
  'mp4',
  'mkv',
  'webm',
  'mov',
  'avi',
  'flv',
  'ogv',
  'wmv',
  'm4v',
  '3gp',
  'ts',
  'mts',
]);

export function getFileExtension(filename: string): string {
  const parts = filename.split('.');
  return parts.length > 1 ? parts[parts.length - 1].toLowerCase() : '';
}

export function stripExtension(filename: string): string {
  const idx = filename.lastIndexOf('.');
  return idx > 0 ? filename.slice(0, idx) : filename;
}

export function isVideoFile(file: File): boolean {
  if (file.type.startsWith('video/')) return true;
  return VIDEO_EXTS.has(getFileExtension(file.name));
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, exp);
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[exp]}`;
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const hrs = Math.floor(mins / 60);
  if (hrs > 0) {
    const remMins = mins % 60;
    return `${hrs}:${String(remMins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatTimePrecise(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00.0';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const tenths = Math.floor((seconds % 1) * 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

export function parseTimeInput(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(':');
  if (parts.length === 1) {
    const num = Number(parts[0]);
    return Number.isFinite(num) && num >= 0 ? num : null;
  }
  if (parts.length === 2) {
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    if (Number.isFinite(m) && Number.isFinite(s) && m >= 0 && s >= 0) {
      return m * 60 + s;
    }
  }
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const s = Number(parts[2]);
    if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s) && h >= 0 && m >= 0 && s >= 0) {
      return h * 3600 + m * 60 + s;
    }
  }
  return null;
}

export function probeMediaDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const el = document.createElement(isVideoFile(file) ? 'video' : 'audio');
    let settled = false;

    const finish = (dur: number | null) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      el.removeAttribute('src');
      el.load();
      resolve(dur);
    };

    const timer = window.setTimeout(() => finish(null), 4000);

    el.preload = 'metadata';
    el.onloadedmetadata = () => {
      window.clearTimeout(timer);
      finish(Number.isFinite(el.duration) && el.duration > 0 ? el.duration : null);
    };
    el.onerror = () => {
      window.clearTimeout(timer);
      finish(null);
    };
    el.src = url;
  });
}
