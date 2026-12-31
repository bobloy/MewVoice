import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';
import { sanitizeSteamAvatarUrl } from '@/lib/url';
import { SteamSignInButton } from '@/components/ui/SteamSignInButton';

const PackBuilder = lazy(() =>
  import('@/components/pack-builder/PackBuilder').then((m) => ({ default: m.PackBuilder })),
);
const LibraryBrowser = lazy(() =>
  import('@/components/library/LibraryBrowser').then((m) => ({ default: m.LibraryBrowser })),
);
const InstructionsPage = lazy(() =>
  import('@/components/instructions/InstructionsPage').then((m) => ({ default: m.InstructionsPage })),
);

function App() {
  const { user, loading, login, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  // Capture ?auth_error=1 on initial load before `/` redirects to `/create`
  const [authNotice, setAuthNotice] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('auth_error') === '1'
      ? 'Steam sign-in failed. Please try again.'
      : null;
  });

  // Strip auth_error from the URL if still present (e.g. direct land on /create?auth_error=1)
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (!params.has('auth_error')) return;
    params.delete('auth_error');
    const nextSearch = params.toString();
    navigate(
      {
        pathname: location.pathname,
        search: nextSearch ? `?${nextSearch}` : '',
        hash: location.hash,
      },
      { replace: true },
    );
  }, [location.pathname, location.search, location.hash, navigate]);

  const handleLogout = async () => {
    try {
      await logout();
      setAuthNotice(null);
    } catch {
      setAuthNotice('Log out failed. Please try again.');
    }
  };

  const safeAvatarUrl = sanitizeSteamAvatarUrl(user?.avatarUrl);

  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    `font-medium text-sm transition-colors ${
      isActive ? 'text-mew-accent' : 'text-mew-muted hover:text-mew-text'
    }`;

  return (
    <div className="min-h-screen bg-mew-bg">
      {/* Header */}
      <header className="border-b border-mew-border/30 bg-mew-surface/50 backdrop-blur-sm sticky top-0 z-50">
        <div className="max-w-4xl mx-auto px-4 py-3 sm:py-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <Link to="/create" className="flex items-center gap-3 hover:opacity-90 transition-opacity">
            <span className="text-3xl" aria-hidden="true">🐱</span>
            <div>
              <h1 className="text-xl font-bold text-mew-text">MewVoice</h1>
              <p className="text-xs text-mew-muted">Custom cat voices for Mewgenics</p>
            </div>
          </Link>
          <div className="flex flex-wrap items-center gap-4">
            <nav aria-label="Primary" className="flex gap-4">
              <NavLink to="/create" className={navLinkClass}>
                Create
              </NavLink>
              <NavLink to="/browse" className={navLinkClass}>
                Browse Packs
              </NavLink>
              <NavLink to="/instructions" className={navLinkClass}>
                Instructions
              </NavLink>
            </nav>

            <div className="border-l border-mew-border/30 pl-4">
              {loading ? (
                <div className="w-8 h-8 rounded-full bg-mew-highlight/30 animate-pulse" />
              ) : user ? (
                <div className="flex items-center gap-2">
                  {safeAvatarUrl ? (
                    <img
                      src={safeAvatarUrl}
                      alt={user.personaName}
                      referrerPolicy="no-referrer"
                      className="w-8 h-8 rounded-full border border-mew-border/50"
                    />
                  ) : (
                    <div className="w-8 h-8 rounded-full bg-mew-highlight/50 flex items-center justify-center text-xs text-mew-text">
                      {user.personaName.charAt(0).toUpperCase()}
                    </div>
                  )}
                  <span className="text-sm text-mew-text font-medium hidden sm:inline">
                    {user.personaName}
                  </span>
                  <button
                    onClick={handleLogout}
                    className="text-xs text-mew-muted hover:text-mew-text transition-colors"
                  >
                    Log out
                  </button>
                </div>
              ) : (
                <SteamSignInButton onClick={login} />
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Main content */}
      <main className="px-4 py-8">
        {authNotice && (
          <div
            role="alert"
            className="max-w-4xl mx-auto mb-6 flex items-center justify-between gap-4 rounded-xl border border-red-800/50 bg-red-950/40 px-4 py-3 text-sm text-red-200"
          >
            <span>{authNotice}</span>
            <button
              type="button"
              onClick={() => setAuthNotice(null)}
              aria-label="Dismiss notice"
              className="text-red-300 hover:text-white transition-colors px-1"
            >
              ✕
            </button>
          </div>
        )}
        <Suspense fallback={<div className="text-center py-16 text-mew-muted">Loading...</div>}>
          <Routes>
            <Route path="/" element={<Navigate to="/create" replace />} />
            <Route path="/create" element={<PackBuilder />} />
            <Route path="/browse" element={<LibraryBrowser />} />
            <Route path="/instructions" element={<InstructionsPage />} />
            <Route path="*" element={<Navigate to="/create" replace />} />
          </Routes>
        </Suspense>
      </main>

      {/* Footer */}
      <footer className="border-t border-mew-border/20 py-6 mt-12">
        <div className="max-w-4xl mx-auto px-4 text-center text-mew-muted text-sm space-y-2">
          <p>
            Community tool for Mewgenics (v1.0, v1.1, and v1.2+ via Mewtator or <code className="font-mono text-xs">-modpaths</code>).
            Not affiliated with Edmund McMillen or Tyler Glaiel.
          </p>
          <p className="text-xs flex items-center justify-center gap-4">
            <a
              href="https://github.com/bobloy/MewVoice"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-mew-text underline-offset-2 hover:underline transition-colors"
            >
              GitHub
            </a>
            <a
              href="https://github.com/bobloy/MewVoice/releases/latest"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-mew-text underline-offset-2 hover:underline transition-colors"
            >
              Desktop Releases
            </a>
            <a
              href="https://www.nexusmods.com/mewgenics/mods/76"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-mew-text underline-offset-2 hover:underline transition-colors"
            >
              NexusMods
            </a>
          </p>
        </div>
      </footer>
    </div>
  );
}

export default App;
