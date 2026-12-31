import { useEffect, useRef, useState } from 'react';
import {
  Archive,
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  Film,
  Loader2,
  Music,
  Play,
  RefreshCw,
  SlidersHorizontal,
  Square,
  Trash2,
  Upload,
  Volume2,
  Sparkles,
  AlertTriangle,
  ArrowRight,
  ArrowLeft,
} from 'lucide-react';
import { Lang, translations } from '../i18n/translations';
import {
  AUDIO_FORMATS,
  AudioFormatId,
  BITRATE_OPTIONS,
  FORMAT_MAP,
  QUALITY_PRESETS,
  QualityPresetId,
  SAMPLE_RATE_OPTIONS,
  formatBytes,
  formatTime,
  getFileExtension,
  isVideoFile,
  probeMediaDuration,
} from '../engine/formats';
import {
  ConversionResult,
  ConversionSettings,
  ffmpegEngine,
} from '../engine/ffmpegClient';
import { downloadAsZip, triggerSingleDownload } from '../engine/zipExporter';

interface QueueItem {
  id: string;
  file: File;
  isVideo: boolean;
  duration: number | null;
  targetFormat: AudioFormatId;
  status: 'pending' | 'converting' | 'done' | 'error';
  progress: number;
  result?: ConversionResult;
  previewUrl?: string;
  previewError?: string;
  error?: string;
}

interface ConverterTabProps {
  lang: Lang;
}

