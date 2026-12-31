import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile, toBlobURL } from '@ffmpeg/util';
import {
  AudioFormatId,
  FORMAT_MAP,
  VIDEO_FORMAT_MAP,
  VideoFormatId,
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
  speed?: number; // 0.5..2.0 (1 = normal)
  pitchSemitones?: number; // -6..+6 (0 = normal)
  trimSilence?: boolean;
  whatsappVoice?: boolean; // outputs .ogg with Opus mono 48kHz 48k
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

export type VideoResolutionOption = 'original' | '1080' | '720' | '480' | '360';
export type VideoQualityLevel = 'high' | 'balanced' | 'compact' | 'target-mb';

export interface VideoConvertSettings {
  format: VideoFormatId;
  resolution: VideoResolutionOption;
  qualityLevel: VideoQualityLevel;
  targetSizeMb: number; // used when qualityLevel === 'target-mb'
  rotate: 0 | 90 | 180 | 270;
  mute: boolean;
  trimEnabled: boolean;
  trimStart: number; // seconds
  trimEnd: number; // seconds (0 = until end)
  gifFps: number; // 8 | 10 | 12 | 15
  gifWidth: number; // 320 | 480 | 640
  sourceDuration?: number | null;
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

/** Build a chain of valid atempo filters (each step strictly in [0.5, 2.0]). */
function buildAtempoFilters(factor: number): string[] {
  const clamped = Math.max(0.25, Math.min(4.0, factor));
  const filters: string[] = [];
  let rem = clamped;
  while (rem > 2.0) {
    filters.push('atempo=2.0');
    rem /= 2.0;
  }
  while (rem < 0.5) {
    filters.push('atempo=0.5');
    rem /= 0.5;
  }
  if (Math.abs(rem - 1.0) > 0.005) {
    filters.push(`atempo=${rem.toFixed(4)}`);
  }
  return filters;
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
        if (this.progressHandler && Number.isFinite(progress)) {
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
          this.abortAndReset();
        }
      }
      return code;
    } catch (err) {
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

    // Native FFmpeg Opus encoder avoids libopus WASM memory crashes & strictly requires 48000 Hz + -strict -2
    if (format === 'opus') {
      args.push('-strict', '-2');
    }

    if (!spec.lossless && bitrate) {
      args.push('-b:a', bitrate);
    }

    if (format === 'opus') {
      args.push('-ar', '48000');
    } else if (format === 'ac3') {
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

    if (format === 'm4r') {
      args.push('-f', 'ipod', '-movflags', '+faststart');
    } else if (format === 'm4a' || format === 'alac') {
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
    const outExt = settings.whatsappVoice ? 'ogg' : spec.ext;
    const outName = `out_${uid}.${outExt}`;

    this.lastLogs = [];
    this.progressHandler = onProgress ?? null;

    try {
      await ffmpeg.writeFile(inName, await fetchFile(file));

      const args: string[] = ['-i', inName, '-vn'];

      // iPhone M4R ringtones are capped at 40 seconds
      if (settings.format === 'm4r') {
        args.push('-t', '40');
      }

      const filters: string[] = [];

      // Optional auto-trim leading and trailing silence
      if (settings.trimSilence) {
        filters.push(
          'silenceremove=start_periods=1:start_duration=0.1:start_threshold=-45dB:detection=peak',
          'areverse',
          'silenceremove=start_periods=1:start_duration=0.1:start_threshold=-45dB:detection=peak',
          'areverse',
        );
      }

      // Optional Pitch Shift (semitones) & Speed adjustment
      const speed = settings.speed ?? 1;
      const pitchSt = settings.pitchSemitones ?? 0;
      if (pitchSt !== 0) {
        const pitchRatio = Math.pow(2, pitchSt / 12);
        const workRate = settings.format === 'opus' || settings.whatsappVoice ? 48000 : 44100;
        filters.push(
          `aresample=${workRate}`,
          `asetrate=${Math.round(workRate * pitchRatio)}`,
          `aresample=${workRate}`,
        );
        // Compensate tempo for pitch shift, combined with requested playback speed
        filters.push(...buildAtempoFilters(speed / pitchRatio));
      } else if (Math.abs(speed - 1) > 0.01) {
        filters.push(...buildAtempoFilters(speed));
      }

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

      if (settings.whatsappVoice) {
        // WhatsApp native voice message format: OGG/Opus mono 48kHz 48kbps
        args.push('-c:a', 'opus', '-strict', '-2', '-b:a', '48k', '-ar', '48000', '-ac', '1');
      } else {
        args.push(
          ...this.buildCodecArgs(
            settings.format,
            settings.bitrate,
            settings.sampleRate,
            settings.channels,
          ),
        );
      }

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

      // If AC3 failed because source itself had an unsupported sample rate (e.g. 22050 Hz)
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
      const mime = settings.whatsappVoice ? 'audio/ogg; codecs=opus' : spec.mime;
      const blob = new Blob([bytes.buffer], { type: mime });
      const url = URL.createObjectURL(blob);
      const suffix =
        settings.whatsappVoice
          ? '_whatsapp'
          : settings.format === 'alac'
            ? '_alac'
            : '';
      const fileName = `${stripExtension(file.name)}${suffix}.${outExt}`;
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

    const rawDuration = Math.max(0.1, settings.endTime - settings.startTime);
    const duration = settings.format === 'm4r' ? Math.min(40, rawDuration) : rawDuration;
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
      const suffix = settings.format === 'm4r' ? '_ringtone' : '_cut';
      const fileName = `${stripExtension(file.name)}${suffix}.${spec.ext}`;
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

  async convertVideo(
    file: File,
    settings: VideoConvertSettings,
    onProgress?: (pct: number) => void,
  ): Promise<ConversionResult> {
    const ffmpeg = await this.ensureLoaded();
    const spec = VIDEO_FORMAT_MAP[settings.format];
    const inExt = getFileExtension(file.name) || 'mp4';
    const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const inName = `vin_${uid}.${inExt}`;
    const outName = `vout_${uid}.${spec.ext}`;

    this.lastLogs = [];
    this.progressHandler = onProgress ?? null;

    try {
      await ffmpeg.writeFile(inName, await fetchFile(file));

      const args: string[] = [];

      // Fast input seek if trim enabled
      let effectiveDur = settings.sourceDuration ?? 0;
      if (settings.trimEnabled) {
        const start = Math.max(0, settings.trimStart || 0);
        if (start > 0) {
          args.push('-ss', start.toFixed(2));
        }
        args.push('-i', inName);
        if (settings.trimEnd > start) {
          const clipDur = settings.trimEnd - start;
          args.push('-t', clipDur.toFixed(2));
          effectiveDur = clipDur;
        } else if (effectiveDur > start) {
          effectiveDur = effectiveDur - start;
        }
      } else {
        args.push('-i', inName);
      }

      // Build rotation + scale filters
      const baseVf: string[] = [];
      if (settings.rotate === 90) {
        baseVf.push('transpose=1');
      } else if (settings.rotate === 180) {
        baseVf.push('transpose=1', 'transpose=1');
      } else if (settings.rotate === 270) {
        baseVf.push('transpose=2');
      }

      if (settings.format === 'gif') {
        const fps = Math.max(5, Math.min(20, settings.gifFps || 12));
        const width = Math.max(160, Math.min(800, settings.gifWidth || 480));
        const pre = baseVf.length > 0 ? `${baseVf.join(',')},` : '';
        const gifFilter = `${pre}fps=${fps},scale=${width}:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`;
        args.push('-vf', gifFilter, '-an', '-loop', '0', '-y', outName);
      } else {
        if (settings.resolution !== 'original') {
          // Preserve aspect ratio, never upscale, force even width for H.264
          baseVf.push(`scale=-2:min(ih\\,${settings.resolution})`);
        } else {
          // Guarantee even width & height so yuv420p/libx264 never fails on odd-dimension videos
          baseVf.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
        }
        args.push('-vf', baseVf.join(','));

        // Calculate target video bitrate if Target MB mode selected
        let targetVideoKbps: number | null = null;
        if (settings.qualityLevel === 'target-mb' && settings.targetSizeMb > 0) {
          const durSec = Math.max(1, effectiveDur || 30);
          const audioKbps = settings.mute ? 0 : 96;
          // Reserve ~8% container overhead
          const totalKbps = (settings.targetSizeMb * 8192 * 0.92) / durSec;
          targetVideoKbps = Math.max(180, Math.min(8000, Math.round(totalKbps - audioKbps)));
        }

        const crfMap: Record<VideoQualityLevel, string> = {
          high: '22',
          balanced: '26',
          compact: '31',
          'target-mb': '28',
        };

        if (settings.format === 'webm') {
          const webmBitrate =
            targetVideoKbps ??
            (settings.qualityLevel === 'high'
              ? 1800
              : settings.qualityLevel === 'compact'
                ? 600
                : 1100);
          args.push(
            '-c:v',
            'libvpx',
            '-b:v',
            `${webmBitrate}k`,
            '-deadline',
            'realtime',
            '-cpu-used',
            '5',
          );
          if (settings.mute) {
            args.push('-an');
          } else {
            args.push('-c:a', 'libvorbis', '-b:a', '128k');
          }
        } else if (settings.format === 'avi') {
          if (targetVideoKbps) {
            args.push('-c:v', 'mpeg4', '-b:v', `${targetVideoKbps}k`);
          } else {
            const qv =
              settings.qualityLevel === 'high'
                ? '3'
                : settings.qualityLevel === 'compact'
                  ? '9'
                  : '5';
            args.push('-c:v', 'mpeg4', '-q:v', qv);
          }
          if (settings.mute) {
            args.push('-an');
          } else {
            args.push('-c:a', 'libmp3lame', '-b:a', '128k');
          }
        } else {
          // mp4, mkv, mov -> H.264 + AAC
          args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p');
          if (targetVideoKbps) {
            args.push(
              '-b:v',
              `${targetVideoKbps}k`,
              '-maxrate',
              `${Math.round(targetVideoKbps * 1.25)}k`,
              '-bufsize',
              `${targetVideoKbps * 2}k`,
            );
          } else {
            args.push('-crf', crfMap[settings.qualityLevel]);
          }
          if (settings.mute) {
            args.push('-an');
          } else {
            args.push('-c:a', 'aac', '-b:a', targetVideoKbps ? '96k' : '128k');
          }
          if (settings.format === 'mp4' || settings.format === 'mov') {
            args.push('-movflags', '+faststart');
          }
        }

        args.push('-y', outName);
      }

      const exitCode = await this.execWithRecovery(ffmpeg, args);
      if (exitCode !== 0) {
        const tail = this.lastLogs.slice(-5).join(' | ');
        throw new Error(`FFmpeg video conversion failed (code ${exitCode}): ${tail}`);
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

  async extractVideoFrame(
    file: File,
    timestampSec: number,
    format: 'png' | 'jpg' = 'png',
  ): Promise<ConversionResult> {
    const ffmpeg = await this.ensureLoaded();
    const inExt = getFileExtension(file.name) || 'mp4';
    const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const inName = `frm_in_${uid}.${inExt}`;
    const outName = `frm_out_${uid}.${format}`;
    this.lastLogs = [];

    try {
      await ffmpeg.writeFile(inName, await fetchFile(file));
      const ts = Math.max(0, timestampSec || 0);
      const args = [
        '-ss',
        ts.toFixed(2),
        '-i',
        inName,
        '-frames:v',
        '1',
        ...(format === 'jpg' ? ['-q:v', '2'] : []),
        '-y',
        outName,
      ];
      const exitCode = await this.execWithRecovery(ffmpeg, args);
      if (exitCode !== 0) {
        const tail = this.lastLogs.slice(-5).join(' | ');
        throw new Error(`Frame extraction failed (code ${exitCode}): ${tail}`);
      }
      const activeFfmpeg = this.ffmpeg ?? ffmpeg;
      const data = await activeFfmpeg.readFile(outName);
      const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new TextEncoder().encode(data);
      const mime = format === 'jpg' ? 'image/jpeg' : 'image/png';
      const blob = new Blob([bytes.buffer], { type: mime });
      const url = URL.createObjectURL(blob);
      const fileName = `${stripExtension(file.name)}_frame_${Math.round(ts)}s.${format}`;
      return { blob, url, fileName, size: blob.size };
    } finally {
      const activeFfmpeg = this.ffmpeg;
      if (activeFfmpeg) {
        await this.safeDelete(activeFfmpeg, inName);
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
