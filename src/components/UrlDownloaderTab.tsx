import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Film,
  FolderOpen,
  Globe,
  Link2,
  Loader2,
  Music,
  Play,
  Plug,
  RefreshCw,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { Lang, translations } from '../i18n/translations';
import { AudioFormatId, formatBytes } from '../engine/formats';
import {
  DEFAULT_CLOUD_ENDPOINT,
  DEFAULT_LOCAL_ENDPOINT,
  DirectoryHandleLike,
  DownloadMediaMode,
  HelperHealth,
  VideoFormatOption,
  VideoQualityOption,
  cancelHelperJob,
  checkHelperHealth,
  detectPlatform,
  downloadDirectUrlInBrowser,
  fetchHelperFileBlob,
  getHelperFileUrl,
  isDirectoryPickerSupported,
  isLocalEndpoint,
  parseBatchUrls,
  pickBrowserDirectory,
  pickHelperFolder,
  pollHelperJob,
  saveBlobToDirectory,
  startHelperDownload,
} from '../engine/urlDownloader';
import { downloadAsZip, triggerSingleDownload } from '../engine/zipExporter';

interface UrlQueueItem {
  id: string;
  url: string;
  platform: { label: string; color: string; isDirectMedia: boolean; requiresServer: boolean };
  mode: DownloadMediaMode;
  audioFormat: AudioFormatId;
  videoFormat: VideoFormatOption;
  videoQuality: VideoQualityOption;
  status: 'queued' | 'downloading' | 'processing' | 'done' | 'error' | 'cancelled';
  progress: number;
  speed: string;
  eta: string;
  title: string;
  fileName: string;
  savedPath: string;
  fileSize: number;
  helperJobId?: string;
  blob?: Blob;
  blobUrl?: string;
  error?: string;
}

interface UrlDownloaderTabProps {
  lang: Lang;
}

const AUDIO_FORMAT_CHOICES: AudioFormatId[] = ['mp3', 'm4a', 'wav', 'flac', 'ogg', 'opus'];

