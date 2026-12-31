import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ArrowRight,
  Check,
  Download,
  Eye,
  FlipHorizontal2,
  FlipVertical2,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  Play,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { Lang, translations } from '../i18n/translations';
import { formatBytes, getFileExtension } from '../engine/formats';
import {
  IMAGE_FORMATS,
  IMAGE_FORMAT_MAP,
  ImageConversionResult,
  ImageConvertSettings,
  ImageFormatId,
  ResizeMode,
  convertImageFile,
  detectAppleHeic,
  generatePreviewThumbnail,
  isHeicByNameOrMime,
} from '../engine/imageConverter';
import {
  DirectoryHandleLike,
  isDirectoryPickerSupported,
  pickBrowserDirectory,
  saveBlobToDirectory,
} from '../engine/urlDownloader';
import { downloadAsZip, triggerSingleDownload } from '../engine/zipExporter';

interface ImageQueueItem {
  id: string;
  file: File;
  isHeic: boolean;
  thumbUrl: string | null;
  srcWidth: number | null;
  srcHeight: number | null;
  targetFormat: ImageFormatId;
  status: 'pending' | 'converting' | 'done' | 'error';
  progress: number;
  savedFolderPath?: string;
  result?: ImageConversionResult;
  error?: string;
}

interface ImageConverterTabProps {
  lang: Lang;
}

