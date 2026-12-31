import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ArrowRight,
  Camera,
  Check,
  Download,
  Eye,
  EyeOff,
  Film,
  Loader2,
  Play,
  RefreshCw,
  RotateCw,
  Scissors,
  SlidersHorizontal,
  Square,
  Trash2,
  Upload,
  VolumeX,
} from 'lucide-react';
import { Lang, translations } from '../i18n/translations';
import {
  VIDEO_FORMATS,
  VIDEO_FORMAT_MAP,
  VideoFormatId,
  formatBytes,
  formatTime,
  getFileExtension,
  probeMediaDuration,
} from '../engine/formats';
import {
  ConversionResult,
  VideoConvertSettings,
  VideoQualityLevel,
  VideoResolutionOption,
  ffmpegEngine,
} from '../engine/ffmpegClient';
import { downloadAsZip, triggerSingleDownload } from '../engine/zipExporter';

interface VideoQueueItem {
  id: string;
  file: File;
  duration: number | null;
  targetFormat: VideoFormatId;
  status: 'pending' | 'converting' | 'done' | 'error';
  progress: number;
  result?: ConversionResult;
  frameTime: number;
  extractingFrame?: boolean;
  frameResult?: ConversionResult;
  error?: string;
}

interface VideoConverterTabProps {
  lang: Lang;
}