export function UrlDownloaderTab({ lang }: UrlDownloaderTabProps) {
  const t = translations[lang];

  const [endpoint, setEndpoint] = useState(() => {
    const fromQuery = new URLSearchParams(window.location.search).get('api');
    if (fromQuery?.trim()) {
      localStorage.setItem('ff_helper_url_v2', fromQuery.trim());
      return fromQuery.trim();
    }
    return localStorage.getItem('ff_helper_url_v2') || DEFAULT_CLOUD_ENDPOINT;
  });
  const [apiKey, setApiKey] = useState(() => localStorage.getItem('ff_api_key') || '');
  const [helper, setHelper] = useState<HelperHealth>({ online: false });
  const [checkingHelper, setCheckingHelper] = useState(false);
  const [showSetup, setShowSetup] = useState(false);

  const [urlText, setUrlText] = useState('');
  const [mode, setMode] = useState<DownloadMediaMode>('audio');
  const [audioFormat, setAudioFormat] = useState<AudioFormatId>('mp3');
  const [audioQuality, setAudioQuality] = useState('192');
  const [videoQuality, setVideoQuality] = useState<VideoQualityOption>('1080');
  const [videoFormat, setVideoFormat] = useState<VideoFormatOption>('mp4');
  const [concurrency, setConcurrency] = useState(3);
  const [allowPlaylist, setAllowPlaylist] = useState(false);

  const [savePath, setSavePath] = useState(
    () => localStorage.getItem('ff_save_path') || '',
  );
  const [pickingFolder, setPickingFolder] = useState(false);
  const [browserDir, setBrowserDir] = useState<DirectoryHandleLike | null>(null);

  const [queue, setQueue] = useState<UrlQueueItem[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [isZipping, setIsZipping] = useState(false);

  const stopAllRef = useRef(false);
  const abortControllersRef = useRef(new Map<string, AbortController>());
  const activeHelperJobsRef = useRef(new Map<string, string>());
  const endpointRef = useRef(endpoint);
  endpointRef.current = endpoint;

  const refreshHelper = useCallback(async (targetUrl?: string) => {
    const u = targetUrl ?? endpointRef.current;
    setCheckingHelper(true);
    const status = await checkHelperHealth(u);
    setHelper(status);
    if (status.online && status.defaultDir) {
      setSavePath((prev) => prev || status.defaultDir || '');
    }
    setCheckingHelper(false);
    return status;
  }, []);

  // Only check connection once on initial mount (never on every keystroke while typing endpoint!)
  useEffect(() => {
    refreshHelper();
  }, [refreshHelper]);

  useEffect(() => {
    localStorage.setItem('ff_helper_url_v2', endpoint);
  }, [endpoint]);

  useEffect(() => {
    localStorage.setItem('ff_api_key', apiKey);
  }, [apiKey]);

  useEffect(() => {
    if (savePath) localStorage.setItem('ff_save_path', savePath);
  }, [savePath]);

  useEffect(() => {
    return () => {
      abortControllersRef.current.forEach((ctrl) => ctrl.abort());
    };
  }, []);

  const parsedUrls = useMemo(() => parseBatchUrls(urlText), [urlText]);

  const isLocalHelper = helper.online && !helper.remote;

  const handlePickFolder = async () => {
    setPickingFolder(true);
    try {
      if (isLocalHelper) {
        const chosen = await pickHelperFolder(endpoint, savePath, apiKey);
        if (chosen) setSavePath(chosen);
      } else {
        const dir = await pickBrowserDirectory();
        if (dir) setBrowserDir(dir);
      }
    } finally {
      setPickingFolder(false);
    }
  };

  const enqueueParsedUrls = (): UrlQueueItem[] => {
    if (parsedUrls.length === 0) return [];
    const created: UrlQueueItem[] = parsedUrls.map((url) => ({
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      url,
      platform: detectPlatform(url),
      mode,
      audioFormat,
      videoFormat,
      videoQuality,
      status: 'queued',
      progress: 0,
      speed: '',
      eta: '',
      title: '',
      fileName: '',
      savedPath: '',
      fileSize: 0,
    }));
    setQueue((prev) => [...prev, ...created]);
    setUrlText('');
    return created;
  };

  const processSingleItem = async (
    item: UrlQueueItem,
    activeHealth: HelperHealth,
  ): Promise<void> => {
    if (stopAllRef.current) return;

    const update = (patch: Partial<UrlQueueItem>) => {
      setQueue((prev) => prev.map((q) => (q.id === item.id ? { ...q, ...patch } : q)));
    };

    const currentEndpoint = endpointRef.current;

    if (activeHealth.online) {
      update({ status: 'downloading', progress: 2, error: undefined });
      try {
        const jobId = await startHelperDownload(
          currentEndpoint,
          {
            url: item.url,
            mode: item.mode,
            audioFormat: item.audioFormat,
            audioQuality,
            videoQuality: item.videoQuality,
            videoFormat: item.videoFormat,
            saveDir: savePath,
            allowPlaylist,
          },
          apiKey,
        );
        activeHelperJobsRef.current.set(item.id, jobId);
        update({ helperJobId: jobId });

        while (!stopAllRef.current) {
          await new Promise((r) => setTimeout(r, 650));
          const snap = await pollHelperJob(currentEndpoint, jobId, apiKey);

          if (snap.status === 'done') {
            let localSavedPath = snap.savedPath;
            let blob: Blob | undefined;
            let blobUrl: string | undefined;

            // Remote cloud server: automatically pull file to user's computer using fresh health (not stale state!)
            if (activeHealth.remote) {
              update({
                status: 'processing',
                progress: 98,
                speed: t.urlDownloadingToPc,
                eta: '',
                title: snap.title || item.title,
              });
              blob = await fetchHelperFileBlob(currentEndpoint, jobId, apiKey);
              const fname =
                snap.fileName ||
                `${snap.title || 'download'}.${item.mode === 'audio' ? item.audioFormat : item.videoFormat}`;
              blobUrl = URL.createObjectURL(blob);
              if (browserDir) {
                localSavedPath = await saveBlobToDirectory(browserDir, fname, blob);
              } else {
                triggerSingleDownload(blobUrl, fname);
              }
            }

            update({
              status: 'done',
              progress: 100,
              speed: '',
              eta: '',
              title: snap.title || item.title,
              fileName: snap.fileName,
              savedPath: localSavedPath,
              fileSize: snap.fileSize || blob?.size || 0,
              blob,
              blobUrl,
            });
            break;
          }
          if (snap.status === 'error') {
            const rawErr = snap.error || 'Download failed';
            const friendlyErr =
              rawErr.includes('YT_BOT_BLOCKED') ||
              /Sign in to confirm you.?re not a bot/i.test(rawErr)
                ? t.urlYtBotBlocked
                : rawErr;
            if (friendlyErr === t.urlYtBotBlocked) setShowSetup(true);
            update({
              status: 'error',
              speed: '',
              eta: '',
              error: friendlyErr,
            });
            break;
          }
          if (snap.status === 'cancelled') {
            update({ status: 'cancelled', speed: '', eta: '' });
            break;
          }
          update({
            status: snap.status === 'processing' ? 'processing' : 'downloading',
            progress: Math.max(2, snap.progress),
            speed: snap.speed,
            eta: snap.eta,
            title: snap.title || item.title,
          });
        }
      } catch (err) {
        update({
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        activeHelperJobsRef.current.delete(item.id);
      }
      return;
    }

    // Browser Direct Mode — pre-check known web apps that always require yt-dlp
    if (item.platform.requiresServer) {
      setShowSetup(true);
      update({
        status: 'error',
        error: t.urlNeedsHelperErr,
      });
      return;
    }

    const ctrl = new AbortController();
    abortControllersRef.current.set(item.id, ctrl);
    update({ status: 'downloading', progress: 4, error: undefined });

    try {
      const res = await downloadDirectUrlInBrowser(
        item.url,
        item.mode,
        item.audioFormat,
        `${audioQuality}k`,
        ctrl.signal,
        (pct, stage) => {
          update({
            status: stage,
            progress: Math.max(4, pct),
          });
        },
      );

      let savedLocation = '';
      if (browserDir) {
        savedLocation = await saveBlobToDirectory(browserDir, res.fileName, res.blob);
      } else {
        triggerSingleDownload(res.url, res.fileName);
      }

      update({
        status: 'done',
        progress: 100,
        fileName: res.fileName,
        fileSize: res.size,
        savedPath: savedLocation,
        blob: res.blob,
        blobUrl: res.url,
      });
    } catch (err) {
      if (ctrl.signal.aborted) {
        update({ status: 'cancelled', progress: 0 });
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        const friendly =
          msg === 'NEEDS_HELPER'
            ? t.urlNeedsHelperErr
            : msg.includes('Failed to fetch') || msg.includes('NetworkError')
              ? t.urlCorsBlocked
              : msg;
        if (friendly === t.urlNeedsHelperErr || friendly === t.urlCorsBlocked) {
          setShowSetup(true);
        }
        update({ status: 'error', error: friendly });
      }
    } finally {
      abortControllersRef.current.delete(item.id);
    }
  };

  const runConcurrentQueue = async (itemsToRun: UrlQueueItem[]) => {
    if (itemsToRun.length === 0) return;

    stopAllRef.current = false;
    setIsRunning(true);

    // Quick fresh health check before launching batch
    const freshHealth = await refreshHelper();

    let cursor = 0;
    const workerCount = Math.max(1, Math.min(concurrency, itemsToRun.length));

    const worker = async () => {
      while (!stopAllRef.current) {
        const idx = cursor++;
        if (idx >= itemsToRun.length) break;
        await processSingleItem(itemsToRun[idx], freshHealth);
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    setIsRunning(false);
  };

  const handleAddAndStart = async () => {
    const added = enqueueParsedUrls();
    const existingPending = queue.filter(
      (q) => q.status === 'queued' || q.status === 'error' || q.status === 'cancelled',
    );
    await runConcurrentQueue([...existingPending, ...added]);
  };

  const handleStartAll = async () => {
    const runnable = queue.filter(
      (q) => q.status === 'queued' || q.status === 'error' || q.status === 'cancelled',
    );
    await runConcurrentQueue(runnable);
  };

  const handleStopAll = () => {
    stopAllRef.current = true;
    abortControllersRef.current.forEach((ctrl) => ctrl.abort());
    activeHelperJobsRef.current.forEach((jobId) => {
      cancelHelperJob(endpoint, jobId, apiKey);
    });
    setIsRunning(false);
  };

  const handleCancelItem = (item: UrlQueueItem) => {
    const ctrl = abortControllersRef.current.get(item.id);
    if (ctrl) ctrl.abort();
    if (item.helperJobId) {
      cancelHelperJob(endpoint, item.helperJobId, apiKey);
    }
    setQueue((prev) =>
      prev.map((q) => (q.id === item.id ? { ...q, status: 'cancelled' } : q)),
    );
  };

  const removeItem = (id: string) => {
    setQueue((prev) => {
      const target = prev.find((q) => q.id === id);
      if (target?.blobUrl) URL.revokeObjectURL(target.blobUrl);
      return prev.filter((q) => q.id !== id);
    });
  };

  const clearQueue = () => {
    if (isRunning) return;
    queue.forEach((q) => {
      if (q.blobUrl) URL.revokeObjectURL(q.blobUrl);
    });
    setQueue([]);
  };

  const browserZipReady = queue.filter((q) => q.status === 'done' && q.blob);
  const runnableCount = queue.filter(
    (q) => q.status === 'queued' || q.status === 'error' || q.status === 'cancelled',
  ).length;

  const handleDownloadZip = async () => {
    if (browserZipReady.length === 0) return;
    setIsZipping(true);
    try {
      await downloadAsZip(
        browserZipReady.map((q) => ({ fileName: q.fileName, blob: q.blob! })),
        'FormatFactory-URLs',
      );
    } finally {
      setIsZipping(false);
    }
  };

  const dirPickerSupported = isDirectoryPickerSupported();

  return (
    <div className="space-y-6">
      {/* Connection Status & Local Helper Setup */}
      <section className="ff-card rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold">
              <Globe className="h-4 w-4" style={{ color: 'var(--accent)' }} />
              {t.urlTitle}
            </h2>
            <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
              {t.urlDesc}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold"
              style={{
                background: helper.online
                  ? 'var(--success-soft)'
                  : checkingHelper && !isLocalEndpoint(endpoint)
                    ? 'var(--accent-soft)'
                    : 'var(--warning-soft)',
                color: helper.online
                  ? 'var(--success)'
                  : checkingHelper && !isLocalEndpoint(endpoint)
                    ? 'var(--accent)'
                    : 'var(--warning)',
              }}
            >
              {checkingHelper && !helper.online && !isLocalEndpoint(endpoint) ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plug className="h-3.5 w-3.5" />
              )}
              {helper.online
                ? helper.remote
                  ? t.urlCloudOnline
                  : t.urlHelperOnline
                : checkingHelper && !isLocalEndpoint(endpoint)
                  ? t.urlCloudWaking
                  : t.urlHelperOffline}
            </span>

            <button
              type="button"
              onClick={() => refreshHelper()}
              disabled={checkingHelper}
              className="ff-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold cursor-pointer"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${checkingHelper ? 'animate-spin' : ''}`}
              />
              {t.urlCheckAgain}
            </button>

            <button
              type="button"
              onClick={() => setShowSetup((s) => !s)}
              className="ff-btn-secondary inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold cursor-pointer"
            >
              <span>yt-dlp / API</span>
              {showSetup ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>

        {/* Collapsible Helper Setup Drawer */}
        {showSetup && (
          <div
            className="mt-4 space-y-4 rounded-2xl border p-4 text-xs"
            style={{
              background: 'var(--bg-subtle)',
              borderColor: 'var(--border-color)',
            }}
          >
            <div className="font-bold text-sm">{t.urlHelperSetupTitle}</div>

            <div className="grid gap-4 md:grid-cols-2">
              {/* Option A: Free Cloud Server (works from any computer) */}
              <div
                className="space-y-2 rounded-xl border p-3.5"
                style={{
                  background: 'var(--bg-card)',
                  borderColor: 'var(--border-color)',
                }}
              >
                <div className="font-bold" style={{ color: 'var(--accent)' }}>
                  {t.urlCloudDeployTitle}
                </div>
                <p className="leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                  {t.urlCloudDeployDesc}
                </p>
                <a
                  href="https://render.com/deploy?repo=https://github.com/kobihemed/Format-factory"
                  target="_blank"
                  rel="noreferrer"
                  className="ff-btn-primary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold no-underline"
                >
                  <Globe className="h-3.5 w-3.5" />
                  {t.urlCloudDeployBtn}
                </a>
              </div>

              {/* Option B: Local PC Helper */}
              <div
                className="space-y-2 rounded-xl border p-3.5"
                style={{
                  background: 'var(--bg-card)',
                  borderColor: 'var(--border-color)',
                }}
              >
                <div className="font-bold">{t.urlLocalOptionTitle}</div>
                <div className="flex flex-wrap gap-2">
                  <a
                    href="./companion/start-helper.bat"
                    download="start-helper.bat"
                    className="ff-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold no-underline"
                  >
                    <Download className="h-3.5 w-3.5" />
                    {t.urlDownloadBat}
                  </a>
                  <a
                    href="./companion/ff_companion.py"
                    download="ff_companion.py"
                    className="ff-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold no-underline"
                  >
                    <Download className="h-3.5 w-3.5" />
                    {t.urlDownloadPy}
                  </a>
                </div>
                <div style={{ color: 'var(--text-muted)' }}>{t.urlStep2}</div>
              </div>
            </div>

            <div
              className="grid gap-3 border-t pt-3 md:grid-cols-12"
              style={{ borderColor: 'var(--border-color)' }}
            >
              <div className="md:col-span-7">
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <label
                    className="block text-[11px] font-bold"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {t.urlEndpointLabel}
                  </label>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEndpoint(DEFAULT_CLOUD_ENDPOINT);
                        refreshHelper(DEFAULT_CLOUD_ENDPOINT);
                      }}
                      className="rounded-md px-2 py-0.5 text-[10px] font-bold transition cursor-pointer"
                      style={{
                        background:
                          endpoint === DEFAULT_CLOUD_ENDPOINT
                            ? 'var(--accent)'
                            : 'var(--bg-card)',
                        color:
                          endpoint === DEFAULT_CLOUD_ENDPOINT
                            ? 'var(--accent-text)'
                            : 'var(--text-muted)',
                      }}
                    >
                      {t.urlPresetCloud}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEndpoint(DEFAULT_LOCAL_ENDPOINT);
                        refreshHelper(DEFAULT_LOCAL_ENDPOINT);
                      }}
                      className="rounded-md px-2 py-0.5 text-[10px] font-bold transition cursor-pointer"
                      style={{
                        background:
                          endpoint === DEFAULT_LOCAL_ENDPOINT
                            ? 'var(--accent)'
                            : 'var(--bg-card)',
                        color:
                          endpoint === DEFAULT_LOCAL_ENDPOINT
                            ? 'var(--accent-text)'
                            : 'var(--text-muted)',
                      }}
                    >
                      {t.urlPresetLocal}
                    </button>
                  </div>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    dir="ltr"
                    value={endpoint}
                    onChange={(e) => setEndpoint(e.target.value)}
                    className="ff-input flex-1 px-3 py-1.5 font-mono text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => refreshHelper(endpoint)}
                    className="ff-btn-secondary rounded-xl px-3 py-1.5 text-xs font-bold cursor-pointer"
                  >
                    {t.urlCheckAgain}
                  </button>
                </div>
              </div>

              <div className="md:col-span-5">
                <label
                  className="mb-1 block text-[11px] font-bold"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t.urlApiKeyLabel}
                </label>
                <input
                  type="password"
                  dir="ltr"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={t.urlApiKeyPlaceholder}
                  className="ff-input w-full px-3 py-1.5 font-mono text-xs"
                />
              </div>

              {helper.online && (
                <div
                  className="md:col-span-12 text-[11px] font-semibold"
                  style={{ color: 'var(--success)' }}
                >
                  yt-dlp: {helper.ytdlp || 'missing'} • FFmpeg:{' '}
                  {helper.ffmpeg ? 'OK' : 'missing'}
                  {helper.jsRuntime ? ` • JS: ${helper.jsRuntime}` : ''}
                  {helper.remote
                    ? ` • Cookies: ${helper.cookiesConfigured ? 'OK' : 'none'}`
                    : ''}{' '}
                  • {helper.remote ? 'Cloud Mode' : 'Local Mode'} • v{helper.version}
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Main Input + Settings Grid */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Multi-Line Batch URL Input */}
        <section className="ff-card flex flex-col rounded-2xl p-5 lg:col-span-7">
          <div className="mb-2 flex items-center justify-between">
            <label className="flex items-center gap-2 text-sm font-bold">
              <Link2 className="h-4 w-4" style={{ color: 'var(--accent)' }} />
              {t.urlTextareaLabel}
            </label>
            <span
              className="rounded-full px-2.5 py-0.5 text-xs font-bold"
              style={{
                background: parsedUrls.length > 0 ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                color: parsedUrls.length > 0 ? 'var(--accent)' : 'var(--text-muted)',
              }}
            >
              {parsedUrls.length} {t.urlDetectedCount}
            </span>
          </div>

          <textarea
            dir="ltr"
            rows={7}
            value={urlText}
            onChange={(e) => setUrlText(e.target.value)}
            placeholder={t.urlTextareaPlaceholder}
            className="ff-input w-full flex-1 resize-y p-3.5 font-mono text-xs leading-relaxed"
          />

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={parsedUrls.length === 0}
                onClick={handleAddAndStart}
                className="ff-btn-primary inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold shadow-sm cursor-pointer"
              >
                <Play className="h-3.5 w-3.5" />
                {t.urlAddAndStart} {parsedUrls.length > 0 ? `(${parsedUrls.length})` : ''}
              </button>

              <button
                type="button"
                disabled={parsedUrls.length === 0}
                onClick={enqueueParsedUrls}
                className="ff-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs font-bold cursor-pointer"
              >
                {t.urlAddToQueue}
              </button>
            </div>

            {urlText.trim() && (
              <button
                type="button"
                onClick={() => setUrlText('')}
                className="text-xs font-semibold hover:underline cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                {t.clearQueue}
              </button>
            )}
          </div>
        </section>

        {/* Download Settings + Folder Picker */}
        <section className="ff-card space-y-4 rounded-2xl p-5 lg:col-span-5">
          {/* Audio vs Video Mode */}
          <div>
            <label
              className="mb-2 block text-xs font-bold"
              style={{ color: 'var(--text-muted)' }}
            >
              {t.urlModeLabel}
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setMode('audio')}
                className="flex items-center justify-center gap-2 rounded-xl border py-2.5 text-xs font-bold transition cursor-pointer"
                style={{
                  background: mode === 'audio' ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                  borderColor: mode === 'audio' ? 'var(--accent)' : 'var(--border-color)',
                  color: mode === 'audio' ? 'var(--accent)' : 'var(--text-main)',
                }}
              >
                <Music className="h-4 w-4" />
                {t.urlModeAudio}
              </button>
              <button
                type="button"
                onClick={() => setMode('video')}
                className="flex items-center justify-center gap-2 rounded-xl border py-2.5 text-xs font-bold transition cursor-pointer"
                style={{
                  background: mode === 'video' ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                  borderColor: mode === 'video' ? 'var(--accent)' : 'var(--border-color)',
                  color: mode === 'video' ? 'var(--accent)' : 'var(--text-main)',
                }}
              >
                <Film className="h-4 w-4" />
                {t.urlModeVideo}
              </button>
            </div>
          </div>

          {/* Format & Quality */}
          {mode === 'audio' ? (
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label
                  className="mb-1 block text-[11px] font-bold"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t.urlAudioFormat}
                </label>
                <select
                  value={audioFormat}
                  onChange={(e) => setAudioFormat(e.target.value as AudioFormatId)}
                  className="ff-input w-full px-2.5 py-2 text-xs font-bold uppercase"
                >
                  {AUDIO_FORMAT_CHOICES.map((f) => (
                    <option key={f} value={f}>
                      {f.toUpperCase()}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  className="mb-1 block text-[11px] font-bold"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t.urlAudioQuality}
                </label>
                <select
                  value={audioQuality}
                  disabled={audioFormat === 'wav' || audioFormat === 'flac'}
                  onChange={(e) => setAudioQuality(e.target.value)}
                  className="ff-input w-full px-2.5 py-2 text-xs disabled:opacity-50"
                >
                  <option value="320">320 kbps</option>
                  <option value="192">192 kbps</option>
                  <option value="128">128 kbps</option>
                </select>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label
                  className="mb-1 block text-[11px] font-bold"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t.urlVideoQuality}
                </label>
                <select
                  value={videoQuality}
                  onChange={(e) => setVideoQuality(e.target.value as VideoQualityOption)}
                  className="ff-input w-full px-2.5 py-2 text-xs font-bold"
                >
                  <option value="best">{t.urlBestQuality}</option>
                  <option value="1080">1080p Full HD</option>
                  <option value="720">720p HD</option>
                  <option value="480">480p SD</option>
                </select>
              </div>
              <div>
                <label
                  className="mb-1 block text-[11px] font-bold"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t.urlVideoFormat}
                </label>
                <select
                  value={videoFormat}
                  onChange={(e) => setVideoFormat(e.target.value as VideoFormatOption)}
                  className="ff-input w-full px-2.5 py-2 text-xs font-bold uppercase"
                >
                  <option value="mp4">MP4</option>
                  <option value="mkv">MKV</option>
                  <option value="webm">WEBM</option>
                </select>
              </div>
            </div>
          )}

          {/* Save Path / Folder Picker */}
          <div>
            <label
              className="mb-1 block text-[11px] font-bold"
              style={{ color: 'var(--text-muted)' }}
            >
              {t.urlSavePathLabel}
            </label>

            {isLocalHelper ? (
              <div className="flex gap-2">
                <input
                  type="text"
                  dir="ltr"
                  value={savePath}
                  onChange={(e) => setSavePath(e.target.value)}
                  placeholder={t.urlSavePathPlaceholder}
                  className="ff-input flex-1 px-2.5 py-2 font-mono text-xs"
                />
                <button
                  type="button"
                  disabled={pickingFolder}
                  onClick={handlePickFolder}
                  className="ff-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold cursor-pointer"
                >
                  <FolderOpen className="h-4 w-4" style={{ color: 'var(--accent)' }} />
                  {t.urlPickFolder}
                </button>
              </div>
            ) : dirPickerSupported ? (
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={pickingFolder}
                    onClick={handlePickFolder}
                    className="ff-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold cursor-pointer"
                  >
                    <FolderOpen className="h-4 w-4" style={{ color: 'var(--accent)' }} />
                    {t.urlPickFolder}
                  </button>
                  {browserDir && (
                    <span
                      className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-bold"
                      style={{
                        background: 'var(--success-soft)',
                        color: 'var(--success)',
                      }}
                    >
                      <span>📁 {browserDir.name}</span>
                      <button
                        type="button"
                        onClick={() => setBrowserDir(null)}
                        className="cursor-pointer opacity-75 hover:opacity-100"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  )}
                </div>
                <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {browserDir
                    ? `${t.urlBrowserFolderChosen} ${browserDir.name}`
                    : t.urlBrowserFolderHint}
                </p>
              </div>
            ) : (
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {t.urlBrowserFolderUnsupported}
              </p>
            )}
          </div>

          {/* Concurrency + Playlist */}
          <div className="grid grid-cols-2 items-center gap-3 pt-1">
            <div>
              <label
                className="mb-1 block text-[11px] font-bold"
                style={{ color: 'var(--text-muted)' }}
              >
                {t.urlConcurrency}
              </label>
              <div className="grid grid-cols-4 gap-1">
                {[1, 2, 3, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setConcurrency(n)}
                    className="rounded-lg border py-1 text-xs font-bold transition cursor-pointer"
                    style={{
                      background:
                        concurrency === n ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                      borderColor:
                        concurrency === n ? 'var(--accent)' : 'var(--border-color)',
                      color: concurrency === n ? 'var(--accent)' : 'var(--text-main)',
                    }}
                  >
                    {n}×
                  </button>
                ))}
              </div>
            </div>

            {helper.online && (
              <label className="flex cursor-pointer items-center gap-2 pt-4 text-[11px] font-medium leading-tight">
                <input
                  type="checkbox"
                  checked={allowPlaylist}
                  onChange={(e) => setAllowPlaylist(e.target.checked)}
                  className="h-4 w-4 shrink-0 rounded"
                />
                <span>{t.urlAllowPlaylist}</span>
              </label>
            )}
          </div>
        </section>
      </div>

      {/* Batch Download Queue */}
      <section className="ff-card rounded-2xl p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <h2 className="text-base font-bold">{t.urlQueueTitle}</h2>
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
                disabled={runnableCount === 0}
                onClick={handleStartAll}
                className="ff-btn-primary inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold shadow-sm cursor-pointer"
              >
                <Play className="h-3.5 w-3.5" />
                {t.urlStartAll} {runnableCount > 0 ? `(${runnableCount})` : ''}
              </button>
            ) : (
              <button
                type="button"
                onClick={handleStopAll}
                className="inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold text-white cursor-pointer"
                style={{ background: 'var(--danger)' }}
              >
                <Square className="h-3.5 w-3.5" />
                {t.urlCancelAll}
              </button>
            )}

            {browserZipReady.length > 0 && (
              <button
                type="button"
                disabled={isZipping}
                onClick={handleDownloadZip}
                className="inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold text-white cursor-pointer"
                style={{ background: 'var(--success)' }}
              >
                {isZipping ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Archive className="h-3.5 w-3.5" />
                )}
                {isZipping ? t.packingZip : `${t.downloadZip} (${browserZipReady.length})`}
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
            {t.urlEmptyQueue}
          </div>
        ) : (
          <div className="space-y-2.5">
            {queue.map((item) => {
              const isActive =
                item.status === 'downloading' || item.status === 'processing';
              return (
                <div key={item.id} className="ff-subtle rounded-xl p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className="rounded-md px-2 py-0.5 text-[10px] font-extrabold text-white"
                          style={{ background: item.platform.color }}
                        >
                          {item.platform.label}
                        </span>
                        <span
                          className="rounded-md px-2 py-0.5 text-[10px] font-bold uppercase"
                          style={{
                            background: 'var(--accent-soft)',
                            color: 'var(--accent)',
                          }}
                        >
                          {item.mode === 'audio'
                            ? `AUDIO • ${item.audioFormat}`
                            : `VIDEO • ${item.videoQuality}p ${item.videoFormat}`}
                        </span>
                        <span className="truncate text-sm font-bold">
                          {item.title || item.fileName || item.url}
                        </span>
                      </div>

                      <div
                        dir="ltr"
                        className="mt-1 truncate text-start font-mono text-[11px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {item.url}
                      </div>

                      {item.status === 'done' && (item.savedPath || item.fileSize > 0) && (
                        <div
                          className="mt-1 flex flex-wrap items-center gap-2 text-xs font-medium"
                          style={{ color: 'var(--success)' }}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                          {item.savedPath && (
                            <span className="truncate">
                              {t.urlSavedTo}{' '}
                              <span dir="ltr" className="font-mono">
                                {item.savedPath}
                              </span>
                            </span>
                          )}
                          {item.fileSize > 0 && (
                            <span dir="ltr">({formatBytes(item.fileSize)})</span>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Right status / controls */}
                    <div className="flex items-center gap-2">
                      {item.status === 'queued' && (
                        <span
                          className="rounded-full px-2.5 py-1 text-xs font-semibold"
                          style={{
                            background: 'var(--bg-card)',
                            color: 'var(--text-muted)',
                          }}
                        >
                          {t.urlStatusQueued}
                        </span>
                      )}

                      {isActive && (
                        <>
                          <span
                            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold"
                            style={{
                              background: 'var(--accent-soft)',
                              color: 'var(--accent)',
                            }}
                          >
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            <span>
                              {item.status === 'processing'
                                ? t.urlStatusProcessing
                                : `${item.progress}%`}
                            </span>
                            {item.speed && (
                              <span dir="ltr" className="text-[10px] opacity-80">
                                ({item.speed})
                              </span>
                            )}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCancelItem(item)}
                            className="rounded-lg p-1.5 cursor-pointer"
                            style={{ color: 'var(--danger)' }}
                            title={t.stopAll}
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </>
                      )}

                      {item.status === 'done' && (
                        <>
                          {item.blobUrl && (
                            <button
                              type="button"
                              onClick={() =>
                                triggerSingleDownload(item.blobUrl!, item.fileName)
                              }
                              className="ff-btn-primary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold cursor-pointer"
                            >
                              <Download className="h-3.5 w-3.5" />
                              {t.download}
                            </button>
                          )}
                          {item.helperJobId && !item.blobUrl && (
                            <a
                              href={getHelperFileUrl(endpoint, item.helperJobId, apiKey)}
                              download
                              className="ff-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold no-underline"
                            >
                              <Download className="h-3.5 w-3.5" />
                              {t.urlDownloadCopy}
                            </a>
                          )}
                        </>
                      )}

                      {(item.status === 'error' || item.status === 'cancelled') && (
                        <button
                          type="button"
                          onClick={() => runConcurrentQueue([item])}
                          className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold cursor-pointer"
                          style={{
                            background: 'var(--accent-soft)',
                            color: 'var(--accent)',
                          }}
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          {t.retry}
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={isActive}
                        onClick={() => removeItem(item.id)}
                        className="rounded-lg p-1.5 disabled:opacity-30 cursor-pointer"
                        style={{ color: 'var(--text-muted)' }}
                        title={t.remove}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  {/* Progress bar */}
                  {(isActive || item.status === 'done') && (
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

                  {/* Error details */}
                  {item.status === 'error' && item.error && (
                    <div
                      className="mt-2 flex items-start gap-1.5 text-xs"
                      style={{ color: 'var(--danger)' }}
                    >
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{item.error}</span>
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
