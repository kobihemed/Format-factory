import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Cpu,
  Languages,
  Loader2,
  Palette,
  ShieldCheck,
  AlertCircle,
} from 'lucide-react';
import { Lang, translations } from '../i18n/translations';
import { SKINS, SkinId } from '../themes/skins';
import { EngineStatus, ffmpegEngine } from '../engine/ffmpegClient';

interface HeaderProps {
  lang: Lang;
  onToggleLang: () => void;
  skin: SkinId;
  onSelectSkin: (skin: SkinId) => void;
  engineStatus: EngineStatus;
}

export function Header({
  lang,
  onToggleLang,
  skin,
  onSelectSkin,
  engineStatus,
}: HeaderProps) {
  const t = translations[lang];
  const [skinOpen, setSkinOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setSkinOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const currentSkin = SKINS.find((s) => s.id === skin) ?? SKINS[0];

  const handlePreload = () => {
    if (engineStatus === 'idle' || engineStatus === 'error') {
      ffmpegEngine.ensureLoaded().catch(() => {});
    }
  };

  return (
    <header
      className="sticky top-0 z-30 border-b backdrop-blur-md"
      style={{
        background: 'var(--header-bg)',
        borderColor: 'var(--border-color)',
      }}
    >
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        {/* Brand */}
        <div className="flex items-center gap-3">
          <div
            className="flex h-10 w-10 items-center justify-center rounded-xl shadow-sm"
            style={{
              background:
                'linear-gradient(135deg, var(--accent) 0%, var(--secondary-accent) 100%)',
            }}
          >
            <svg viewBox="0 0 36 36" className="h-6 w-6 text-white" fill="currentColor">
              <rect x="4" y="14" width="3.5" height="8" rx="1.75" opacity="0.85" />
              <rect x="10.5" y="9" width="3.5" height="18" rx="1.75" />
              <rect x="17" y="5" width="3.5" height="26" rx="1.75" />
              <rect x="23.5" y="11" width="3.5" height="14" rx="1.75" />
              <rect x="30" y="15" width="3.5" height="6" rx="1.75" opacity="0.85" />
            </svg>
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-extrabold tracking-tight sm:text-xl">
                {t.appName}
              </h1>
              <span
                className="rounded-full px-2 py-0.5 text-[11px] font-bold"
                style={{
                  background: 'var(--accent-soft)',
                  color: 'var(--accent)',
                }}
              >
                {t.appBadge}
              </span>
            </div>
            <p className="hidden text-xs sm:block" style={{ color: 'var(--text-muted)' }}>
              {t.privacyPill}
            </p>
          </div>
        </div>

        {/* Right Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Engine status */}
          <button
            type="button"
            onClick={handlePreload}
            title={engineStatus === 'idle' ? t.engineLoadBtn : undefined}
            className="flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition"
            style={{
              background:
                engineStatus === 'ready'
                  ? 'var(--success-soft)'
                  : engineStatus === 'error'
                    ? 'var(--danger-soft)'
                    : 'var(--bg-subtle)',
              borderColor: 'var(--border-color)',
              color:
                engineStatus === 'ready'
                  ? 'var(--success)'
                  : engineStatus === 'error'
                    ? 'var(--danger)'
                    : 'var(--text-muted)',
              cursor:
                engineStatus === 'idle' || engineStatus === 'error' ? 'pointer' : 'default',
            }}
          >
            {engineStatus === 'loading' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : engineStatus === 'ready' ? (
              <ShieldCheck className="h-3.5 w-3.5" />
            ) : engineStatus === 'error' ? (
              <AlertCircle className="h-3.5 w-3.5" />
            ) : (
              <Cpu className="h-3.5 w-3.5" />
            )}
            <span className="hidden md:inline">
              {engineStatus === 'loading'
                ? t.engineLoading
                : engineStatus === 'ready'
                  ? t.engineReady
                  : engineStatus === 'error'
                    ? t.engineError
                    : t.engineIdle}
            </span>
          </button>

          {/* Skin Switcher */}
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => setSkinOpen((prev) => !prev)}
              className="ff-btn-secondary flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs font-semibold cursor-pointer"
              aria-label={t.skinLabel}
            >
              <Palette className="h-4 w-4" style={{ color: 'var(--accent)' }} />
              <span
                className="h-3 w-3 rounded-full border"
                style={{
                  background: currentSkin.swatchAccent,
                  borderColor: 'var(--border-color)',
                }}
              />
              <span className="hidden sm:inline">
                {lang === 'he' ? currentSkin.nameHe : currentSkin.nameEn}
              </span>
            </button>

            {skinOpen && (
              <div
                className="ff-card absolute top-full mt-2 w-56 rounded-2xl p-2 z-50"
                style={{
                  insetInlineEnd: 0,
                }}
              >
                <div
                  className="px-2.5 py-1.5 text-[11px] font-bold uppercase tracking-wider"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t.skinLabel}
                </div>
                <div className="flex flex-col gap-1">
                  {SKINS.map((item) => {
                    const active = item.id === skin;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          onSelectSkin(item.id);
                          setSkinOpen(false);
                        }}
                        className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-xs font-semibold transition cursor-pointer"
                        style={{
                          background: active ? 'var(--accent-soft)' : 'transparent',
                          color: active ? 'var(--accent)' : 'var(--text-main)',
                        }}
                      >
                        <span className="flex items-center gap-2.5">
                          <span
                            className="flex h-5 w-8 overflow-hidden rounded-md border"
                            style={{
                              borderColor: 'var(--border-color)',
                              background: item.swatchBg,
                            }}
                          >
                            <span
                              className="h-full w-1/2"
                              style={{ background: item.swatchCard }}
                            />
                            <span
                              className="h-full w-1/2"
                              style={{ background: item.swatchAccent }}
                            />
                          </span>
                          <span>{lang === 'he' ? item.nameHe : item.nameEn}</span>
                        </span>
                        {active && <Check className="h-3.5 w-3.5" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Language Toggle */}
          <button
            type="button"
            onClick={onToggleLang}
            className="ff-btn-secondary flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold cursor-pointer"
          >
            <Languages className="h-4 w-4" style={{ color: 'var(--accent)' }} />
            <span>{t.langSwitch}</span>
          </button>
        </div>
      </div>
    </header>
  );
}