export function VideoConverterTab({ lang }: VideoConverterTabProps) {
  const t = translations[lang];
  const fileInputRef = useRef<HTMLInputElement>(null);
  const stopFlagRef = useRef(false);

  const [selectedFormat, setSelectedFormat] = useState<VideoFormatId>('mp4');
  const [resolution, setResolution] = useState<VideoResolutionOption>('original');
  const [qualityLevel, setQualityLevel] = useState<VideoQualityLevel>('balanced');
  const [targetSizeMb, setTargetSizeMb] = useState(15);
  const [rotate, setRotate] = useState<0 | 90 | 180 | 270>(0);
  const [mute, setMute] = useState(false);
  const [trimEnabled, setTrimEnabled] = useState(false);
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(0);
  const [gifFps, setGifFps] = useState(12);
  const [gifWidth, setGifWidth] = useState(480);

  const [queue, setQueue] = useState<VideoQueueItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [isZipping, setIsZipping] = useState(false);
  const [openPreviewId, setOpenPreviewId] = useState<string | null>(null);

  const queueRef = useRef<VideoQueueItem[]>(queue);
  queueRef.current = queue;

  const currentSpec = VIDEO_FORMAT_MAP[selectedFormat];
  const ArrowIcon = lang === 'he' ? ArrowLeft : ArrowRight;

  useEffect(() => {
    return () => {
      queueRef.current.forEach((item) => {
        if (item.result?.url) URL.revokeObjectURL(item.result.url);
        if (item.frameResult?.url) URL.revokeObjectURL(item.frameResult.url);
      });
    };
  }, []);

  const handleSelectFormat = (fmt: VideoFormatId) => {
    setSelectedFormat(fmt);
    setQueue((prev) =>
      prev.map((item) =>
        item.status === 'pending' || item.status === 'error'
          ? { ...item, status: 'pending', targetFormat: fmt, error: undefined }
          : item,
      ),
    );
  };

  const applyQuickPreset = (preset: 'whatsapp' | 'hd' | 'gif' | 'mute') => {
    if (preset === 'whatsapp') {
      handleSelectFormat('mp4');
      setResolution('720');
      setQualityLevel('target-mb');
      setTargetSizeMb(15);
      setMute(false);
    } else if (preset === 'hd') {
      handleSelectFormat('mp4');
      setResolution('original');
      setQualityLevel('balanced');
      setMute(false);
    } else if (preset === 'gif') {
      handleSelectFormat('gif');
      setGifFps(12);
      setGifWidth(480);
    } else if (preset === 'mute') {
      handleSelectFormat('mp4');
      setResolution('720');
      setQualityLevel('compact');
      setMute(true);
    }
  };

  const addFiles = (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    const created: VideoQueueItem[] = incoming.map((file) => ({
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      file,
      duration: null,
      targetFormat: selectedFormat,
      status: 'pending',
      progress: 0,
      frameTime: 1,
    }));

    setQueue((prev) => [...prev, ...created]);

    created.forEach((item) => {
      probeMediaDuration(item.file).then((dur) => {
        if (dur !== null) {
          setQueue((prev) =>
            prev.map((q) =>
              q.id === item.id
                ? { ...q, duration: dur, frameTime: Number(Math.min(1, dur / 2).toFixed(1)) }
                : q,
            ),
          );
        }
      });
    });
  };

  const removeItem = (id: string) => {
    if (openPreviewId === id) setOpenPreviewId(null);
    setQueue((prev) => {
      const target = prev.find((q) => q.id === id);
      if (target?.result?.url) URL.revokeObjectURL(target.result.url);
      if (target?.frameResult?.url) URL.revokeObjectURL(target.frameResult.url);
      return prev.filter((q) => q.id !== id);
    });
  };

  const clearQueue = () => {
    if (isRunning) return;
    setOpenPreviewId(null);
    queue.forEach((q) => {
      if (q.result?.url) URL.revokeObjectURL(q.result.url);
      if (q.frameResult?.url) URL.revokeObjectURL(q.frameResult.url);
    });
    setQueue([]);
  };

  const retryItem = (id: string) => {
    setQueue((prev) =>
      prev.map((q) =>
        q.id === id
          ? {
              ...q,
              status: 'pending',
              progress: 0,
              error: undefined,
              targetFormat: selectedFormat,
            }
          : q,
      ),
    );
  };

  const handleExtractFrame = async (item: VideoQueueItem) => {
    if (isRunning || item.extractingFrame) return;
    setQueue((prev) =>
      prev.map((q) => (q.id === item.id ? { ...q, extractingFrame: true, error: undefined } : q)),
    );
    try {
      if (item.frameResult?.url) URL.revokeObjectURL(item.frameResult.url);
      const frame = await ffmpegEngine.extractVideoFrame(item.file, item.frameTime, 'png');
      setQueue((prev) =>
        prev.map((q) =>
          q.id === item.id ? { ...q, extractingFrame: false, frameResult: frame } : q,
        ),
      );
      triggerSingleDownload(frame.url, frame.fileName);
    } catch (err) {
      setQueue((prev) =>
        prev.map((q) =>
          q.id === item.id
            ? {
                ...q,
                extractingFrame: false,
                error: err instanceof Error ? err.message : String(err),
              }
            : q,
        ),
      );
    }
  };

  const handleConvertAll = async () => {
    const toProcess = queue.filter((q) => q.status === 'pending' || q.status === 'error');
    if (toProcess.length === 0) return;

    stopFlagRef.current = false;
    setIsRunning(true);

    for (const item of toProcess) {
      if (stopFlagRef.current) break;

      setQueue((prev) =>
        prev.map((q) =>
          q.id === item.id
            ? { ...q, status: 'converting', progress: 3, error: undefined }
            : q,
        ),
      );

      const settings: VideoConvertSettings = {
        format: item.targetFormat,
        resolution,
        qualityLevel,
        targetSizeMb,
        rotate,
        mute,
        trimEnabled,
        trimStart,
        trimEnd,
        gifFps,
        gifWidth,
        sourceDuration: item.duration,
      };

      try {
        const result = await ffmpegEngine.convertVideo(item.file, settings, (pct) => {
          setQueue((prev) =>
            prev.map((q) =>
              q.id === item.id && q.status === 'converting'
                ? { ...q, progress: Math.max(3, pct) }
                : q,
            ),
          );
        });

        setQueue((prev) =>
          prev.map((q) =>
            q.id === item.id ? { ...q, status: 'done', progress: 100, result } : q,
          ),
        );
      } catch (err) {
        if (stopFlagRef.current) {
          setQueue((prev) =>
            prev.map((q) =>
              q.id === item.id ? { ...q, status: 'pending', progress: 0 } : q,
            ),
          );
          break;
        }
        setQueue((prev) =>
          prev.map((q) =>
            q.id === item.id
              ? {
                  ...q,
                  status: 'error',
                  progress: 0,
                  error: err instanceof Error ? err.message : String(err),
                }
              : q,
          ),
        );
      }
    }

    setIsRunning(false);
  };

  const handleStop = () => {
    stopFlagRef.current = true;
    ffmpegEngine.abortAndReset();
    setQueue((prev) =>
      prev.map((q) =>
        q.status === 'converting' ? { ...q, status: 'pending', progress: 0 } : q,
      ),
    );
    setIsRunning(false);
  };

  const completedItems = queue.filter((q) => q.status === 'done' && q.result);
  const pendingCount = queue.filter(
    (q) => q.status === 'pending' || q.status === 'error',
  ).length;
  const totalOutputSize = completedItems.reduce(
    (sum, item) => sum + (item.result?.size ?? 0),
    0,
  );

  const handleDownloadZip = async () => {
    if (completedItems.length === 0) return;
    setIsZipping(true);
    try {
      await downloadAsZip(
        completedItems.map((item) => ({
          fileName: item.result!.fileName,
          blob: item.result!.blob,
        })),
        'FormatFactory-Videos',
      );
    } finally {
      setIsZipping(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Hero Banner + Quick Video Presets */}
      <section
        className="ff-card relative overflow-hidden rounded-2xl p-5"
        style={{
          backgroundImage:
            'linear-gradient(135deg, var(--accent-soft) 0%, transparent 55%)',
        }}
      >
        <div className="max-w-2xl space-y-1.5">
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-extrabold text-white shadow-xs"
            style={{
              background:
                'linear-gradient(135deg, var(--accent) 0%, var(--secondary-accent) 100%)',
            }}
          >
            <Film className="h-3.5 w-3.5" />
            {t.vidBadge}
          </span>
          <h2 className="text-lg font-extrabold tracking-tight">{t.vidHeroTitle}</h2>
          <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
            {t.vidHeroDesc}
          </p>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold" style={{ color: 'var(--text-muted)' }}>
            {t.vidQuickPresets}
          </span>
          {(
            [
              ['whatsapp', t.vidPresetWhatsapp, selectedFormat === 'mp4' && qualityLevel === 'target-mb'],
              ['hd', t.vidPresetHdMp4, selectedFormat === 'mp4' && qualityLevel === 'balanced' && !mute],
              ['gif', t.vidPresetGif, selectedFormat === 'gif'],
              ['mute', t.vidPresetMute, selectedFormat === 'mp4' && mute],
            ] as const
          ).map(([id, label, active]) => (
            <button
              key={id}
              type="button"
              onClick={() => applyQuickPreset(id)}
              className="rounded-xl border px-3 py-1.5 text-xs font-bold transition cursor-pointer"
              style={{
                background: active ? 'var(--accent)' : 'var(--bg-card)',
                borderColor: active ? 'var(--accent)' : 'var(--border-color)',
                color: active ? 'var(--accent-text)' : 'var(--text-main)',
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </section>

      {/* Output Video Format Grid */}
      <section className="ff-card rounded-2xl p-5">
        <h3 className="mb-3.5 text-base font-bold">{t.vidChooseFormat}</h3>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          {VIDEO_FORMATS.map((fmt) => {
            const active = selectedFormat === fmt.id;
            const badge = lang === 'he' ? fmt.badgeHe : fmt.badgeEn;
            return (
              <button
                key={fmt.id}
                type="button"
                onClick={() => handleSelectFormat(fmt.id)}
                className="flex flex-col items-start rounded-xl border p-3.5 text-start transition-all cursor-pointer"
                style={{
                  background: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                  borderColor: active ? 'var(--accent)' : 'var(--border-color)',
                  boxShadow: active ? '0 0 0 2px var(--accent-ring)' : 'none',
                }}
              >
                <div className="mb-2 flex w-full items-center justify-between gap-1">
                  <span
                    className="inline-flex items-center rounded-lg px-2 py-0.5 text-xs font-extrabold text-white"
                    style={{ background: fmt.accentColor }}
                  >
                    → {fmt.label}
                  </span>
                  {active && (
                    <span
                      className="flex h-5 w-5 items-center justify-center rounded-full text-white"
                      style={{ background: 'var(--accent)' }}
                    >
                      <Check className="h-3 w-3" />
                    </span>
                  )}
                </div>
                {badge && (
                  <span
                    className="mb-1 rounded-md px-1.5 py-0.5 text-[10px] font-bold"
                    style={{
                      background: 'var(--bg-card)',
                      color: 'var(--accent)',
                    }}
                  >
                    {badge}
                  </span>
                )}
                <p
                  className="line-clamp-2 text-[11px] leading-snug"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {lang === 'he' ? fmt.descHe : fmt.descEn}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Dropzone + Video Settings */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Dropzone */}
        <section className="ff-card flex flex-col justify-between rounded-2xl p-5 lg:col-span-7">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              if (e.dataTransfer.files) addFiles(e.dataTransfer.files);
            }}
            onClick={() => fileInputRef.current?.click()}
            className="flex min-h-[240px] flex-1 cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-6 text-center transition-all"
            style={{
              borderColor: isDragging ? 'var(--accent)' : 'var(--border-color)',
              background: isDragging ? 'var(--accent-soft)' : 'var(--bg-subtle)',
            }}
          >
            <div
              className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl shadow-sm"
              style={{ background: 'var(--bg-card)', color: 'var(--accent)' }}
            >
              <Film className="h-7 w-7" />
            </div>
            <p className="text-base font-bold">{t.vidDropTitle}</p>
            <p
              className="mt-1 max-w-md text-xs leading-relaxed"
              style={{ color: 'var(--text-muted)' }}
            >
              {t.vidDropSubtitle}
            </p>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                fileInputRef.current?.click();
              }}
              className="ff-btn-primary mt-4 inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold shadow-sm cursor-pointer"
            >
              <Upload className="h-4 w-4" />
              {t.vidBrowseBtn}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="video/*,.mp4,.mkv,.webm,.mov,.avi,.flv,.m4v,.3gp,.ts"
              className="hidden"
              onChange={(e) => {
                if (e.target.files) addFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </div>
        </section>

        {/* Settings */}
        <section className="ff-card space-y-4 rounded-2xl p-5 lg:col-span-5">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-base font-bold">
              <SlidersHorizontal className="h-4 w-4" style={{ color: 'var(--accent)' }} />
              {t.vidSettingsTitle}
            </h3>
            <span
              className="rounded-lg px-2.5 py-0.5 text-xs font-extrabold text-white"
              style={{ background: currentSpec.accentColor }}
            >
              {currentSpec.label}
            </span>
          </div>

          {selectedFormat === 'gif' ? (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  className="mb-1 block text-xs font-bold"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t.vidGifFps}
                </label>
                <select
                  value={gifFps}
                  onChange={(e) => setGifFps(Number(e.target.value))}
                  className="ff-input w-full px-2.5 py-2 text-xs font-bold"
                >
                  {[8, 10, 12, 15].map((f) => (
                    <option key={f} value={f}>
                      {f} FPS
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  className="mb-1 block text-xs font-bold"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t.vidGifWidth}
                </label>
                <select
                  value={gifWidth}
                  onChange={(e) => setGifWidth(Number(e.target.value))}
                  className="ff-input w-full px-2.5 py-2 text-xs font-bold"
                >
                  {[320, 480, 640].map((w) => (
                    <option key={w} value={w}>
                      {w} px
                    </option>
                  ))}
                </select>
              </div>
            </div>
          ) : (
            <>
              {/* Resolution */}
              <div>
                <label
                  className="mb-1.5 block text-xs font-bold"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t.vidResolution}
                </label>
                <div className="grid grid-cols-5 gap-1.5">
                  {(
                    [
                      ['original', t.vidResOriginal],
                      ['1080', '1080p'],
                      ['720', '720p'],
                      ['480', '480p'],
                      ['360', '360p'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setResolution(val)}
                      className="rounded-lg border py-1.5 text-[11px] font-bold transition cursor-pointer"
                      style={{
                        background:
                          resolution === val ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                        borderColor:
                          resolution === val ? 'var(--accent)' : 'var(--border-color)',
                        color: resolution === val ? 'var(--accent)' : 'var(--text-main)',
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Quality / Compression */}
              <div>
                <label
                  className="mb-1.5 block text-xs font-bold"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t.vidQuality}
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  {(
                    [
                      ['high', t.vidQualHigh],
                      ['balanced', t.vidQualBalanced],
                      ['compact', t.vidQualCompact],
                      ['target-mb', t.vidQualTargetMb],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setQualityLevel(val)}
                      className="rounded-lg border px-2.5 py-1.5 text-xs font-bold transition cursor-pointer"
                      style={{
                        background:
                          qualityLevel === val ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                        borderColor:
                          qualityLevel === val ? 'var(--accent)' : 'var(--border-color)',
                        color: qualityLevel === val ? 'var(--accent)' : 'var(--text-main)',
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {qualityLevel === 'target-mb' && (
                  <div className="mt-2 flex items-center gap-2">
                    <span className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
                      {t.vidTargetMbLabel}
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={500}
                      value={targetSizeMb}
                      onChange={(e) => setTargetSizeMb(Math.max(1, Number(e.target.value) || 15))}
                      className="ff-input w-20 px-2.5 py-1 text-xs font-bold"
                    />
                    <span className="text-xs font-bold">MB</span>
                  </div>
                )}
              </div>
            </>
          )}

          {/* Rotate */}
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold" style={{ color: 'var(--text-muted)' }}>
              {t.vidRotateLabel}
            </span>
            <div className="flex gap-1.5">
              {([0, 90, 180, 270] as const).map((deg) => (
                <button
                  key={deg}
                  type="button"
                  onClick={() => setRotate(deg)}
                  className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-bold cursor-pointer"
                  style={{
                    background: rotate === deg ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                    borderColor: rotate === deg ? 'var(--accent)' : 'var(--border-color)',
                    color: rotate === deg ? 'var(--accent)' : 'var(--text-main)',
                  }}
                >
                  {deg > 0 && <RotateCw className="h-3 w-3" />}
                  {deg}°
                </button>
              ))}
            </div>
          </div>

          {/* Mute Audio */}
          {selectedFormat !== 'gif' && (
            <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold">
              <input
                type="checkbox"
                checked={mute}
                onChange={(e) => setMute(e.target.checked)}
                className="h-4 w-4 rounded"
              />
              <VolumeX className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
              <span>{t.vidMuteAudio}</span>
            </label>
          )}

          {/* Trim Segment */}
          <div className="space-y-2 border-t pt-3" style={{ borderColor: 'var(--border-color)' }}>
            <label className="flex cursor-pointer items-center gap-2 text-xs font-bold">
              <input
                type="checkbox"
                checked={trimEnabled}
                onChange={(e) => setTrimEnabled(e.target.checked)}
                className="h-4 w-4 rounded"
              />
              <Scissors className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
              <span>{t.vidTrimEnable}</span>
            </label>
            {trimEnabled && (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label
                    className="mb-0.5 block text-[10px] font-semibold"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {t.vidTrimStart}
                  </label>
                  <input
                    type="number"
                    min={0}
                    step={0.5}
                    value={trimStart}
                    onChange={(e) => setTrimStart(Math.max(0, Number(e.target.value) || 0))}
                    className="ff-input w-full px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label
                    className="mb-0.5 block text-[10px] font-semibold"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {t.vidTrimEnd}
                  </label>
                  <input
                    type="number"
                    min={0}
                    step={0.5}
                    value={trimEnd}
                    onChange={(e) => setTrimEnd(Math.max(0, Number(e.target.value) || 0))}
                    className="ff-input w-full px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Video Queue */}
      <section className="ff-card rounded-2xl p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <h3 className="text-base font-bold">{t.vidQueueTitle}</h3>
            <span
              className="rounded-full px-2.5 py-0.5 text-xs font-bold"
              style={{
                background: 'var(--bg-subtle)',
                color: 'var(--text-muted)',
              }}
            >
              {queue.length} {t.filesCount}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isRunning ? (
              <button
                type="button"
                disabled={pendingCount === 0}
                onClick={handleConvertAll}
                className="ff-btn-primary inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold shadow-sm cursor-pointer"
              >
                <Play className="h-3.5 w-3.5" />
                {t.convertAll} {pendingCount > 0 ? `(${pendingCount})` : ''}
              </button>
            ) : (
              <button
                type="button"
                onClick={handleStop}
                className="inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold text-white cursor-pointer"
                style={{ background: 'var(--danger)' }}
              >
                <Square className="h-3.5 w-3.5" />
                {t.stopAll}
              </button>
            )}

            {completedItems.length > 0 && (
              <button
                type="button"
                disabled={isZipping}
                onClick={handleDownloadZip}
                className="inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold text-white shadow-sm cursor-pointer"
                style={{ background: 'var(--success)' }}
              >
                {isZipping ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Archive className="h-3.5 w-3.5" />
                )}
                {isZipping
                  ? t.packingZip
                  : `${t.downloadZip} (${completedItems.length} • ${formatBytes(totalOutputSize)})`}
              </button>
            )}

            {queue.length > 0 && (
              <button
                type="button"
                disabled={isRunning}
                onClick={clearQueue}
                className="ff-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {t.clearQueue}
              </button>
            )}
          </div>
        </div>

        {queue.length === 0 ? (
          <div
            className="rounded-xl border border-dashed py-10 text-center text-sm"
            style={{
              borderColor: 'var(--border-color)',
              color: 'var(--text-muted)',
            }}
          >
            {t.vidEmptyQueue}
          </div>
        ) : (
          <div className="space-y-3">
            {queue.map((item) => {
              const targetSpec = VIDEO_FORMAT_MAP[item.targetFormat];
              const srcExt = getFileExtension(item.file.name).toUpperCase() || 'VID';
              const savedPct =
                item.result && item.file.size > 0
                  ? Math.round(((item.file.size - item.result.size) / item.file.size) * 100)
                  : null;
              const isPreviewOpen = openPreviewId === item.id;

              return (
                <div key={item.id} className="ff-subtle rounded-xl p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <div
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
                        style={{
                          background: 'var(--accent-soft)',
                          color: 'var(--accent)',
                        }}
                      >
                        <Film className="h-5 w-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-bold">{item.file.name}</div>
                        <div
                          className="mt-0.5 flex flex-wrap items-center gap-2 text-xs"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          <span className="font-mono font-semibold">{srcExt}</span>
                          <ArrowIcon className="h-3 w-3" />
                          <span
                            className="rounded px-1.5 py-0.5 font-mono text-[11px] font-bold text-white"
                            style={{ background: targetSpec.accentColor }}
                          >
                            {targetSpec.label}
                          </span>
                          <span dir="ltr">• {formatBytes(item.file.size)}</span>
                          {item.duration !== null && (
                            <span dir="ltr">• {formatTime(item.duration)}</span>
                          )}
                          {item.result && (
                            <span dir="ltr" style={{ color: 'var(--success)' }}>
                              → {formatBytes(item.result.size)}
                            </span>
                          )}
                          {savedPct !== null && savedPct > 0 && (
                            <span
                              className="rounded-full px-1.5 py-0.5 text-[10px] font-bold"
                              style={{
                                background: 'var(--success-soft)',
                                color: 'var(--success)',
                              }}
                            >
                              <span dir="ltr">-{savedPct}%</span> {t.imgSavedPct}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Controls */}
                    <div className="flex flex-wrap items-center gap-2">
                      {/* Instant Screenshot Frame Extractor */}
                      <div
                        className="inline-flex items-center gap-1 rounded-lg border px-2 py-1"
                        style={{
                          background: 'var(--bg-card)',
                          borderColor: 'var(--border-color)',
                        }}
                      >
                        <span className="text-[10px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                          {t.vidScreenshotAt}
                        </span>
                        <input
                          type="number"
                          min={0}
                          step={0.5}
                          value={item.frameTime}
                          onChange={(e) => {
                            const val = Math.max(0, Number(e.target.value) || 0);
                            setQueue((prev) =>
                              prev.map((q) => (q.id === item.id ? { ...q, frameTime: val } : q)),
                            );
                          }}
                          className="w-12 rounded border px-1 py-0.5 text-center font-mono text-[11px]"
                          style={{ borderColor: 'var(--border-color)' }}
                        />
                        <button
                          type="button"
                          disabled={isRunning || item.extractingFrame}
                          onClick={() => handleExtractFrame(item)}
                          className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-bold transition cursor-pointer disabled:opacity-50"
                          style={{
                            background: 'var(--accent-soft)',
                            color: 'var(--accent)',
                          }}
                        >
                          {item.extractingFrame ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Camera className="h-3 w-3" />
                          )}
                          <span>{t.vidScreenshotBtn}</span>
                        </button>
                      </div>

                      {item.status === 'pending' && (
                        <span
                          className="rounded-full px-2.5 py-1 text-xs font-semibold"
                          style={{
                            background: 'var(--bg-card)',
                            color: 'var(--text-muted)',
                          }}
                        >
                          {t.statusPending}
                        </span>
                      )}

                      {item.status === 'converting' && (
                        <span
                          className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold"
                          style={{
                            background: 'var(--accent-soft)',
                            color: 'var(--accent)',
                          }}
                        >
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          {item.progress}%
                        </span>
                      )}

                      {item.status === 'done' && item.result && (
                        <>
                          {targetSpec.browserPlayable && (
                            <button
                              type="button"
                              onClick={() =>
                                setOpenPreviewId(isPreviewOpen ? null : item.id)
                              }
                              className="ff-btn-secondary inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold cursor-pointer"
                            >
                              {isPreviewOpen ? (
                                <EyeOff className="h-3.5 w-3.5" />
                              ) : (
                                <Eye className="h-3.5 w-3.5" />
                              )}
                              <span>{isPreviewOpen ? t.vidHidePreview : t.vidWatchPreview}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              triggerSingleDownload(item.result!.url, item.result!.fileName)
                            }
                            className="ff-btn-primary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold cursor-pointer"
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>{t.download}</span>
                          </button>
                        </>
                      )}

                      {item.status === 'error' && (
                        <button
                          type="button"
                          onClick={() => retryItem(item.id)}
                          className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold cursor-pointer"
                          style={{
                            background: 'var(--danger-soft)',
                            color: 'var(--danger)',
                          }}
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          {t.retry}
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={item.status === 'converting'}
                        onClick={() => removeItem(item.id)}
                        title={t.remove}
                        className="rounded-lg p-1.5 disabled:opacity-30 cursor-pointer"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  {/* Progress bar */}
                  {(item.status === 'converting' || item.status === 'done') && (
                    <div
                      className="h-1.5 w-full overflow-hidden rounded-full"
                      style={{ background: 'var(--bg-card)' }}
                    >
                      <div
                        className="h-full rounded-full transition-all duration-200"
                        style={{
                          width: `${item.status === 'done' ? 100 : item.progress}%`,
                          background:
                            item.status === 'done' ? 'var(--success)' : 'var(--accent)',
                        }}
                      />
                    </div>
                  )}

                  {/* Extracted Frame Preview Badge */}
                  {item.frameResult && (
                    <div
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
                      style={{
                        background: 'var(--success-soft)',
                        borderColor: 'var(--border-color)',
                        color: 'var(--success)',
                      }}
                    >
                      <div className="flex items-center gap-2">
                        <img
                          src={item.frameResult.url}
                          alt={item.frameResult.fileName}
                          className="h-9 w-14 rounded object-cover border"
                        />
                        <span className="font-bold">
                          {t.vidScreenshotSaved} ({item.frameResult.fileName} •{' '}
                          {formatBytes(item.frameResult.size)})
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          triggerSingleDownload(
                            item.frameResult!.url,
                            item.frameResult!.fileName,
                          )
                        }
                        className="ff-btn-secondary rounded-lg px-2.5 py-1 text-xs font-bold cursor-pointer"
                      >
                        {t.download}
                      </button>
                    </div>
                  )}

                  {/* Inline Video / GIF Preview */}
                  {isPreviewOpen && item.result && (
                    <div className="flex justify-center rounded-xl bg-black/10 p-3">
                      {targetSpec.isGif ? (
                        <img
                          src={item.result.url}
                          alt={item.result.fileName}
                          className="max-h-72 rounded-lg object-contain shadow"
                        />
                      ) : (
                        <video
                          controls
                          src={item.result.url}
                          className="max-h-72 w-full max-w-xl rounded-lg shadow"
                        />
                      )}
                    </div>
                  )}

                  {item.error && (
                    <div
                      className="flex items-center gap-1.5 text-xs"
                      style={{ color: 'var(--danger)' }}
                    >
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span className="break-words">{item.error}</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
