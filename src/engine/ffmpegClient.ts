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
  trackDurations?: (number | null)[];
}

export interface ConversionResult {
  blob: Blob;
  url: string;
  fileName: string;
  size: number;
}

const CORE_VERSION = '0.12.10';

function getCoreBases(): string[] {
  const bases: string[] = [];
  if (typeof window !== 'undefined') {
    try {
      const localBase = new URL('./ffmpeg', window.location.href).href.replace(/\/+$/, '');
      bases.push(localBase);
    } catch {
      // ignore invalid location
    }
  }
  bases.push(
    `https://cdn.jsdelivr.net/npm/@ffmpeg/core@${CORE_VERSION}/dist/esm`,
    `https://unpkg.com/@ffmpeg/core@${CORE_VERSION}/dist/esm`,
  );
  return bases;
}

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
      for (const base of getCoreBases()) {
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

  private async execWithRecovery(ffmpeg: FFmpeg, args: string[]): Promise<number> {
    try {
      const code = await ffmpeg.exec(args);
      if (code !== 0) {
        const joined = this.lastLogs.slice(-6).join(' ');
        if (/RuntimeError|memory access out of bounds|Aborted\(/i.test(joined)) {
          // A fatal abort can leave the Emscripten heap unhealthy for future runs
          this.abortAndReset();
        }
      }
      return code;
    } catch (err) {
      // Fatal WASM RuntimeError / terminated worker — reset engine so future jobs succeed
      this.abortAndReset();
      throw err;
    }
  }

  private buildCodecArgs(
    format: AudioFormatId,
    bitrate: string,
    sampleRate: string,
    channels: 'original' | '1' | '2',
  ): string[] {
    const spec = FORMAT_MAP[format];
    const args: string[] = ['-c:a', spec.codec];

    // FFmpeg's built-in native Opus encoder avoids libopus WASM memory crashes
    // and strictly requires 48000 Hz + -strict -2
    if (format === 'opus') {
      args.push('-strict', '-2');
    }

    if (!spec.lossless && bitrate) {
      args.push('-b:a', bitrate);
    }

    if (format === 'opus') {
      args.push('-ar', '48000');
    } else if (format === 'ac3') {
      // AC3 strictly supports 32000, 44100, or 48000 Hz
      const validAc3Rates = new Set(['32000', '44100', '48000']);
      if (sampleRate !== 'original') {
        args.push('-ar', validAc3Rates.has(sampleRate) ? sampleRate : '44100');
      }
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

      let exitCode = await this.execWithRecovery(ffmpeg, args);

      // If AC3 failed because the source file itself had an unsupported sample rate (e.g. 22050 Hz)
      if (
        exitCode !== 0 &&
        settings.format === 'ac3' &&
        settings.sampleRate === 'original' &&
        this.lastLogs.some((l) => /Specified sample rate .* is not supported/i.test(l))
      ) {
        const freshFfmpeg = await this.ensureLoaded();
        await freshFfmpeg.writeFile(inName, await fetchFile(file));
        const retryArgs = args.slice(0, -2).concat(['-ar', '44100', '-y', outName]);
        this.lastLogs = [];
        exitCode = await this.execWithRecovery(freshFfmpeg, retryArgs);
      }

      if (exitCode !== 0) {
        const tail = this.lastLogs.slice(-5).join(' | ');
        throw new Error(`FFmpeg conversion failed (code ${exitCode}): ${tail}`);
      }

      const activeFfmpeg = this.ffmpeg ?? ffmpeg;
      const data = await activeFfmpeg.readFile(outName);
      const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new TextEncoder().encode(data);
      const blob = new Blob([bytes.buffer], { type: spec.mime });
      const url = URL.createObjectURL(blob);
      const fileName = `${stripExtension(file.name)}.${spec.ext}`;
      onProgress?.(100);

      return { blob, url, fileName, size: blob.size };
    } finally {
      this.progressHandler = null;
      const activeFfmpeg = this.ffmpeg;
      if (activeFfmpeg) {
        await this.safeDelete(activeFfmpeg, inName);
        await this.safeDelete(activeFfmpeg, outName);
      }
    }
  }

  async createPreviewUrl(input: Blob | File, fileName: string): Promise<string> {
    const ffmpeg = await this.ensureLoaded();
    const inExt = getFileExtension(fileName) || 'bin';
    const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const inName = `prev_in_${uid}.${inExt}`;
    const outName = `prev_out_${uid}.mp3`;
    this.lastLogs = [];

    try {
      await ffmpeg.writeFile(inName, await fetchFile(input));
      const exitCode = await this.execWithRecovery(ffmpeg, [
        '-i',
        inName,
        '-vn',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '128k',
        '-ar',
        '44100',
        '-y',
        outName,
      ]);
      if (exitCode !== 0) {
        const tail = this.lastLogs.slice(-4).join(' | ');
        throw new Error(`Preview transcode failed: ${tail}`);
      }
      const activeFfmpeg = this.ffmpeg ?? ffmpeg;
      const data = await activeFfmpeg.readFile(outName);
      const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new TextEncoder().encode(data);
      const blob = new Blob([bytes.buffer], { type: 'audio/mpeg' });
      return URL.createObjectURL(blob);
    } finally {
      const activeFfmpeg = this.ffmpeg;
      if (activeFfmpeg) {
        await this.safeDelete(activeFfmpeg, inName);
        await this.safeDelete(activeFfmpeg, outName);
      }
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

      const exitCode = await this.execWithRecovery(ffmpeg, args);
      if (exitCode !== 0) {
        const tail = this.lastLogs.slice(-5).join(' | ');
        throw new Error(`FFmpeg cut failed (code ${exitCode}): ${tail}`);
      }

      const activeFfmpeg = this.ffmpeg ?? ffmpeg;
      const data = await activeFfmpeg.readFile(outName);
      const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new TextEncoder().encode(data);
      const blob = new Blob([bytes.buffer], { type: spec.mime });
      const url = URL.createObjectURL(blob);
      const fileName = `${stripExtension(file.name)}_cut.${spec.ext}`;
      onProgress?.(100);

      return { blob, url, fileName, size: blob.size };
    } finally {
      this.progressHandler = null;
      const activeFfmpeg = this.ffmpeg;
      if (activeFfmpeg) {
        await this.safeDelete(activeFfmpeg, inName);
        await this.safeDelete(activeFfmpeg, outName);
      }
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

      let effectiveCrossfade = settings.crossfadeSeconds;
      if (settings.mode === 'crossfade' && settings.trackDurations?.length) {
        const knownDurs = settings.trackDurations.filter(
          (d): d is number => typeof d === 'number' && Number.isFinite(d) && d > 0,
        );
        if (knownDurs.length > 0) {
          const minDur = Math.min(...knownDurs);
          // Clamp crossfade strictly below half of the shortest track so acrossfade never outputs empty audio
          const maxSafe = Math.max(0, Math.min(settings.crossfadeSeconds, minDur * 0.45));
          effectiveCrossfade = maxSafe >= 0.1 ? Number(maxSafe.toFixed(2)) : 0;
        }
      }

      if (settings.mode === 'crossfade' && effectiveCrossfade > 0) {
        const d = effectiveCrossfade.toFixed(2);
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

      const exitCode = await this.execWithRecovery(ffmpeg, args);
      if (exitCode !== 0) {
        const tail = this.lastLogs.slice(-5).join(' | ');
        throw new Error(`FFmpeg join failed (code ${exitCode}): ${tail}`);
      }

      const activeFfmpeg = this.ffmpeg ?? ffmpeg;
      const data = await activeFfmpeg.readFile(outName);
      const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new TextEncoder().encode(data);
      if (bytes.byteLength < 1024) {
        throw new Error(
          'Merged output was empty — one of the tracks may be too short for the selected crossfade duration.',
        );
      }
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
      const activeFfmpeg = this.ffmpeg;
      if (activeFfmpeg) {
        for (const name of inNames) {
          await this.safeDelete(activeFfmpeg, name);
        }
        await this.safeDelete(activeFfmpeg, outName);
      }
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