export function ImageConverterTab({ lang }: ImageConverterTabProps) {
  const t = translations[lang];
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [selectedFormat, setSelectedFormat] = useState<ImageFormatId>('jpg');
  const [quality, setQuality] = useState(92);
  const [resizeMode, setResizeMode] = useState<ResizeMode>('original');
  const [maxWidth, setMaxWidth] = useState(1920);
  const [customWidth, setCustomWidth] = useState(1920);
  const [customHeight, setCustomHeight] = useState(1080);
  const [keepAspect, setKeepAspect] = useState(true);
  const [rotate, setRotate] = useState<0 | 90 | 180 | 270>(0);
  const [flipH, setFlipH] = useState(false);
  const [flipV, setFlipV] = useState(false);
  const [backgroundColor, setBackgroundColor] = useState('#ffffff');

  const [browserDir, setBrowserDir] = useState<DirectoryHandleLike | null>(null);
  const [queue, setQueue] = useState<ImageQueueItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [isZipping, setIsZipping] = useState(false);
  const [previewModal, setPreviewModal] = useState<{
    url: string;
    title: string;
    meta: string;
  } | null>(null);

  const queueRef = useRef<ImageQueueItem[]>(queue);
  queueRef.current = queue;

  const currentSpec = IMAGE_FORMAT_MAP[selectedFormat];
  const dirPickerSupported = isDirectoryPickerSupported();
  const ArrowIcon = lang === 'he' ? ArrowLeft : ArrowRight;

  useEffect(() => {
    return () => {
      queueRef.current.forEach((item) => {
        if (item.thumbUrl) URL.revokeObjectURL(item.thumbUrl);
        if (item.result?.url) URL.revokeObjectURL(item.result.url);
      });
    };
  }, []);

  useEffect(() => {
    if (!previewModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewModal(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewModal]);

  const handleSelectFormat = (fmt: ImageFormatId) => {
    setSelectedFormat(fmt);
    setQueue((prev) =>
      prev.map((q) =>
        q.status === 'pending' || q.status === 'error'
          ? { ...q, status: 'pending', targetFormat: fmt, error: undefined }
          : q,
      ),
    );
  };

  const applyQuickPreset = (
    preset: 'heic-jpg' | 'heic-png' | 'web-webp' | 'win-ico',
  ) => {
    if (preset === 'heic-jpg') {
      handleSelectFormat('jpg');
      setQuality(92);
      setResizeMode('original');
    } else if (preset === 'heic-png') {
      handleSelectFormat('png');
      setResizeMode('original');
    } else if (preset === 'web-webp') {
      handleSelectFormat('webp');
      setQuality(84);
      setResizeMode('max-width');
      setMaxWidth(1920);
    } else if (preset === 'win-ico') {
      handleSelectFormat('ico');
      setResizeMode('original');
    }
  };

  const addFiles = (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    const created: ImageQueueItem[] = incoming.map((file) => ({
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      file,
      isHeic: isHeicByNameOrMime(file),
      thumbUrl: null,
      srcWidth: null,
      srcHeight: null,
      targetFormat: selectedFormat,
      status: 'pending',
      progress: 0,
    }));

    setQueue((prev) => [...prev, ...created]);

    // Detect Apple HEIC magic bytes & generate thumbnails asynchronously
    created.forEach((item) => {
      (async () => {
        const heicDetected = item.isHeic || (await detectAppleHeic(item.file));
        if (heicDetected !== item.isHeic) {
          setQueue((prev) =>
            prev.map((q) => (q.id === item.id ? { ...q, isHeic: heicDetected } : q)),
          );
        }
        const thumb = await generatePreviewThumbnail(item.file, heicDetected);
        if (thumb) {
          setQueue((prev) =>
            prev.map((q) =>
              q.id === item.id
                ? {
                    ...q,
                    thumbUrl: thumb.url,
                    srcWidth: thumb.width,
                    srcHeight: thumb.height,
                  }
                : q,
            ),
          );
        }
      })();
    });
  };

  const removeItem = (id: string) => {
    setQueue((prev) => {
      const target = prev.find((q) => q.id === id);
      if (target?.thumbUrl) URL.revokeObjectURL(target.thumbUrl);
      if (target?.result?.url) URL.revokeObjectURL(target.result.url);
      return prev.filter((q) => q.id !== id);
    });
  };

  const clearQueue = () => {
    if (isRunning) return;
    queue.forEach((q) => {
      if (q.thumbUrl) URL.revokeObjectURL(q.thumbUrl);
      if (q.result?.url) URL.revokeObjectURL(q.result.url);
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

  const handleConvertAll = async () => {
    const toProcess = queue.filter((q) => q.status === 'pending' || q.status === 'error');
    if (toProcess.length === 0) return;

    setIsRunning(true);

    for (const item of toProcess) {
      setQueue((prev) =>
        prev.map((q) =>
          q.id === item.id
            ? { ...q, status: 'converting', progress: 8, error: undefined }
            : q,
        ),
      );

      const settings: ImageConvertSettings = {
        format: item.targetFormat,
        quality,
        resizeMode,
        maxWidth,
        customWidth,
        customHeight,
        keepAspect,
        rotate,
        flipH,
        flipV,
        backgroundColor,
      };

      try {
        const result = await convertImageFile(item.file, settings, item.isHeic, (pct) => {
          setQueue((prev) =>
            prev.map((q) =>
              q.id === item.id && q.status === 'converting'
                ? { ...q, progress: Math.max(8, pct) }
                : q,
            ),
          );
        });

        let savedFolderPath: string | undefined;
        if (browserDir) {
          savedFolderPath = await saveBlobToDirectory(
            browserDir,
            result.fileName,
            result.blob,
          );
        }

        setQueue((prev) =>
          prev.map((q) =>
            q.id === item.id
              ? {
                  ...q,
                  status: 'done',
                  progress: 100,
                  srcWidth: result.srcWidth,
                  srcHeight: result.srcHeight,
                  thumbUrl: q.thumbUrl || result.url,
                  savedFolderPath,
                  result,
                }
              : q,
          ),
        );
      } catch (err) {
        const rawErr = err instanceof Error ? err.message : String(err);
        const friendlyErr =
          rawErr === 'AVIF_UNSUPPORTED' ? t.imgAvifUnsupported : rawErr;
        setQueue((prev) =>
          prev.map((q) =>
            q.id === item.id
              ? {
                  ...q,
                  status: 'error',
                  progress: 0,
                  error: friendlyErr,
                }
              : q,
          ),
        );
      }
    }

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
        'FormatFactory-Images',
      );
    } finally {
      setIsZipping(false);
    }
  };

  const hasTransform = rotate !== 0 || flipH || flipV;

  return (
    <div className="space-y-6">
      {/* Apple HEIC Spotlight Banner + Quick Presets */}
      <section
        className="ff-card relative overflow-hidden rounded-2xl p-5"
        style={{
          backgroundImage:
            'linear-gradient(135deg, var(--accent-soft) 0%, transparent 55%)',
        }}
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-extrabold text-white shadow-xs"
                style={{
                  background:
                    'linear-gradient(135deg, var(--accent) 0%, var(--secondary-accent) 100%)',
                }}
              >
                <Smartphone className="h-3.5 w-3.5" />
                {t.imgApplePill}
              </span>
              <span
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold"
                style={{
                  background: 'var(--success-soft)',
                  color: 'var(--success)',
                }}
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                {t.imgPrivacyExif}
              </span>
            </div>
            <h2 className="text-lg font-extrabold tracking-tight">{t.imgHeroTitle}</h2>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              {t.imgHeroDesc}
            </p>
          </div>
        </div>

        {/* One-Click Apple / Web Quick Presets */}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold" style={{ color: 'var(--text-muted)' }}>
            {t.imgQuickPresets}
          </span>
          {(
            [
              ['heic-jpg', t.imgPresetHeicJpg, selectedFormat === 'jpg' && resizeMode === 'original'],
              ['heic-png', t.imgPresetHeicPng, selectedFormat === 'png' && resizeMode === 'original'],
              ['web-webp', t.imgPresetWebp, selectedFormat === 'webp' && resizeMode === 'max-width'],
              ['win-ico', t.imgPresetIco, selectedFormat === 'ico'],
            ] as const
          ).map(([id, label, isActive]) => (
            <button
              key={id}
              type="button"
              onClick={() => applyQuickPreset(id)}
              className="rounded-xl border px-3 py-1.5 text-xs font-bold transition cursor-pointer"
              style={{
                background: isActive ? 'var(--accent)' : 'var(--bg-card)',
                borderColor: isActive ? 'var(--accent)' : 'var(--border-color)',
                color: isActive ? 'var(--accent-text)' : 'var(--text-main)',
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </section>

      {/* Output Image Format Tiles */}
      <section className="ff-card rounded-2xl p-5">
        <h3 className="mb-3.5 text-base font-bold">{t.imgChooseFormat}</h3>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          {IMAGE_FORMATS.map((fmt) => {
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

      {/* Dropzone + Image Settings */}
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
              <ImageIcon className="h-7 w-7" />
            </div>
            <p className="text-base font-bold">{t.imgDropTitle}</p>
            <p
              className="mt-1 max-w-md text-xs leading-relaxed"
              style={{ color: 'var(--text-muted)' }}
            >
              {t.imgDropSubtitle}
            </p>
            <div className="mt-3 flex flex-wrap justify-center gap-1.5 text-[11px] font-mono font-bold">
              {['.HEIC', '.HEIF', '.JPG', '.PNG', '.WEBP', '.AVIF', '.BMP', '.SVG'].map(
                (ext) => (
                  <span
                    key={ext}
                    className="rounded-md px-2 py-0.5"
                    style={{
                      background:
                        ext === '.HEIC' || ext === '.HEIF'
                          ? 'var(--accent-soft)'
                          : 'var(--bg-card)',
                      color:
                        ext === '.HEIC' || ext === '.HEIF'
                          ? 'var(--accent)'
                          : 'var(--text-muted)',
                    }}
                  >
                    {ext}
                  </span>
                ),
              )}
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                fileInputRef.current?.click();
              }}
              className="ff-btn-primary mt-4 inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold shadow-sm cursor-pointer"
            >
              <Upload className="h-4 w-4" />
              {t.imgBrowseBtn}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".heic,.heif,.hif,image/heic,image/heif,image/*"
              className="hidden"
              onChange={(e) => {
                if (e.target.files) addFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </div>
        </section>

        {/* Image Settings */}
        <section className="ff-card space-y-4 rounded-2xl p-5 lg:col-span-5">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-base font-bold">
              <SlidersHorizontal className="h-4 w-4" style={{ color: 'var(--accent)' }} />
              {t.imgSettingsTitle}
            </h3>
            <span
              className="rounded-lg px-2.5 py-0.5 text-xs font-extrabold text-white"
              style={{ background: currentSpec.accentColor }}
            >
              {currentSpec.label}
            </span>
          </div>

          {/* Quality Slider */}
          {currentSpec.lossless ? (
            <div
              className="flex items-center gap-2 rounded-xl border p-3 text-xs font-bold"
              style={{
                background: 'var(--success-soft)',
                borderColor: 'var(--border-color)',
                color: 'var(--success)',
              }}
            >
              <Sparkles className="h-4 w-4 shrink-0" />
              {t.imgLosslessNote}
            </div>
          ) : (
            <div>
              <div className="mb-1 flex items-center justify-between text-xs font-bold">
                <span style={{ color: 'var(--text-muted)' }}>{t.imgQuality}</span>
                <span style={{ color: 'var(--accent)' }}>{quality}%</span>
              </div>
              <input
                type="range"
                min={10}
                max={100}
                step={2}
                value={quality}
                onChange={(e) => setQuality(Number(e.target.value))}
                className="w-full"
              />
              <div className="mt-1 flex justify-between text-[10px]" style={{ color: 'var(--text-muted)' }}>
                <span>50% (Small)</span>
                <span>85% (Balanced)</span>
                <span>92–100% (Max)</span>
              </div>
            </div>
          )}

          {/* Resize Options */}
          <div>
            <label
              className="mb-1.5 block text-xs font-bold"
              style={{ color: 'var(--text-muted)' }}
            >
              {t.imgResizeLabel}
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  ['original', t.imgResizeOriginal],
                  ['max-width', t.imgResizeMaxWidth],
                  ['custom', t.imgResizeCustom],
                ] as const
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setResizeMode(m)}
                  className="rounded-lg border py-1.5 text-xs font-bold transition cursor-pointer"
                  style={{
                    background:
                      resizeMode === m ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                    borderColor:
                      resizeMode === m ? 'var(--accent)' : 'var(--border-color)',
                    color: resizeMode === m ? 'var(--accent)' : 'var(--text-main)',
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            {resizeMode === 'max-width' && (
              <div className="mt-2 grid grid-cols-4 gap-1.5">
                {[3840, 1920, 1280, 800].map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => setMaxWidth(w)}
                    className="rounded-lg border py-1 text-[11px] font-bold cursor-pointer"
                    style={{
                      background:
                        maxWidth === w ? 'var(--accent)' : 'var(--bg-subtle)',
                      borderColor:
                        maxWidth === w ? 'var(--accent)' : 'var(--border-color)',
                      color: maxWidth === w ? 'var(--accent-text)' : 'var(--text-main)',
                    }}
                  >
                    {w}px
                  </button>
                ))}
              </div>
            )}

            {resizeMode === 'custom' && (
              <div className="mt-2 space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label
                      className="mb-0.5 block text-[10px] font-semibold"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {t.imgWidth}
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={12000}
                      value={customWidth}
                      onChange={(e) => setCustomWidth(Number(e.target.value))}
                      className="ff-input w-full px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label
                      className="mb-0.5 block text-[10px] font-semibold"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {t.imgHeight}
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={12000}
                      value={customHeight}
                      onChange={(e) => setCustomHeight(Number(e.target.value))}
                      className="ff-input w-full px-2.5 py-1.5 text-xs"
                    />
                  </div>
                </div>
                <label className="flex cursor-pointer items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={keepAspect}
                    onChange={(e) => setKeepAspect(e.target.checked)}
                    className="h-3.5 w-3.5 rounded"
                  />
                  <span>{t.imgKeepAspect}</span>
                </label>
              </div>
            )}
          </div>

          {/* Rotate & Flip */}
          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs font-bold">
              <span style={{ color: 'var(--text-muted)' }}>{t.imgTransformLabel}</span>
              {hasTransform && (
                <button
                  type="button"
                  onClick={() => {
                    setRotate(0);
                    setFlipH(false);
                    setFlipV(false);
                  }}
                  className="text-[11px] font-semibold hover:underline cursor-pointer"
                  style={{ color: 'var(--accent)' }}
                >
                  {t.imgResetTransform}
                </button>
              )}
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() =>
                  setRotate((r) => (((r + 90) % 360) as 0 | 90 | 180 | 270))
                }
                className="ff-btn-secondary inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-xs font-bold cursor-pointer"
              >
                <RotateCw className="h-3.5 w-3.5" />
                {rotate > 0 ? `${rotate}°` : t.imgRotate90}
              </button>
              <button
                type="button"
                onClick={() => setFlipH((v) => !v)}
                className="inline-flex items-center justify-center gap-1 rounded-lg border py-1.5 text-xs font-bold cursor-pointer"
                style={{
                  background: flipH ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                  borderColor: flipH ? 'var(--accent)' : 'var(--border-color)',
                  color: flipH ? 'var(--accent)' : 'var(--text-main)',
                }}
              >
                <FlipHorizontal2 className="h-3.5 w-3.5" />
                {t.imgFlipH}
              </button>
              <button
                type="button"
                onClick={() => setFlipV((v) => !v)}
                className="inline-flex items-center justify-center gap-1 rounded-lg border py-1.5 text-xs font-bold cursor-pointer"
                style={{
                  background: flipV ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                  borderColor: flipV ? 'var(--accent)' : 'var(--border-color)',
                  color: flipV ? 'var(--accent)' : 'var(--text-main)',
                }}
              >
                <FlipVertical2 className="h-3.5 w-3.5" />
                {t.imgFlipV}
              </button>
            </div>
          </div>

          {/* Background color for JPG/BMP */}
          {!currentSpec.supportsAlpha && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
                {t.imgBgColor}
              </span>
              <div className="flex items-center gap-1.5">
                {['#ffffff', '#000000'].map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setBackgroundColor(c)}
                    className="h-6 w-6 rounded-md border cursor-pointer"
                    style={{
                      background: c,
                      borderColor:
                        backgroundColor === c ? 'var(--accent)' : 'var(--border-color)',
                      boxShadow:
                        backgroundColor === c ? '0 0 0 2px var(--accent-ring)' : 'none',
                    }}
                  />
                ))}
                <input
                  type="color"
                  value={backgroundColor}
                  onChange={(e) => setBackgroundColor(e.target.value)}
                  className="h-6 w-7 cursor-pointer rounded border-0 bg-transparent p-0"
                />
              </div>
            </div>
          )}

          {/* Direct Save Folder (Chrome/Edge) */}
          {dirPickerSupported && (
            <div
              className="border-t pt-3"
              style={{ borderColor: 'var(--border-color)' }}
            >
              <div className="mb-1.5 text-[11px] font-bold" style={{ color: 'var(--text-muted)' }}>
                {t.imgAutoSaveFolder}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    const dir = await pickBrowserDirectory();
                    if (dir) setBrowserDir(dir);
                  }}
                  className="ff-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold cursor-pointer"
                >
                  <FolderOpen className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
                  {t.urlPickFolder}
                </button>
                {browserDir ? (
                  <span
                    className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-bold"
                    style={{
                      background: 'var(--success-soft)',
                      color: 'var(--success)',
                    }}
                  >
                    📁 {browserDir.name}
                    <button
                      type="button"
                      onClick={() => setBrowserDir(null)}
                      className="cursor-pointer opacity-75 hover:opacity-100"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ) : (
                  <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {t.imgAutoSaveHint}
                  </span>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Image Conversion Queue */}
      <section className="ff-card rounded-2xl p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <h3 className="text-base font-bold">{t.imgQueueTitle}</h3>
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
            <button
              type="button"
              disabled={isRunning || pendingCount === 0}
              onClick={handleConvertAll}
              className="ff-btn-primary inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold shadow-sm cursor-pointer"
            >
              {isRunning ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              {isRunning
                ? t.converting
                : `${t.convertAll}${pendingCount > 0 ? ` (${pendingCount})` : ''}`}
            </button>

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
            {t.imgEmptyQueue}
          </div>
        ) : (
          <div className="space-y-2.5">
            {queue.map((item) => {
              const targetSpec = IMAGE_FORMAT_MAP[item.targetFormat];
              const srcExt = getFileExtension(item.file.name).toUpperCase() || 'IMG';
              const savedPct =
                item.result && item.file.size > 0
                  ? Math.round(((item.file.size - item.result.size) / item.file.size) * 100)
                  : null;
              const previewSrc = item.result?.url || item.thumbUrl;

              return (
                <div key={item.id} className="ff-subtle rounded-xl p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      {/* Live Thumbnail */}
                      <button
                        type="button"
                        disabled={!previewSrc}
                        onClick={() => {
                          if (!previewSrc) return;
                          setPreviewModal({
                            url: previewSrc,
                            title: item.result?.fileName || item.file.name,
                            meta: item.result
                              ? `${item.result.width}×${item.result.height} • ${formatBytes(item.result.size)}`
                              : `${item.srcWidth ?? '?'}×${item.srcHeight ?? '?'} • ${formatBytes(item.file.size)}`,
                          });
                        }}
                        className="group relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl border cursor-pointer disabled:cursor-default"
                        style={{
                          background: 'var(--bg-card)',
                          borderColor: 'var(--border-color)',
                        }}
                      >
                        {previewSrc ? (
                          <>
                            <img
                              src={previewSrc}
                              alt={item.file.name}
                              className="h-full w-full object-cover"
                            />
                            <span className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition group-hover:opacity-100">
                              <Eye className="h-4 w-4 text-white" />
                            </span>
                          </>
                        ) : (
                          <ImageIcon
                            className="h-5 w-5"
                            style={{ color: 'var(--text-muted)' }}
                          />
                        )}
                      </button>

                      {/* Meta Info */}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-sm font-bold">
                            {item.file.name}
                          </span>
                          {item.isHeic && (
                            <span
                              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-extrabold text-white"
                              style={{
                                background:
                                  'linear-gradient(135deg, #0f172a 0%, #475569 100%)',
                              }}
                            >
                              <Smartphone className="h-2.5 w-2.5" />
                              {t.imgAppleBadge}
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
                          <span dir="ltr">• {formatBytes(item.file.size)}</span>
                          {item.srcWidth && item.srcHeight && (
                            <span dir="ltr">
                              • {item.srcWidth}×{item.srcHeight}
                            </span>
                          )}
                          {item.result && (
                            <span dir="ltr" style={{ color: 'var(--success)' }}>
                              → {formatBytes(item.result.size)} ({item.result.width}×
                              {item.result.height})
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

                        {item.savedFolderPath && (
                          <div
                            className="mt-0.5 text-[11px] font-medium"
                            style={{ color: 'var(--success)' }}
                          >
                            📁 {t.urlSavedTo}{' '}
                            <span dir="ltr" className="font-mono">
                              {item.savedFolderPath}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Actions */}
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
                          {item.isHeic && item.progress < 50
                            ? t.imgDecodingHeic
                            : `${item.progress}%`}
                        </span>
                      )}

                      {item.status === 'done' && item.result && (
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
                          {t.download}
                        </button>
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
                        className="rounded-lg p-1.5 disabled:opacity-30 cursor-pointer"
                        style={{ color: 'var(--text-muted)' }}
                        title={t.remove}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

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
                            item.status === 'done' ? 'var(--success)' : 'var(--accent)',
                        }}
                      />
                    </div>
                  )}

                  {item.status === 'error' && item.error && (
                    <div
                      className="mt-2 flex items-center gap-1.5 text-xs"
                      style={{ color: 'var(--danger)' }}
                    >
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span>{item.error}</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Lightbox Modal */}
      {previewModal && (
        <div
          onClick={() => setPreviewModal(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="ff-card flex max-h-[90vh] max-w-4xl flex-col overflow-hidden rounded-2xl"
          >
            <div
              className="flex items-center justify-between gap-4 border-b px-4 py-3"
              style={{ borderColor: 'var(--border-color)' }}
            >
              <div className="min-w-0">
                <div className="truncate text-sm font-bold">{previewModal.title}</div>
                <div dir="ltr" className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {previewModal.meta}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewModal(null)}
                className="ff-btn-secondary rounded-lg p-1.5 cursor-pointer"
                aria-label={t.imgClose}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex flex-1 items-center justify-center overflow-auto bg-black/10 p-4">
              <img
                src={previewModal.url}
                alt={previewModal.title}
                className="max-h-[72vh] max-w-full rounded-lg object-contain shadow-md"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
