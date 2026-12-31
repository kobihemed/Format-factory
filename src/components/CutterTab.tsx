import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Download,
  Loader2,
  Pause,
  Play,
  Scissors,
  Upload,
  Music,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import { Lang, translations } from '../i18n/translations';
import {
  AUDIO_FORMATS,
  AudioFormatId,
  FORMAT_MAP,
  formatBytes,
  formatTimePrecise,
  parseTimeInput,
  probeMediaDuration,
} from '../engine/formats';
import { ConversionResult, ffmpegEngine } from '../engine/ffmpegClient';
import { extractWaveform } from '../engine/waveform';
import { triggerSingleDownload } from '../engine/zipExporter';

interface CutterTabProps {
  lang: Lang;
}

const CUTTER_FORMATS: AudioFormatId[] = ['mp3', 'm4r', 'wav', 'm4a', 'flac', 'alac', 'ogg', 'opus'];

export function CutterTab({ lang }: CutterTabProps) {
  const t = translations[lang];
  const fileInputRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const dragModeRef = useRef<'start' | 'end' | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const [duration, setDuration] = useState(0);
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const [decoding, setDecoding] = useState(false);

  const [startTime, setStartTime] = useState(0);
  const [endTime, setEndTime] = useState(0);
  const [startInput, setStartInput] = useState('00:00.0');
  const [endInput, setEndInput] = useState('00:00.0');
  const [playhead, setPlayhead] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  const [fadeIn, setFadeIn] = useState(0);
  const [fadeOut, setFadeOut] = useState(0);
  const [format, setFormat] = useState<AudioFormatId>('mp3');
  const [bitrate, setBitrate] = useState('192k');

  const [isCutting, setIsCutting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<ConversionResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [redrawTick, setRedrawTick] = useState(0);

  const sourceUrlRef = useRef<string | null>(null);
  const resultUrlRef = useRef<string | null>(null);
  sourceUrlRef.current = sourceUrl;
  resultUrlRef.current = result?.url ?? null;

  const stopPlayback = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
    }
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setIsPlaying(false);
  }, []);

  useEffect(() => {
    return () => {
      stopPlayback();
      if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
      if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current);
    };
  }, [stopPlayback]);

  useEffect(() => {
    const onResize = () => setRedrawTick((v) => v + 1);
    window.addEventListener('resize', onResize);
    const observer = new MutationObserver(() => setRedrawTick((v) => v + 1));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => {
      window.removeEventListener('resize', onResize);
      observer.disconnect();
    };
  }, []);

  const loadFile = async (nextFile: File) => {
    stopPlayback();
    if (audioRef.current) {
      audioRef.current.removeAttribute('src');
      audioRef.current = null;
    }
    if (sourceUrl) URL.revokeObjectURL(sourceUrl);
    if (result?.url) URL.revokeObjectURL(result.url);

    let url = URL.createObjectURL(nextFile);
    setFile(nextFile);
    setSourceUrl(url);
    setResult(null);
    setError(null);
    setPeaks(null);
    setDecoding(true);

    let wave = await extractWaveform(nextFile, 160);
    let dur = wave?.duration ?? 0;

    if (!wave && nextFile.size <= 150 * 1024 * 1024) {
      try {
        const previewUrl = await ffmpegEngine.createPreviewUrl(nextFile, nextFile.name);
        const previewBlob = await fetch(previewUrl).then((r) => r.blob());
        const previewFile = new File([previewBlob], 'preview.mp3', { type: 'audio/mpeg' });
        const fallbackWave = await extractWaveform(previewFile, 160);
        URL.revokeObjectURL(url);
        url = previewUrl;
        setSourceUrl(previewUrl);
        if (fallbackWave) {
          wave = fallbackWave;
          dur = fallbackWave.duration;
        }
      } catch {
        // fallback to sliders
      }
    }

    if (!dur) {
      const probed = await probeMediaDuration(nextFile);
      dur = probed ?? 60;
    }

    setPeaks(wave?.peaks ?? null);
    setDuration(dur);
    setStartTime(0);
    setEndTime(dur);
    setStartInput(formatTimePrecise(0));
    setEndInput(formatTimePrecise(dur));
    setPlayhead(0);
    setDecoding(false);
  };

  // Draw waveform canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !peaks || duration <= 0) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    const w = rect.width;
    const h = rect.height;
    const styles = getComputedStyle(document.documentElement);
    const waveBase = styles.getPropertyValue('--wave-base').trim() || '#cbd5e1';
    const waveActive = styles.getPropertyValue('--wave-active').trim() || '#4f46e5';
    const waveRegion =
      styles.getPropertyValue('--wave-region').trim() || 'rgba(79,70,229,0.14)';

    ctx.clearRect(0, 0, w, h);

    const startX = (startTime / duration) * w;
    const endX = (endTime / duration) * w;

    // Selected region shading
    ctx.fillStyle = waveRegion;
    ctx.fillRect(startX, 0, Math.max(1, endX - startX), h);

    // Bars
    const barStep = w / peaks.length;
    const barWidth = Math.max(1.5, barStep * 0.65);
    const midY = h / 2;

    for (let i = 0; i < peaks.length; i++) {
      const x = i * barStep + (barStep - barWidth) / 2;
      const barH = Math.max(4, peaks[i] * (h * 0.82));
      const inSelection = x + barWidth >= startX && x <= endX;
      ctx.fillStyle = inSelection ? waveActive : waveBase;
      ctx.beginPath();
      ctx.roundRect(x, midY - barH / 2, barWidth, barH, 2);
      ctx.fill();
    }

    // Playhead
    if (playhead >= 0 && playhead <= duration) {
      const px = (playhead / duration) * w;
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();
    }
  }, [peaks, duration, startTime, endTime, playhead, redrawTick]);

  const updateStart = (val: number) => {
    const clamped = Math.max(0, Math.min(val, Math.max(0, endTime - 0.2)));
    setStartTime(clamped);
    setStartInput(formatTimePrecise(clamped));
    if (playhead < clamped) setPlayhead(clamped);
  };

  const updateEnd = (val: number) => {
    const clamped = Math.min(duration, Math.max(val, startTime + 0.2));
    setEndTime(clamped);
    setEndInput(formatTimePrecise(clamped));
    if (playhead > clamped) setPlayhead(clamped);
  };

  const pointerToTime = (clientX: number): number => {
    const canvas = canvasRef.current;
    if (!canvas || duration <= 0) return 0;
    const rect = canvas.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio * duration;
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (duration <= 0) return;
    const tPos = pointerToTime(e.clientX);
    const distStart = Math.abs(tPos - startTime);
    const distEnd = Math.abs(tPos - endTime);
    const threshold = duration * 0.04;

    if (distStart <= threshold && distStart <= distEnd) {
      dragModeRef.current = 'start';
      e.currentTarget.setPointerCapture(e.pointerId);
    } else if (distEnd <= threshold) {
      dragModeRef.current = 'end';
      e.currentTarget.setPointerCapture(e.pointerId);
    } else if (tPos >= startTime && tPos <= endTime) {
      setPlayhead(tPos);
      if (audioRef.current) {
        audioRef.current.currentTime = tPos;
      }
    } else if (distStart < distEnd) {
      updateStart(tPos);
    } else {
      updateEnd(tPos);
    }
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragModeRef.current) return;
    const tPos = pointerToTime(e.clientX);
    if (dragModeRef.current === 'start') {
      updateStart(tPos);
    } else {
      updateEnd(tPos);
    }
  };

  const handleCanvasPointerUp = () => {
    dragModeRef.current = null;
  };

  const togglePlaySelection = async () => {
    if (!sourceUrl) return;
    if (isPlaying) {
      stopPlayback();
      return;
    }

    if (!audioRef.current || audioRef.current.src !== sourceUrl) {
      audioRef.current = new Audio(sourceUrl);
    }

    const audio = audioRef.current;
    const startAt = playhead >= startTime && playhead < endTime - 0.1 ? playhead : startTime;
    try {
      audio.currentTime = startAt;
      await audio.play();
      setIsPlaying(true);
      setError(null);
    } catch {
      stopPlayback();
      setError(t.previewFailed);
      return;
    }

    const tick = () => {
      if (!audioRef.current) return;
      const cur = audioRef.current.currentTime;
      setPlayhead(cur);
      if (cur >= endTime || audioRef.current.paused || audioRef.current.ended) {
        stopPlayback();
        setPlayhead(startTime);
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  const handleCutExport = async () => {
    if (!file) return;
    stopPlayback();
    setIsCutting(true);
    setProgress(5);
    setError(null);
    if (result?.url) URL.revokeObjectURL(result.url);
    setResult(null);

    try {
      const out = await ffmpegEngine.cutAudio(
        file,
        {
          format,
          bitrate,
          startTime,
          endTime,
          fadeIn,
          fadeOut,
        },
        (pct) => setProgress(Math.max(5, pct)),
      );
      setResult(out);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsCutting(false);
    }
  };

  const selectionDuration = Math.max(0, endTime - startTime);
  const startPct = duration > 0 ? (startTime / duration) * 100 : 0;
  const endPct = duration > 0 ? (endTime / duration) * 100 : 100;
  const spec = FORMAT_MAP[format];

  return (
    <div className="space-y-6">
      <section className="ff-card rounded-2xl p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold">
              <Scissors className="h-4 w-4" style={{ color: 'var(--accent)' }} />
              {t.cutterTitle}
            </h2>
            <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
              {t.cutterDesc}
            </p>
          </div>

          {file && (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="ff-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5" />
              {t.changeFile}
            </button>
          )}
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="audio/*,video/*,.mp3,.wav,.flac,.m4a,.aac,.ogg,.opus,.wma,.mp4,.mkv,.webm,.mov"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) loadFile(f);
            e.target.value = '';
          }}
        />

        {!file ? (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDraggingFile(true);
            }}
            onDragLeave={() => setIsDraggingFile(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDraggingFile(false);
              const f = e.dataTransfer.files?.[0];
              if (f) loadFile(f);
            }}
            onClick={() => fileInputRef.current?.click()}
            className="flex min-h-[220px] cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-6 text-center transition"
            style={{
              borderColor: isDraggingFile ? 'var(--accent)' : 'var(--border-color)',
              background: isDraggingFile ? 'var(--accent-soft)' : 'var(--bg-subtle)',
            }}
          >
            <div
              className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl shadow-sm"
              style={{ background: 'var(--bg-card)', color: 'var(--accent)' }}
            >
              <Scissors className="h-7 w-7" />
            </div>
            <p className="text-base font-bold">{t.cutterDropTitle}</p>
            <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
              {t.cutterDropSub}
            </p>
          </div>
        ) : (
          <div className="space-y-5">
            {/* File header bar */}
            <div className="ff-subtle flex flex-wrap items-center justify-between gap-2 rounded-xl px-4 py-2.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <Music className="h-4 w-4 shrink-0" style={{ color: 'var(--accent)' }} />
                <span className="truncate text-sm font-bold">{file.name}</span>
                <span dir="ltr" className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  ({formatBytes(file.size)} • {formatTimePrecise(duration)})
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span style={{ color: 'var(--text-muted)' }}>{t.quickPresets}</span>
                <button
                  type="button"
                  onClick={() => {
                    updateStart(0);
                    updateEnd(Math.min(30, duration));
                  }}
                  className="ff-btn-secondary rounded-lg px-2 py-1 text-[11px] font-semibold cursor-pointer"
                >
                  {t.preset30s}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    updateStart(0);
                    updateEnd(Math.min(40, duration));
                    setFormat('m4r');
                  }}
                  className="ff-btn-secondary rounded-lg px-2 py-1 text-[11px] font-semibold cursor-pointer"
                >
                  📱 {t.preset40sIphone}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    updateStart(0);
                    updateEnd(Math.min(60, duration));
                  }}
                  className="ff-btn-secondary rounded-lg px-2 py-1 text-[11px] font-semibold cursor-pointer"
                >
                  {t.preset60s}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    updateStart(0);
                    updateEnd(duration);
                  }}
                  className="ff-btn-secondary rounded-lg px-2 py-1 text-[11px] font-semibold cursor-pointer"
                >
                  {t.presetFull}
                </button>
              </div>
            </div>

            {/* Interactive Waveform (Always LTR so timeline runs left-to-right) */}
            <div dir="ltr" className="space-y-2">
              {decoding ? (
                <div
                  className="flex h-36 items-center justify-center gap-2 rounded-2xl border text-xs font-semibold"
                  style={{
                    background: 'var(--bg-subtle)',
                    borderColor: 'var(--border-color)',
                    color: 'var(--text-muted)',
                  }}
                >
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t.decodingWave}
                </div>
              ) : peaks ? (
                <div
                  className="relative h-36 select-none overflow-hidden rounded-2xl border"
                  style={{
                    background: 'var(--bg-subtle)',
                    borderColor: 'var(--border-color)',
                  }}
                >
                  <canvas
                    ref={canvasRef}
                    onPointerDown={handleCanvasPointerDown}
                    onPointerMove={handleCanvasPointerMove}
                    onPointerUp={handleCanvasPointerUp}
                    onPointerCancel={handleCanvasPointerUp}
                    className="h-full w-full cursor-crosshair touch-none"
                  />
                  {/* Start Handle Visual */}
                  <div
                    className="pointer-events-none absolute top-0 bottom-0 w-1"
                    style={{
                      left: `calc(${startPct}% - ${startPct > 98 ? 4 : startPct < 2 ? 0 : 2}px)`,
                      background: 'var(--accent)',
                    }}
                  >
                    <div
                      className="absolute top-2 flex h-6 w-5 items-center justify-center rounded-md text-[9px] font-extrabold text-white shadow"
                      style={{
                        left: startPct < 4 ? '2px' : '-8px',
                        background: 'var(--accent)',
                      }}
                    >
                      A
                    </div>
                  </div>
                  {/* End Handle Visual */}
                  <div
                    className="pointer-events-none absolute top-0 bottom-0 w-1"
                    style={{
                      left: `calc(${endPct}% - ${endPct > 98 ? 4 : endPct < 2 ? 0 : 2}px)`,
                      background: 'var(--secondary-accent)',
                    }}
                  >
                    <div
                      className="absolute bottom-2 flex h-6 w-5 items-center justify-center rounded-md text-[9px] font-extrabold text-white shadow"
                      style={{
                        left: endPct > 96 ? '-22px' : '-8px',
                        background: 'var(--secondary-accent)',
                      }}
                    >
                      B
                    </div>
                  </div>
                </div>
              ) : (
                <div
                  className="rounded-xl border p-3 text-xs"
                  style={{
                    background: 'var(--warning-soft)',
                    borderColor: 'var(--border-color)',
                    color: 'var(--warning)',
                  }}
                >
                  {t.waveFallback}
                </div>
              )}

              {/* Sync Sliders */}
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <div className="mb-1 flex justify-between text-[11px] font-semibold">
                    <span>{t.startTime} (A)</span>
                    <span className="font-mono">{formatTimePrecise(startTime)}</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={duration}
                    step={0.1}
                    value={startTime}
                    onChange={(e) => updateStart(Number(e.target.value))}
                    className="w-full"
                  />
                </div>
                <div>
                  <div className="mb-1 flex justify-between text-[11px] font-semibold">
                    <span>{t.endTime} (B)</span>
                    <span className="font-mono">{formatTimePrecise(endTime)}</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={duration}
                    step={0.1}
                    value={endTime}
                    onChange={(e) => updateEnd(Number(e.target.value))}
                    className="w-full"
                  />
                </div>
              </div>
            </div>

            {/* Precise Time Inputs + Play Button */}
            <div className="grid gap-3 sm:grid-cols-4">
              <div>
                <label
                  className="mb-1 block text-xs font-semibold"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t.startTime}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={startInput}
                  onChange={(e) => setStartInput(e.target.value)}
                  onBlur={() => {
                    const parsed = parseTimeInput(startInput);
                    if (parsed !== null) updateStart(parsed);
                    else setStartInput(formatTimePrecise(startTime));
                  }}
                  className="ff-input w-full px-3 py-2 font-mono text-xs"
                />
              </div>
              <div>
                <label
                  className="mb-1 block text-xs font-semibold"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t.endTime}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={endInput}
                  onChange={(e) => setEndInput(e.target.value)}
                  onBlur={() => {
                    const parsed = parseTimeInput(endInput);
                    if (parsed !== null) updateEnd(parsed);
                    else setEndInput(formatTimePrecise(endTime));
                  }}
                  className="ff-input w-full px-3 py-2 font-mono text-xs"
                />
              </div>
              <div>
                <label
                  className="mb-1 block text-xs font-semibold"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t.selectionLen}
                </label>
                <div className="ff-subtle flex h-[34px] items-center justify-center rounded-xl font-mono text-xs font-bold">
                  {formatTimePrecise(selectionDuration)}
                </div>
              </div>
              <div className="flex items-end">
                <button
                  type="button"
                  onClick={togglePlaySelection}
                  className="ff-btn-secondary flex h-[34px] w-full items-center justify-center gap-2 rounded-xl text-xs font-bold cursor-pointer"
                >
                  {isPlaying ? (
                    <>
                      <Pause className="h-3.5 w-3.5" />
                      {t.pauseSelection}
                    </>
                  ) : (
                    <>
                      <Play className="h-3.5 w-3.5" />
                      {t.playSelection}
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Fade & Export Options */}
            <div
              className="grid gap-4 rounded-2xl border p-4 sm:grid-cols-2 lg:grid-cols-4"
              style={{
                background: 'var(--bg-subtle)',
                borderColor: 'var(--border-color)',
              }}
            >
              <div>
                <div className="mb-1 flex justify-between text-xs font-semibold">
                  <span>{t.fadeIn}</span>
                  <span>
                    {fadeIn} {t.secondsShort}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={5}
                  step={0.5}
                  value={fadeIn}
                  onChange={(e) => setFadeIn(Number(e.target.value))}
                  className="w-full"
                />
              </div>

              <div>
                <div className="mb-1 flex justify-between text-xs font-semibold">
                  <span>{t.fadeOut}</span>
                  <span>
                    {fadeOut} {t.secondsShort}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={5}
                  step={0.5}
                  value={fadeOut}
                  onChange={(e) => setFadeOut(Number(e.target.value))}
                  className="w-full"
                />
              </div>

              <div>
                <label
                  className="mb-1 block text-xs font-semibold"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t.outputFormat}
                </label>
                <div className="flex gap-2">
                  <select
                    value={format}
                    onChange={(e) => setFormat(e.target.value as AudioFormatId)}
                    className="ff-input flex-1 px-2.5 py-1.5 text-xs font-bold"
                  >
                    {CUTTER_FORMATS.map((id) => {
                      const f = AUDIO_FORMATS.find((x) => x.id === id)!;
                      return (
                        <option key={id} value={id}>
                          {f.label}
                        </option>
                      );
                    })}
                  </select>
                  {!spec.lossless && (
                    <select
                      value={bitrate}
                      onChange={(e) => setBitrate(e.target.value)}
                      className="ff-input w-24 px-2 py-1.5 text-xs"
                    >
                      <option value="128k">128k</option>
                      <option value="192k">192k</option>
                      <option value="256k">256k</option>
                      <option value="320k">320k</option>
                    </select>
                  )}
                </div>
              </div>

              <div className="flex items-end">
                <button
                  type="button"
                  disabled={isCutting || selectionDuration < 0.1}
                  onClick={handleCutExport}
                  className="ff-btn-primary flex h-[38px] w-full items-center justify-center gap-2 rounded-xl text-sm font-bold shadow-sm cursor-pointer"
                >
                  {isCutting ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      {t.cutting} {progress}%
                    </>
                  ) : (
                    <>
                      <Scissors className="h-4 w-4" />
                      {t.cutAndExport}
                    </>
                  )}
                </button>
              </div>
            </div>

            {error && (
              <div
                className="flex items-center gap-2 rounded-xl p-3 text-xs font-medium"
                style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}
              >
                <AlertTriangle className="h-4 w-4 shrink-0" />
                {error}
              </div>
            )}

            {result && (
              <div
                className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border p-4"
                style={{
                  background: 'var(--success-soft)',
                  borderColor: 'var(--border-color)',
                }}
              >
                <div className="flex items-center gap-2.5">
                  <CheckCircle2 className="h-5 w-5" style={{ color: 'var(--success)' }} />
                  <div>
                    <div className="text-sm font-bold" style={{ color: 'var(--success)' }}>
                      {t.cutResultReady}
                    </div>
                    <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {result.fileName} • {formatBytes(result.size)}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <audio controls src={result.url} className="h-9 max-w-[260px]" />
                  <button
                    type="button"
                    onClick={() => triggerSingleDownload(result.url, result.fileName)}
                    className="ff-btn-primary inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold cursor-pointer"
                  >
                    <Download className="h-4 w-4" />
                    {t.download}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
