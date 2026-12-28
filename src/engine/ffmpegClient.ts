import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile, toBlobURL } from '@ffmpeg/util';
import {
  AudioFormatId,
  FORMAT_MAP,
  getFileExtension,
  stripExtension,
} from './formats';

export type EngineStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface ConversionSettings {
  format: AudioFormatId;
  bitrate: string;
  sampleRate: string; // 'original' | '48000' | '44100' | '22050'
  channels: 'original' | '1' | '2';
  volume: number; // 50..200 (%)
  normalize: boolean;
  metadata?: {
    title?: string;
    artist?: string;
    album?: string;
  };
}

export interface CutSettings {
  format: AudioFormatId;
  bitrate: string;
  startTime: number;
  endTime: number;
  fadeIn: number; // seconds
  fadeOut: number; // seconds
}

export type JoinMode = 'seamless' | 'gap' | 'crossfade';

export interface JoinSettings {
  format: AudioFormatId;
  bitrate: string;
  outputName: string;
  mode: JoinMode;
  gapSeconds: number;
  crossfadeSeconds: number;
}

export interface ConversionResult {
  blob: Blob;
  url: string;
  fileName: string;
  size: number;
}

const CORE_VERSION = '0.12.6';
const CDN_BASES = [
  `https://cdn.jsdelivr.net/npm/@ffmpeg/core@${CORE_VERSION}/dist/esm`,
  `https://unpkg.com/@ffmpeg/core@${CORE_VERSION}/dist/esm`,
];

class FFmpegEngine {
  private ffmpeg: FFmpeg | null = null;
  private status: EngineStatus = 'idle';
  private loadPromise: Promise<void> | null = null;
  private statusListeners = new Set<(status: EngineStatus, message?: string) => void>();
  private progressHandler: ((pct: number) => void) | null = null;
  private lastLogs: string[] = [];

  getStatus(): EngineStatus {
    return this.status;
  }

  onStatusChange(cb: (status: EngineStatus, message?: string) => void): () => void {
    this.statusListeners.add(cb);
    cb(this.status);
    return () => {
      this.statusListeners.delete(cb);
    };
  }

  private setStatus(next: EngineStatus, message?: string) {
    this.status = next;
    this.statusListeners.forEach((cb) => cb(next, message));
  }

  async ensureLoaded(): Promise<FFmpeg> {
    if (this.status === 'ready' && this.ffmpeg) {
      return this.ffmpeg;
    }
    if (this.loadPromise) {
      await this.loadPromise;
      if (this.ffmpeg) return this.ffmpeg;
    }

    this.setStatus('loading');
    this.loadPromise = (async () => {
      const instance = new FFmpeg();
      instance.on('progress', ({ progress }) => {
        if (this.progressHandler) {
          const pct = Math.max(0, Math.min(100, Math.round(progress * 100)));
          this.progressHandler(pct);
        }
      });
      instance.on('log', ({ message }) => {
        this.lastLogs.push(message);
        if (this.lastLogs.length > 40) this.lastLogs.shift();
      });

      let lastErr: unknown = null;
      for (const base of CDN_BASES) {
        try {
          const coreURL = await toBlobURL(`${base}/ffmpeg-core.js`, 'text/javascript');
          const wasmURL = await toBlobURL(`${base}/ffmpeg-core.wasm`, 'application/wasm');
          await instance.load({ coreURL, wasmURL });
          this.ffmpeg = instance;
          this.setStatus('ready');
          return;
        } catch (err) {
          lastErr = err;
        }
      }

      this.setStatus('error', String(lastErr ?? 'Failed to load FFmpeg WASM'));
      this.loadPromise = null;
      throw lastErr instanceof Error ? lastErr : new Error('Failed to load FFmpeg core');
    })();

    await this.loadPromise;
    return this.ffmpeg!;
  }

  abortAndReset() {
    if (this.ffmpeg) {
      try {
        this.ffmpeg.terminate();
      } catch {
        // ignore terminate error
      }
    }
    this.ffmpeg = null;
    this.loadPromise = null;
    this.progressHandler = null;
    this.setStatus('idle');
  }

