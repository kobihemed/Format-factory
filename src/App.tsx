import { useEffect, useState } from 'react';
import { Combine, Film, Globe, Image as ImageIcon, Music, Scissors } from 'lucide-react';
import { Lang, translations } from './i18n/translations';
import { SkinId } from './themes/skins';
import { EngineStatus, ffmpegEngine } from './engine/ffmpegClient';
import { Header } from './components/Header';
import { ConverterTab } from './components/ConverterTab';
import { VideoConverterTab } from './components/VideoConverterTab';
import { ImageConverterTab } from './components/ImageConverterTab';
import { CutterTab } from './components/CutterTab';
import { JoinerTab } from './components/JoinerTab';
import { UrlDownloaderTab } from './components/UrlDownloaderTab';

type TabId = 'converter' | 'video' | 'images' | 'cutter' | 'joiner' | 'url';

export function App() {
  const [lang, setLang] = useState<Lang>(() => {
    const saved = localStorage.getItem('ff_lang');
    return saved === 'en' ? 'en' : 'he';
  });

  const [skin, setSkin] = useState<SkinId>(() => {
    const saved = localStorage.getItem('ff_skin') as SkinId | null;
    return saved || 'daylight';
  });

  const [activeTab, setActiveTab] = useState<TabId>('converter');
  const [engineStatus, setEngineStatus] = useState<EngineStatus>(
    ffmpegEngine.getStatus(),
  );

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'he' ? 'rtl' : 'ltr';
    localStorage.setItem('ff_lang', lang);
  }, [lang]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', skin);
    localStorage.setItem('ff_skin', skin);
  }, [skin]);

  useEffect(() => {
    return ffmpegEngine.onStatusChange((status) => {
      setEngineStatus(status);
    });
  }, []);

  const t = translations[lang];

  const tabs: {
    id: TabId;
    label: string;
    sub: string;
    icon: typeof Music;
    tint: string;
    badge?: string;
  }[] = [
    {
      id: 'converter',
      label: t.tabConverter,
      sub: t.tabConverterSub,
      icon: Music,
      tint: '#4f46e5',
    },
    {
      id: 'video',
      label: t.tabVideo,
      sub: t.tabVideoSub,
      icon: Film,
      tint: '#2563eb',
      badge: 'GIF',
    },
    {
      id: 'images',
      label: t.tabImages,
      sub: t.tabImagesSub,
      icon: ImageIcon,
      tint: '#e11d48',
      badge: 'HEIC',
    },
    {
      id: 'cutter',
      label: t.tabCutter,
      sub: t.tabCutterSub,
      icon: Scissors,
      tint: '#d97706',
    },
    {
      id: 'joiner',
      label: t.tabJoiner,
      sub: t.tabJoinerSub,
      icon: Combine,
      tint: '#0d9488',
    },
    {
      id: 'url',
      label: t.tabUrl,
      sub: t.tabUrlSub,
      icon: Globe,
      tint: '#dc2626',
    },
  ];

  return (
    <div className="flex min-h-screen flex-col">
      <Header
        lang={lang}
        onToggleLang={() => setLang((prev) => (prev === 'he' ? 'en' : 'he'))}
        skin={skin}
        onSelectSkin={setSkin}
        engineStatus={engineStatus}
      />

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6">
        {/* Upgraded Studio Tool Dock */}
        <div className="mb-6 space-y-3">
          <p className="text-xs leading-relaxed sm:text-sm" style={{ color: 'var(--text-muted)' }}>
            {t.tagline}
          </p>

          <nav
            className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6"
            aria-label="Tools"
          >
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className="ff-card group relative flex items-center gap-3 rounded-2xl p-3 text-start transition-all cursor-pointer"
                  style={{
                    background: active ? 'var(--accent)' : 'var(--bg-card)',
                    borderColor: active ? 'var(--accent)' : 'var(--border-color)',
                    color: active ? 'var(--accent-text)' : 'var(--text-main)',
                    transform: active ? 'translateY(-1px)' : 'none',
                  }}
                >
                  <div
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition"
                    style={{
                      background: active ? 'rgba(255,255,255,0.2)' : 'var(--bg-subtle)',
                      color: active ? 'var(--accent-text)' : tab.tint,
                    }}
                  >
                    <Icon className="h-5 w-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-extrabold sm:text-sm">
                        {tab.label}
                      </span>
                      {tab.badge && (
                        <span
                          className="rounded-md px-1.5 py-0.5 text-[9px] font-extrabold tracking-wide"
                          style={{
                            background: active
                              ? 'rgba(255,255,255,0.25)'
                              : 'var(--accent-soft)',
                            color: active ? 'var(--accent-text)' : 'var(--accent)',
                          }}
                        >
                          {tab.badge}
                        </span>
                      )}
                    </div>
                    <div
                      className="truncate text-[10px] font-medium opacity-80"
                      style={{
                        color: active ? 'var(--accent-text)' : 'var(--text-muted)',
                      }}
                    >
                      {tab.sub}
                    </div>
                  </div>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Keep tabs mounted via hidden classes so user queues/files persist when switching tools */}
        <div className={activeTab === 'converter' ? 'block' : 'hidden'}>
          <ConverterTab lang={lang} />
        </div>
        <div className={activeTab === 'video' ? 'block' : 'hidden'}>
          <VideoConverterTab lang={lang} />
        </div>
        <div className={activeTab === 'images' ? 'block' : 'hidden'}>
          <ImageConverterTab lang={lang} />
        </div>
        <div className={activeTab === 'cutter' ? 'block' : 'hidden'}>
          <CutterTab lang={lang} />
        </div>
        <div className={activeTab === 'joiner' ? 'block' : 'hidden'}>
          <JoinerTab lang={lang} />
        </div>
        <div className={activeTab === 'url' ? 'block' : 'hidden'}>
          <UrlDownloaderTab lang={lang} />
        </div>
      </main>

      <footer
        className="mt-8 border-t py-4 text-center text-xs"
        style={{
          borderColor: 'var(--border-color)',
          color: 'var(--text-muted)',
        }}
      >
        <div className="mx-auto max-w-6xl px-4">{t.footerNote}</div>
      </footer>
    </div>
  );
}

export default App;
