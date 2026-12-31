import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Combine,
  Download,
  Film,
  GripVertical,
  Loader2,
  Music,
  Plus,
  Trash2,
} from 'lucide-react';
import { Lang, translations } from '../i18n/translations';
import {
  AUDIO_FORMATS,
  AudioFormatId,
  FORMAT_MAP,
  formatBytes,
  formatTime,
  getFileExtension,
  isVideoFile,
  probeMediaDuration,
} from '../engine/formats';
import {
  ConversionResult,
  JoinMode,
  ffmpegEngine,
} from '../engine/ffmpegClient';
import { triggerSingleDownload } from '../engine/zipExporter';

interface JoinTrack {
  id: string;
  file: File;
  isVideo: boolean;
  duration: number | null;
}

interface JoinerTabProps {
  lang: Lang;
}

const JOIN_FORMATS: AudioFormatId[] = ['mp3', 'wav', 'm4a', 'flac', 'alac', 'ogg', 'opus'];

export function JoinerTab({ lang }: JoinerTabProps) {
  const t = translations[lang];
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [tracks, setTracks] = useState<JoinTrack[]>([]);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  const [mode, setMode] = useState<JoinMode>('seamless');
  const [gapSeconds, setGapSeconds] = useState(1);
  const [crossfadeSeconds, setCrossfadeSeconds] = useState(2);
  const [format, setFormat] = useState<AudioFormatId>('mp3');
  const [bitrate, setBitrate] = useState('192k');
  const [outputName, setOutputName] = useState('merged-audio');

  const [isMerging, setIsMerging] = useState(false);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<ConversionResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const resultUrlRef = useRef<string | null>(null);
  resultUrlRef.current = result?.url ?? null;

  useEffect(() => {
    return () => {
      if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current);
    };
  }, []);

  const addFiles = (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    const created: JoinTrack[] = incoming.map((file) => ({
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      file,
      isVideo: isVideoFile(file),
      duration: null,
    }));

    setTracks((prev) => [...prev, ...created]);
    setError(null);

    created.forEach((tr) => {
      probeMediaDuration(tr.file).then((dur) => {
        if (dur !== null) {
          setTracks((prev) =>
            prev.map((item) => (item.id === tr.id ? { ...item, duration: dur } : item)),
          );
        }
      });
    });
  };

  const moveTrack = (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= tracks.length) return;
    setTracks((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(nextIdx, 0, moved);
      return copy;
    });
  };

  const removeTrack = (id: string) => {
    setTracks((prev) => prev.filter((tr) => tr.id !== id));
  };

  const handleTrackDrop = (targetIdx: number) => {
    if (dragIndex === null || dragIndex === targetIdx) {
      setDragIndex(null);
      return;
    }
    setTracks((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(dragIndex, 1);
      copy.splice(targetIdx, 0, moved);
      return copy;
    });
    setDragIndex(null);
  };

  const handleMerge = async () => {
    if (tracks.length < 2) {
      setError(t.needTwoFiles);
      return;
    }
    setIsMerging(true);
    setProgress(5);
    setError(null);
    if (result?.url) URL.revokeObjectURL(result.url);
    setResult(null);

    try {
      const merged = await ffmpegEngine.joinAudios(
        tracks.map((tr) => tr.file),
        {
          format,
          bitrate,
          outputName,
          mode,
          gapSeconds,
          crossfadeSeconds,
          trackDurations: tracks.map((tr) => tr.duration),
        },
        (pct) => setProgress(Math.max(5, pct)),
      );
      setResult(merged);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsMerging(false);
    }
  };

  const knownDuration = tracks.reduce((sum, tr) => sum + (tr.duration ?? 0), 0);
  const knownTrackDurations = tracks
    .map((tr) => tr.duration)
    .filter((d): d is number => typeof d === 'number' && Number.isFinite(d) && d > 0);
  const minTrackDuration =
    knownTrackDurations.length > 0 ? Math.min(...knownTrackDurations) : null;
  const crossfadeWillClamp =
    mode === 'crossfade' &&
    minTrackDuration !== null &&
    crossfadeSeconds > minTrackDuration * 0.45;
  const spec = FORMAT_MAP[format];

  return (
    <div className="space-y-6">
      <section className="ff-card rounded-2xl p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold">
              <Combine className="h-4 w-4" style={{ color: 'var(--accent)' }} />
              {t.joinerTitle}
            </h2>
            <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
              {t.joinerDesc}
            </p>
          </div>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="ff-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold shadow-sm cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            {t.addMoreFiles}
          </button>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="audio/*,video/*,.mp3,.wav,.flac,.m4a,.aac,.ogg,.opus,.wma,.mp4,.mkv,.webm,.mov"
          className="hidden"
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files);
            e.target.value = '';
          }}
        />

        {/* Drop Area */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (dragIndex === null) setIsDraggingFiles(true);
          }}
          onDragLeave={() => setIsDraggingFiles(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDraggingFiles(false);
            if (dragIndex === null && e.dataTransfer.files?.length) {
              addFiles(e.dataTransfer.files);
            }
          }}
          onClick={() => {
            if (tracks.length === 0) fileInputRef.current?.click();
          }}
          className={`rounded-2xl border-2 border-dashed p-4 transition ${
            tracks.length === 0 ? 'cursor-pointer py-12 text-center' : ''
          }`}
          style={{
            borderColor: isDraggingFiles ? 'var(--accent)' : 'var(--border-color)',
            background: isDraggingFiles ? 'var(--accent-soft)' : 'var(--bg-subtle)',
          }}
        >
          {tracks.length === 0 ? (
            <div className="flex flex-col items-center">
              <div
                className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl shadow-sm"
                style={{ background: 'var(--bg-card)', color: 'var(--accent)' }}
              >
                <Combine className="h-7 w-7" />
              </div>
              <p className="text-base font-bold">{t.joinerDropTitle}</p>
              <p className="mt-1 max-w-md text-xs" style={{ color: 'var(--text-muted)' }}>
                {t.joinerDropSub}
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="mb-2 flex items-center justify-between px-1 text-xs font-bold">
                <span style={{ color: 'var(--text-muted)' }}>
                  {t.trackOrder} ({tracks.length})
                </span>
                {knownDuration > 0 && (
                  <span style={{ color: 'var(--accent)' }}>
                    {t.totalDuration}: {formatTime(knownDuration)}
                  </span>
                )}
              </div>

              {tracks.map((tr, idx) => (
                <div
                  key={tr.id}
                  draggable
                  onDragStart={() => setDragIndex(idx)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => handleTrackDrop(idx)}
                  onDragEnd={() => setDragIndex(null)}
                  className="flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5 transition"
                  style={{
                    background: 'var(--bg-card)',
                    borderColor:
                      dragIndex === idx ? 'var(--accent)' : 'var(--border-color)',
                  }}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <GripVertical
                      className="h-4 w-4 shrink-0 cursor-grab"
                      style={{ color: 'var(--text-muted)' }}
                    />
                    <span
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-xs font-extrabold"
                      style={{
                        background: 'var(--accent-soft)',
                        color: 'var(--accent)',
                      }}
                    >
                      {idx + 1}
                    </span>
                    {tr.isVideo ? (
                      <Film className="h-4 w-4 shrink-0" style={{ color: 'var(--warning)' }} />
                    ) : (
                      <Music className="h-4 w-4 shrink-0" style={{ color: 'var(--accent)' }} />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-bold">{tr.file.name}</div>
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {getFileExtension(tr.file.name).toUpperCase()} •{' '}
                        {formatBytes(tr.file.size)}
                        {tr.duration !== null ? ` • ${formatTime(tr.duration)}` : ''}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveTrack(idx, -1)}
                      title={t.moveUp}
                      className="ff-btn-secondary rounded-lg p-1.5 cursor-pointer"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === tracks.length - 1}
                      onClick={() => moveTrack(idx, 1)}
                      title={t.moveDown}
                      className="ff-btn-secondary rounded-lg p-1.5 cursor-pointer"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeTrack(tr.id)}
                      title={t.remove}
                      className="rounded-lg p-1.5 transition hover:opacity-80 cursor-pointer"
                      style={{ color: 'var(--danger)' }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Join Settings */}
        <div className="mt-5 grid gap-4 md:grid-cols-12">
          {/* Transition mode */}
          <div className="space-y-2 md:col-span-6">
            <label
              className="block text-xs font-bold"
              style={{ color: 'var(--text-muted)' }}
            >
              {t.joinMode}
            </label>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  ['seamless', t.joinSeamless],
                  ['gap', t.joinGap],
                  ['crossfade', t.joinCrossfade],
                ] as const
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className="rounded-xl border p-2.5 text-center text-xs font-bold transition cursor-pointer"
                  style={{
                    background: mode === m ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                    borderColor: mode === m ? 'var(--accent)' : 'var(--border-color)',
                    color: mode === m ? 'var(--accent)' : 'var(--text-main)',
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            {mode === 'gap' && (
              <div className="pt-1">
                <div className="mb-1 flex justify-between text-xs font-semibold">
                  <span>{t.gapDuration}</span>
                  <span>
                    {gapSeconds} {t.secondsShort}
                  </span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={5}
                  step={0.5}
                  value={gapSeconds}
                  onChange={(e) => setGapSeconds(Number(e.target.value))}
                  className="w-full"
                />
              </div>
            )}

            {mode === 'crossfade' && (
              <div className="pt-1">
                <div className="mb-1 flex justify-between text-xs font-semibold">
                  <span>{t.crossfadeDuration}</span>
                  <span>
                    {crossfadeSeconds} {t.secondsShort}
                  </span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={5}
                  step={0.5}
                  value={crossfadeSeconds}
                  onChange={(e) => setCrossfadeSeconds(Number(e.target.value))}
                  className="w-full"
                />
                {crossfadeWillClamp && (
                  <p className="mt-1 text-[11px] font-medium" style={{ color: 'var(--warning)' }}>
                    {t.crossfadeClamped}
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Output name & format */}
          <div className="grid gap-3 sm:grid-cols-2 md:col-span-6">
            <div>
              <label
                className="mb-1 block text-xs font-bold"
                style={{ color: 'var(--text-muted)' }}
              >
                {t.outputFileName}
              </label>
              <input
                type="text"
                value={outputName}
                onChange={(e) => setOutputName(e.target.value)}
                className="ff-input w-full px-3 py-2 text-xs font-semibold"
              />
            </div>

            <div>
              <label
                className="mb-1 block text-xs font-bold"
                style={{ color: 'var(--text-muted)' }}
              >
                {t.outputFormat}
              </label>
              <div className="flex gap-2">
                <select
                  value={format}
                  onChange={(e) => setFormat(e.target.value as AudioFormatId)}
                  className="ff-input flex-1 px-2.5 py-2 text-xs font-bold"
                >
                  {JOIN_FORMATS.map((id) => {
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
                    className="ff-input w-24 px-2 py-2 text-xs"
                  >
                    <option value="128k">128k</option>
                    <option value="192k">192k</option>
                    <option value="256k">256k</option>
                    <option value="320k">320k</option>
                  </select>
                )}
              </div>
            </div>

            <div className="sm:col-span-2">
              <button
                type="button"
                disabled={isMerging || tracks.length < 2}
                onClick={handleMerge}
                className="ff-btn-primary flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-bold shadow-sm cursor-pointer"
              >
                {isMerging ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t.merging} {progress}%
                  </>
                ) : (
                  <>
                    <Combine className="h-4 w-4" />
                    {t.mergeNow} ({tracks.length})
                  </>
                )}
              </button>
            </div>
          </div>
        </div>

        {error && (
          <div
            className="mt-4 flex items-center gap-2 rounded-xl p-3 text-xs font-medium"
            style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}
          >
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {error}
          </div>
        )}

        {result && (
          <div
            className="mt-5 flex flex-wrap items-center justify-between gap-4 rounded-2xl border p-4"
            style={{
              background: 'var(--success-soft)',
              borderColor: 'var(--border-color)',
            }}
          >
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="h-5 w-5" style={{ color: 'var(--success)' }} />
              <div>
                <div className="text-sm font-bold" style={{ color: 'var(--success)' }}>
                  {t.mergeResultReady}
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
      </section>
    </div>
  );
}