  private buildCodecArgs(
    format: AudioFormatId,
    bitrate: string,
    sampleRate: string,
    channels: 'original' | '1' | '2',
  ): string[] {
    const spec = FORMAT_MAP[format];
    const args: string[] = ['-c:a', spec.codec];

    if (!spec.lossless && bitrate) {
      args.push('-b:a', bitrate);
    }

    // Opus strictly requires 8000, 12000, 16000, 24000, or 48000 Hz
    if (format === 'opus') {
      const validOpusRates = new Set(['8000', '12000', '16000', '24000', '48000']);
      const targetRate =
        sampleRate !== 'original' && validOpusRates.has(sampleRate) ? sampleRate : '48000';
      args.push('-ar', targetRate);
    } else if (sampleRate !== 'original') {
      args.push('-ar', sampleRate);
    }

    if (channels !== 'original') {
      args.push('-ac', channels);
    }

    if (format === 'm4a') {
      args.push('-movflags', '+faststart');
    }

    return args;
  }

  async convertAudio(
    file: File,
    settings: ConversionSettings,
    onProgress?: (pct: number) => void,
  ): Promise<ConversionResult> {
    const ffmpeg = await this.ensureLoaded();
    const spec = FORMAT_MAP[settings.format];
    const inExt = getFileExtension(file.name) || 'bin';
    const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const inName = `in_${uid}.${inExt}`;
    const outName = `out_${uid}.${spec.ext}`;

    this.lastLogs = [];
    this.progressHandler = onProgress ?? null;

    try {
      await ffmpeg.writeFile(inName, await fetchFile(file));

      const args: string[] = ['-i', inName, '-vn'];

      const filters: string[] = [];
      if (settings.volume !== 100) {
        const vol = Math.max(0.1, Math.min(3.0, settings.volume / 100));
        filters.push(`volume=${vol.toFixed(2)}`);
      }
      if (settings.normalize) {
        filters.push('loudnorm');
      }
      if (filters.length > 0) {
        args.push('-af', filters.join(','));
      }

      args.push(
        ...this.buildCodecArgs(
          settings.format,
          settings.bitrate,
          settings.sampleRate,
          settings.channels,
        ),
      );

      if (settings.metadata?.title?.trim()) {
        args.push('-metadata', `title=${settings.metadata.title.trim()}`);
      }
      if (settings.metadata?.artist?.trim()) {
        args.push('-metadata', `artist=${settings.metadata.artist.trim()}`);
      }
      if (settings.metadata?.album?.trim()) {
        args.push('-metadata', `album=${settings.metadata.album.trim()}`);
      }

      args.push('-y', outName);

      const exitCode = await ffmpeg.exec(args);
      if (exitCode !== 0) {
        const tail = this.lastLogs.slice(-5).join(' | ');
        throw new Error(`FFmpeg conversion failed (code ${exitCode}): ${tail}`);
      }

      const data = await ffmpeg.readFile(outName);
      const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new TextEncoder().encode(data);
      const blob = new Blob([bytes.buffer], { type: spec.mime });
      const url = URL.createObjectURL(blob);
      const fileName = `${stripExtension(file.name)}.${spec.ext}`;
      onProgress?.(100);

      return { blob, url, fileName, size: blob.size };
    } finally {
      this.progressHandler = null;
      await this.safeDelete(ffmpeg, inName);
      await this.safeDelete(ffmpeg, outName);
    }
  }

  async cutAudio(
    file: File,
    settings: CutSettings,
    onProgress?: (pct: number) => void,
  ): Promise<ConversionResult> {
    const ffmpeg = await this.ensureLoaded();
    const spec = FORMAT_MAP[settings.format];
    const inExt = getFileExtension(file.name) || 'bin';
    const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const inName = `cut_in_${uid}.${inExt}`;
    const outName = `cut_out_${uid}.${spec.ext}`;

    const duration = Math.max(0.1, settings.endTime - settings.startTime);
    this.lastLogs = [];
    this.progressHandler = onProgress ?? null;

    try {
      await ffmpeg.writeFile(inName, await fetchFile(file));

      const args: string[] = [
        '-i',
        inName,
        '-ss',
        settings.startTime.toFixed(3),
        '-t',
        duration.toFixed(3),
        '-vn',
      ];

      const filters: string[] = [];
      if (settings.fadeIn > 0) {
        const d = Math.min(settings.fadeIn, duration / 2);
        filters.push(`afade=t=in:st=0:d=${d.toFixed(2)}`);
      }
      if (settings.fadeOut > 0) {
        const d = Math.min(settings.fadeOut, duration / 2);
        const st = Math.max(0, duration - d);
        filters.push(`afade=t=out:st=${st.toFixed(2)}:d=${d.toFixed(2)}`);
      }
      if (filters.length > 0) {
        args.push('-af', filters.join(','));
      }

      args.push(...this.buildCodecArgs(settings.format, settings.bitrate, 'original', 'original'));
      args.push('-y', outName);

      const exitCode = await ffmpeg.exec(args);
      if (exitCode !== 0) {
        const tail = this.lastLogs.slice(-5).join(' | ');
        throw new Error(`FFmpeg cut failed (code ${exitCode}): ${tail}`);
      }

      const data = await ffmpeg.readFile(outName);
      const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new TextEncoder().encode(data);
      const blob = new Blob([bytes.buffer], { type: spec.mime });
      const url = URL.createObjectURL(blob);
      const fileName = `${stripExtension(file.name)}_cut.${spec.ext}`;
      onProgress?.(100);

      return { blob, url, fileName, size: blob.size };
    } finally {
      this.progressHandler = null;
      await this.safeDelete(ffmpeg, inName);
      await this.safeDelete(ffmpeg, outName);
    }
  }

