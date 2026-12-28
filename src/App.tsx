import { useEffect, useState } from 'react';
import { Combine, Globe, RefreshCw, Scissors } from 'lucide-react';
import { Lang, translations } from './i18n/translations';
import { SkinId } from './themes/skins';
import { EngineStatus, ffmpegEngine } from './engine/ffmpegClient';
import { Header } from './components/Header';
import { ConverterTab } from './components/ConverterTab';
import { CutterTab } from './components/CutterTab';
import { JoinerTab } from './components/JoinerTab';
import { UrlDownloaderTab } from './components/UrlDownloaderTab';

type TabId = 'converter' | 'cutter' | 'joiner' | 'url';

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

  const tabs: { id: TabId; label: string; icon: typeof RefreshCw }[] = [
    { id: 'converter', label: t.tabConverter, icon: RefreshCw },
    { id: 'cutter', label: t.tabCutter, icon: Scissors },
    { id: 'joiner', label: t.tabJoiner, icon: Combine },
    { id: 'url', label: t.tabUrl, icon: Globe },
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
        {/* Hero Subtitle + Tool Tabs */}
        <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="max-w-xl text-sm leading-relaxed" style={{ color: 'var(--text-muted)' }}>
            {t.tagline}
          </p>

          <nav
            className="ff-card inline-flex flex-wrap rounded-2xl p-1.5"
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
                  className="inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-bold transition sm:text-sm cursor-pointer"
                  style={{
                    background: active ? 'var(--accent)' : 'transparent',
                    color: active ? 'var(--accent-text)' : 'var(--text-muted)',
                  }}
                >
                  <Icon className="h-4 w-4" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Keep tabs mounted via hidden classes so user queue/files persist when switching tools */}
        <div className={activeTab === 'converter' ? 'block' : 'hidden'}>
          <ConverterTab lang={lang} />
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