export function ConverterTab({ lang }: ConverterTabProps) {
  const t = translations[lang];
  const fileInputRef = useRef<HTMLInputElement>(null);
  const stopFlagRef = useRef(false);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  const [selectedFormat, setSelectedFormat] = useState<AudioFormatId>('mp3');
  const [selectedPreset, setSelectedPreset] = useState<QualityPresetId>('balanced');
  const [bitrate, setBitrate] = useState('192k');
  const [sampleRate, setSampleRate] = useState('original');
  const [channels, setChannels] = useState<'original' | '1' | '2'>('original');
  const [volume, setVolume] = useState(100);
  const [normalize, setNormalize] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [pitchSemitones, setPitchSemitones] = useState(0);
  const [trimSilence, setTrimSilence] = useState(false);
  const [whatsappVoice, setWhatsappVoice] = useState(false);
  const [metaTitle, setMetaTitle] = useState('');
  const [metaArtist, setMetaArtist] = useState('');
  const [metaAlbum, setMetaAlbum] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [isZipping, setIsZipping] = useState(false);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [loadingPreviewId, setLoadingPreviewId] = useState<string | null>(null);
  const queueRef = useRef<QueueItem[]>(queue);
  queueRef.current = queue;

  const currentSpec = FORMAT_MAP[selectedFormat];

  useEffect(() => {
    return () => {
      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
      }
      queueRef.current.forEach((q) => {
        if (q.result?.url) URL.revokeObjectURL(q.result.url);
        if (q.previewUrl) URL.revokeObjectURL(q.previewUrl);
      });
    };
  }, []);

  const handleSelectFormat = (fmt: AudioFormatId) => {
    setWhatsappVoice(false);
    setSelectedFormat(fmt);
    const spec = FORMAT_MAP[fmt];
    if (!spec.lossless && spec.defaultBitrate) {
      setBitrate(spec.defaultBitrate);
    }
    if (spec.lossless && sampleRate === '22050') {
      setSampleRate('original');
    } else if (fmt === 'ac3' && sampleRate === '22050') {
      setSampleRate('44100');
    } else if (fmt === 'opus' && sampleRate !== 'original' && sampleRate !== '48000') {
      setSampleRate('48000');
    }
    setQueue((prev) =>
      prev.map((item) =>
        item.status === 'pending' || item.status === 'error'
          ? { ...item, status: 'pending', targetFormat: fmt, error: undefined }
          : item,
      ),
    );
  };

  const handleSelectPreset = (presetId: QualityPresetId) => {
    setWhatsappVoice(false);
    setSelectedPreset(presetId);
    const preset = QUALITY_PRESETS.find((p) => p.id === presetId);
    if (preset) {
      setBitrate(preset.bitrate);
      if (selectedFormat === 'ac3' && preset.sampleRate === '22050') {
        setSampleRate('44100');
      } else if (selectedFormat === 'opus' && preset.sampleRate !== 'original') {
        setSampleRate('48000');
      } else {
        setSampleRate(preset.sampleRate);
      }
    }
  };

  const handleToggleWhatsappVoice = () => {
    const next = !whatsappVoice;
    setWhatsappVoice(next);
    if (next) {
      setSelectedFormat('opus');
      setSelectedPreset('whatsapp');
      setBitrate('48k');
      setSampleRate('48000');
      setChannels('1');
      setQueue((prev) =>
        prev.map((item) =>
          item.status === 'pending' || item.status === 'error'
            ? { ...item, status: 'pending', targetFormat: 'opus', error: undefined }
            : item,
        ),
      );
    } else {
      setSelectedPreset('balanced');
      setBitrate('192k');
      setSampleRate('original');
      setChannels('original');
    }
  };

  const addFiles = (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    const newItems: QueueItem[] = incoming.map((file) => ({
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      file,
      isVideo: isVideoFile(file),
      duration: null,
      targetFormat: selectedFormat,
      status: 'pending',
      progress: 0,
    }));

    setQueue((prev) => [...prev, ...newItems]);

    // Probe durations asynchronously
    newItems.forEach((item) => {
      probeMediaDuration(item.file).then((dur) => {
        if (dur !== null) {
          setQueue((prev) =>
            prev.map((q) => (q.id === item.id ? { ...q, duration: dur } : q)),
          );
        }
      });
    });
  };

  const removeItem = (id: string) => {
    if (playingId === id) {
      previewAudioRef.current?.pause();
      setPlayingId(null);
    }
    setQueue((prev) => {
      const target = prev.find((q) => q.id === id);
      if (target?.result?.url) {
        URL.revokeObjectURL(target.result.url);
      }
      if (target?.previewUrl) {
        URL.revokeObjectURL(target.previewUrl);
      }
      return prev.filter((q) => q.id !== id);
    });
  };

  const clearQueue = () => {
    if (isRunning) return;
    previewAudioRef.current?.pause();
    setPlayingId(null);
    queue.forEach((q) => {
      if (q.result?.url) URL.revokeObjectURL(q.result.url);
      if (q.previewUrl) URL.revokeObjectURL(q.previewUrl);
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
              previewError: undefined,
              targetFormat: selectedFormat,
            }
          : q,
      ),
    );
  };

  const togglePreview = async (item: QueueItem) => {
    if (!item.result?.url) return;
    if (playingId === item.id) {
      previewAudioRef.current?.pause();
      setPlayingId(null);
      return;
    }
    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
      setPlayingId(null);
    }

    const spec = FORMAT_MAP[item.targetFormat];
    let playUrl = item.previewUrl || item.result.url;

    if (!spec.browserPlayable && !item.previewUrl) {
      if (isRunning) {
        setQueue((prev) =>
          prev.map((q) => (q.id === item.id ? { ...q, previewError: t.previewBusy } : q)),
        );
        return;
      }
      setLoadingPreviewId(item.id);
      setQueue((prev) =>
        prev.map((q) => (q.id === item.id ? { ...q, previewError: undefined } : q)),
      );
      try {
        playUrl = await ffmpegEngine.createPreviewUrl(item.result.blob, item.result.fileName);
        setQueue((prev) =>
          prev.map((q) => (q.id === item.id ? { ...q, previewUrl: playUrl } : q)),
        );
      } catch {
        setLoadingPreviewId(null);
        setQueue((prev) =>
          prev.map((q) => (q.id === item.id ? { ...q, previewError: t.previewFailed } : q)),
        );
        return;
      } finally {
        setLoadingPreviewId(null);
      }
    }

    const audio = new Audio(playUrl);
    audio.onended = () => setPlayingId(null);
    audio.onerror = () => {
      setPlayingId(null);
      setQueue((prev) =>
        prev.map((q) => (q.id === item.id ? { ...q, previewError: t.previewFailed } : q)),
      );
    };
    previewAudioRef.current = audio;
    try {
      await audio.play();
      setPlayingId(item.id);
      setQueue((prev) =>
        prev.map((q) => (q.id === item.id ? { ...q, previewError: undefined } : q)),
      );
    } catch {
      setPlayingId(null);
      setQueue((prev) =>
        prev.map((q) => (q.id === item.id ? { ...q, previewError: t.previewFailed } : q)),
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
            ? { ...q, status: 'converting', progress: 2, error: undefined }
            : q,
        ),
      );

      const settings: ConversionSettings = {
        format: item.targetFormat,
        bitrate,
        sampleRate,
        channels,
        volume,
        normalize,
        speed,
        pitchSemitones,
        trimSilence,
        whatsappVoice,
        metadata: {
          title: metaTitle,
          artist: metaArtist,
          album: metaAlbum,
        },
      };

      try {
        const result = await ffmpegEngine.convertAudio(item.file, settings, (pct) => {
          setQueue((prev) =>
            prev.map((q) =>
              q.id === item.id && q.status === 'converting'
                ? { ...q, progress: Math.max(2, pct) }
                : q,
            ),
          );
        });

        setQueue((prev) =>
          prev.map((q) =>
            q.id === item.id
              ? { ...q, status: 'done', progress: 100, result }
              : q,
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
      );
    } finally {
      setIsZipping(false);
    }
  };

  const ArrowIcon = lang === 'he' ? ArrowLeft : ArrowRight;

  return (
    <div className="space-y-6">
      {/* Step 1: Format Factory Style Format Grid */}
      <section className="ff-card rounded-2xl p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold">{t.chooseFormat}</h2>
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium"
            style={{
              background: 'var(--accent-soft)',
              color: 'var(--accent)',
            }}
          >
            <Film className="h-3.5 w-3.5" />
            {t.videoHint}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
          {AUDIO_FORMATS.map((fmt) => {
            const active = selectedFormat === fmt.id;
            const catLabel =
              fmt.category === 'lossless'
                ? t.formatCatLossless
                : fmt.category === 'popular'
                  ? t.formatCatPopular
                  : t.formatCatExtra;

            return (
              <button
                key={fmt.id}
                type="button"
                onClick={() => handleSelectFormat(fmt.id)}
                className="group relative flex flex-col items-start rounded-xl border p-3.5 text-start transition-all cursor-pointer"
                style={{
                  background: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                  borderColor: active ? 'var(--accent)' : 'var(--border-color)',
                  boxShadow: active ? '0 0 0 2px var(--accent-ring)' : 'none',
                }}
              >
                <div className="mb-2 flex w-full items-center justify-between gap-2">
                  <span
                    className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-xs font-extrabold text-white shadow-xs"
                    style={{ background: fmt.accentColor }}
                  >
                    → {fmt.label}
                  </span>
                  {active ? (
                    <span
                      className="flex h-5 w-5 items-center justify-center rounded-full text-white"
                      style={{ background: 'var(--accent)' }}
                    >
                      <Check className="h-3 w-3" />
                    </span>
                  ) : (
                    <span
                      className="text-[10px] font-semibold"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {catLabel}
                    </span>
                  )}
                </div>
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

      {/* Step 2: Dropzone + Output Settings side by side on desktop */}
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
            className="flex min-h-[210px] flex-1 cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-6 text-center transition-all"
            style={{
              borderColor: isDragging ? 'var(--accent)' : 'var(--border-color)',
              background: isDragging ? 'var(--accent-soft)' : 'var(--bg-subtle)',
            }}
          >
            <div
              className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl shadow-sm"
              style={{
                background: 'var(--bg-card)',
                color: 'var(--accent)',
              }}
            >
              <Upload className="h-7 w-7" />
            </div>
            <p className="text-base font-bold">{t.dropTitle}</p>
            <p
              className="mt-1 max-w-md text-xs leading-relaxed"
              style={{ color: 'var(--text-muted)' }}
            >
              {t.dropSubtitle}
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
              {t.browseFiles}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="audio/*,video/*,.mp3,.wav,.flac,.m4a,.m4r,.aac,.ogg,.opus,.wma,.aiff,.ac3,.caf,.mp2,.mka,.mp4,.mkv,.webm,.mov,.avi"
              className="hidden"
              onChange={(e) => {
                if (e.target.files) addFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </div>
        </section>

        {/* Output Settings */}
        <section className="ff-card rounded-2xl p-5 lg:col-span-5">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-base font-bold">
              <SlidersHorizontal className="h-4 w-4" style={{ color: 'var(--accent)' }} />
              {t.settingsTitle}
            </h2>
            <span
              className="rounded-lg px-2.5 py-0.5 text-xs font-extrabold text-white"
              style={{ background: currentSpec.accentColor }}
            >
              {currentSpec.label}
            </span>
          </div>

          {/* One-Click WhatsApp Voice Note Preset */}
          <button
            type="button"
            onClick={handleToggleWhatsappVoice}
            className="mb-3 flex w-full items-center justify-between rounded-xl border px-3 py-2 text-xs font-bold transition cursor-pointer"
            style={{
              background: whatsappVoice ? 'var(--success-soft)' : 'var(--bg-subtle)',
              borderColor: whatsappVoice ? 'var(--success)' : 'var(--border-color)',
              color: whatsappVoice ? 'var(--success)' : 'var(--text-main)',
            }}
          >
            <span>🎙️ {t.whatsappPreset}</span>
            {whatsappVoice && <Check className="h-4 w-4 shrink-0" />}
          </button>

          {whatsappVoice ? (
            <div
              className="rounded-xl border p-3 text-xs leading-relaxed"
              style={{
                background: 'var(--success-soft)',
                borderColor: 'var(--border-color)',
                color: 'var(--success)',
              }}
            >
              {t.whatsappActiveNote}
            </div>
          ) : currentSpec.lossless ? (
            <div
              className="rounded-xl border p-3.5 text-xs leading-relaxed"
              style={{
                background: 'var(--success-soft)',
                borderColor: 'var(--border-color)',
                color: 'var(--success)',
              }}
            >
              <div className="flex items-center gap-2 font-bold">
                <Sparkles className="h-4 w-4 shrink-0" />
                {t.losslessNotice}
              </div>
            </div>
          ) : (
            <div>
              {selectedFormat === 'm4r' && (
                <div
                  className="mb-2.5 rounded-xl border p-2.5 text-[11px] font-semibold"
                  style={{
                    background: 'var(--accent-soft)',
                    borderColor: 'var(--border-color)',
                    color: 'var(--accent)',
                  }}
                >
                  📱 {t.m4rNotice}
                </div>
              )}
              <label
                className="mb-2 block text-xs font-bold"
                style={{ color: 'var(--text-muted)' }}
              >
                {t.qualityPreset}
              </label>
              <div className="grid grid-cols-2 gap-2">
                {QUALITY_PRESETS.map((preset) => {
                  const active = selectedPreset === preset.id && bitrate === preset.bitrate;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleSelectPreset(preset.id)}
                      className="rounded-xl border px-3 py-2 text-start transition cursor-pointer"
                      style={{
                        background: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                        borderColor: active ? 'var(--accent)' : 'var(--border-color)',
                      }}
                    >
                      <div className="text-xs font-bold">
                        {lang === 'he' ? preset.labelHe : preset.labelEn}
                      </div>
                      <div
                        className="text-[11px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {lang === 'he' ? preset.hintHe : preset.hintEn}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Advanced Drawer Toggle */}
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="mt-4 flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-semibold transition cursor-pointer"
            style={{
              background: 'var(--bg-subtle)',
              color: 'var(--text-main)',
            }}
          >
            <span className="flex items-center gap-2">
              <span>{t.advancedToggle}</span>
              {(sampleRate !== 'original' ||
                channels !== 'original' ||
                volume !== 100 ||
                normalize ||
                speed !== 1 ||
                pitchSemitones !== 0 ||
                trimSilence ||
                Boolean(metaTitle.trim() || metaArtist.trim() || metaAlbum.trim())) && (
                <span
                  className="rounded-full px-2 py-0.5 text-[10px] font-bold"
                  style={{
                    background: 'var(--accent-soft)',
                    color: 'var(--accent)',
                  }}
                >
                  {t.advancedActive}
                </span>
              )}
            </span>
            {showAdvanced ? (
              <ChevronUp className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
          </button>

          {showAdvanced && (
            <div className="mt-3 space-y-3 border-t pt-3" style={{ borderColor: 'var(--border-color)' }}>
              <div className="grid grid-cols-2 gap-2.5">
                {!currentSpec.lossless && (
                  <div>
                    <label
                      className="mb-1 block text-[11px] font-semibold"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {t.bitrate}
                    </label>
                    <select
                      value={bitrate}
                      onChange={(e) => setBitrate(e.target.value)}
                      className="ff-input w-full px-2.5 py-1.5 text-xs"
                    >
                      {BITRATE_OPTIONS.map((b) => (
                        <option key={b} value={b}>
                          {b}bps
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className={currentSpec.lossless ? 'col-span-2' : ''}>
                  <label
                    className="mb-1 block text-[11px] font-semibold"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {t.sampleRate}
                  </label>
                  <select
                    value={sampleRate}
                    onChange={(e) => setSampleRate(e.target.value)}
                    className="ff-input w-full px-2.5 py-1.5 text-xs"
                  >
                    {SAMPLE_RATE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {lang === 'he' ? opt.labelHe : opt.labelEn}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Channels */}
              <div>
                <label
                  className="mb-1 block text-[11px] font-semibold"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t.channels}
                </label>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      ['original', t.channelsOriginal],
                      ['2', t.channelsStereo],
                      ['1', t.channelsMono],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setChannels(val)}
                      className="rounded-lg border py-1.5 text-xs font-semibold transition cursor-pointer"
                      style={{
                        background:
                          channels === val ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                        borderColor:
                          channels === val ? 'var(--accent)' : 'var(--border-color)',
                        color: channels === val ? 'var(--accent)' : 'var(--text-main)',
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Volume */}
              <div>
                <div className="mb-1 flex items-center justify-between text-[11px] font-semibold">
                  <span className="flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                    <Volume2 className="h-3.5 w-3.5" />
                    {t.volume}
                  </span>
                  <span style={{ color: 'var(--accent)' }}>{volume}%</span>
                </div>
                <input
                  type="range"
                  min={50}
                  max={200}
                  step={5}
                  value={volume}
                  onChange={(e) => setVolume(Number(e.target.value))}
                  className="w-full"
                />
              </div>

              {/* Speed & Pitch */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="mb-1 flex items-center justify-between text-[11px] font-semibold">
                    <span style={{ color: 'var(--text-muted)' }}>{t.speedLabel}</span>
                    <span dir="ltr" style={{ color: 'var(--accent)' }}>
                      {speed.toFixed(2)}×
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={2.0}
                    step={0.05}
                    value={speed}
                    onChange={(e) => setSpeed(Number(e.target.value))}
                    className="w-full"
                  />
                </div>
                <div>
                  <div className="mb-1 flex items-center justify-between text-[11px] font-semibold">
                    <span style={{ color: 'var(--text-muted)' }}>{t.pitchLabel}</span>
                    <span dir="ltr" style={{ color: 'var(--accent)' }}>
                      {pitchSemitones > 0 ? `+${pitchSemitones}` : pitchSemitones} st
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-6}
                    max={6}
                    step={1}
                    value={pitchSemitones}
                    onChange={(e) => setPitchSemitones(Number(e.target.value))}
                    className="w-full"
                  />
                </div>
              </div>

              {/* Normalize & Auto-Trim Silence */}
              <label className="flex cursor-pointer items-center gap-2 text-xs font-medium">
                <input
                  type="checkbox"
                  checked={normalize}
                  onChange={(e) => setNormalize(e.target.checked)}
                  className="h-4 w-4 rounded"
                />
                <span>{t.normalize}</span>
              </label>

              <label className="flex cursor-pointer items-center gap-2 text-xs font-medium">
                <input
                  type="checkbox"
                  checked={trimSilence}
                  onChange={(e) => setTrimSilence(e.target.checked)}
                  className="h-4 w-4 rounded"
                />
                <span>{t.trimSilenceLabel}</span>
              </label>

              {/* Metadata */}
              <div className="space-y-1.5 pt-1">
                <div
                  className="text-[11px] font-bold"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t.metadataTitle}
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <input
                    type="text"
                    placeholder={t.metaSongTitle}
                    value={metaTitle}
                    onChange={(e) => setMetaTitle(e.target.value)}
                    className="ff-input px-2 py-1.5 text-xs"
                  />
                  <input
                    type="text"
                    placeholder={t.metaArtist}
                    value={metaArtist}
                    onChange={(e) => setMetaArtist(e.target.value)}
                    className="ff-input px-2 py-1.5 text-xs"
                  />
                  <input
                    type="text"
                    placeholder={t.metaAlbum}
                    value={metaAlbum}
                    onChange={(e) => setMetaAlbum(e.target.value)}
                    className="ff-input px-2 py-1.5 text-xs"
                  />
                </div>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Step 3: Batch Conversion Queue */}
      <section className="ff-card rounded-2xl p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <h2 className="text-base font-bold">{t.queueTitle}</h2>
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
                className="inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold text-white transition cursor-pointer"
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
                className="inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold text-white shadow-sm transition cursor-pointer"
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
            {t.emptyQueue}
          </div>
        ) : (
          <div className="space-y-2.5">
            {queue.map((item) => {
              const targetSpec = FORMAT_MAP[item.targetFormat];
              const srcExt = getFileExtension(item.file.name).toUpperCase() || 'FILE';
              const isPlaying = playingId === item.id;

              return (
                <div
                  key={item.id}
                  className="ff-subtle rounded-xl p-3.5 transition"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    {/* File Info */}
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <div
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
                        style={{
                          background: item.isVideo
                            ? 'var(--warning-soft)'
                            : 'var(--accent-soft)',
                          color: item.isVideo ? 'var(--warning)' : 'var(--accent)',
                        }}
                      >
                        {item.isVideo ? (
                          <Film className="h-5 w-5" />
                        ) : (
                          <Music className="h-5 w-5" />
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-sm font-bold">
                            {item.file.name}
                          </span>
                          {item.isVideo && (
                            <span
                              className="rounded-md px-1.5 py-0.5 text-[10px] font-bold"
                              style={{
                                background: 'var(--warning-soft)',
                                color: 'var(--warning)',
                              }}
                            >
                              {t.videoExtractBadge}
                            </span>
                          )}
                        </div>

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
                          <span>• {formatBytes(item.file.size)}</span>
                          {item.duration !== null && (
                            <span>• {formatTime(item.duration)}</span>
                          )}
                          {item.result && (
                            <span style={{ color: 'var(--success)' }}>
                              → {formatBytes(item.result.size)}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Status & Actions */}
                    <div className="flex items-center gap-2">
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
                          <button
                            type="button"
                            disabled={loadingPreviewId === item.id}
                            onClick={() => togglePreview(item)}
                            className="ff-btn-secondary inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-60"
                          >
                            {loadingPreviewId === item.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : isPlaying ? (
                              <Square className="h-3.5 w-3.5" />
                            ) : (
                              <Play className="h-3.5 w-3.5" />
                            )}
                            <span>
                              {loadingPreviewId === item.id
                                ? t.previewLoading
                                : isPlaying
                                  ? t.stopPreview
                                  : t.preview}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              triggerSingleDownload(
                                item.result!.url,
                                item.result!.fileName,
                              )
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
                        className="rounded-lg p-1.5 transition hover:opacity-80 disabled:opacity-30 cursor-pointer"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  {/* Progress Bar */}
                  {(item.status === 'converting' || item.status === 'done') && (
                    <div
                      className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full"
                      style={{ background: 'var(--bg-card)' }}
                    >
                      <div
                        className="h-full rounded-full transition-all duration-200"
                        style={{
                          width: `${item.status === 'done' ? 100 : item.progress}%`,
                          background:
                            item.status === 'done'
                              ? 'var(--success)'
                              : 'var(--accent)',
                        }}
                      />
                    </div>
                  )}

                  {/* Error detail */}
                  {item.status === 'error' && item.error && (
                    <div
                      className="mt-2 flex items-center gap-1.5 text-xs"
                      style={{ color: 'var(--danger)' }}
                    >
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span className="break-words">{item.error}</span>
                    </div>
                  )}
                  {item.previewError && (
                    <div
                      className="mt-2 flex items-center gap-1.5 text-xs"
                      style={{ color: 'var(--warning)' }}
                    >
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span>{item.previewError}</span>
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