  async joinAudios(
    files: File[],
    settings: JoinSettings,
    onProgress?: (pct: number) => void,
  ): Promise<ConversionResult> {
    if (files.length < 2) {
      throw new Error('At least 2 audio files are required to merge.');
    }

    const ffmpeg = await this.ensureLoaded();
    const spec = FORMAT_MAP[settings.format];
    const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const inNames: string[] = [];
    const outName = `join_out_${uid}.${spec.ext}`;
    const targetRate = settings.format === 'opus' ? 48000 : 44100;

    this.lastLogs = [];
    this.progressHandler = onProgress ?? null;

    try {
      const args: string[] = [];
      for (let i = 0; i < files.length; i++) {
        const ext = getFileExtension(files[i].name) || 'bin';
        const name = `join_${uid}_${i}.${ext}`;
        inNames.push(name);
        await ffmpeg.writeFile(name, await fetchFile(files[i]));
        args.push('-i', name);
      }

      const filterParts: string[] = [];
      for (let i = 0; i < files.length; i++) {
        filterParts.push(
          `[${i}:a]aresample=${targetRate},aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`,
        );
      }

      if (settings.mode === 'crossfade' && settings.crossfadeSeconds > 0) {
        const d = settings.crossfadeSeconds.toFixed(2);
        let prevLabel = 'a0';
        for (let i = 1; i < files.length; i++) {
          const outLabel = i === files.length - 1 ? 'out' : `cf${i}`;
          filterParts.push(
            `[${prevLabel}][a${i}]acrossfade=d=${d}:c1=tri:c2=tri[${outLabel}]`,
          );
          prevLabel = outLabel;
        }
      } else if (settings.mode === 'gap' && settings.gapSeconds > 0) {
        const gapDur = settings.gapSeconds.toFixed(2);
        const concatInputs: string[] = [];
        for (let i = 0; i < files.length; i++) {
          concatInputs.push(`[a${i}]`);
          if (i < files.length - 1) {
            filterParts.push(
              `anullsrc=r=${targetRate}:cl=stereo,atrim=duration=${gapDur}[sil${i}]`,
            );
            concatInputs.push(`[sil${i}]`);
          }
        }
        filterParts.push(
          `${concatInputs.join('')}concat=n=${concatInputs.length}:v=0:a=1[out]`,
        );
      } else {
        const labels = files.map((_, i) => `[a${i}]`).join('');
        filterParts.push(`${labels}concat=n=${files.length}:v=0:a=1[out]`);
      }

      args.push('-filter_complex', filterParts.join(';'));
      args.push('-map', '[out]');
      args.push(
        ...this.buildCodecArgs(settings.format, settings.bitrate, String(targetRate), '2'),
      );
      args.push('-y', outName);

      const exitCode = await ffmpeg.exec(args);
      if (exitCode !== 0) {
        const tail = this.lastLogs.slice(-5).join(' | ');
        throw new Error(`FFmpeg join failed (code ${exitCode}): ${tail}`);
      }

      const data = await ffmpeg.readFile(outName);
      const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new TextEncoder().encode(data);
      const blob = new Blob([bytes.buffer], { type: spec.mime });
      const url = URL.createObjectURL(blob);
      const safeBase = (settings.outputName.trim() || 'merged-audio').replace(
        /[\\/:*?"<>|]/g,
        '_',
      );
      const fileName = `${safeBase}.${spec.ext}`;
      onProgress?.(100);

      return { blob, url, fileName, size: blob.size };
    } finally {
      this.progressHandler = null;
      for (const name of inNames) {
        await this.safeDelete(ffmpeg, name);
      }
      await this.safeDelete(ffmpeg, outName);
    }
  }

  private async safeDelete(ffmpeg: FFmpeg, name: string) {
    try {
      await ffmpeg.deleteFile(name);
    } catch {
      // ignore if file wasn't created
    }
  }
}

export const ffmpegEngine = new FFmpegEngine();
