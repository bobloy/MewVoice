import { lazy, Suspense } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';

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
  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    `font-medium text-sm transition-colors ${
      isActive ? 'text-mew-accent' : 'text-mew-muted hover:text-mew-text'
    }`;

  return (
    <div className="min-h-screen bg-mew-bg">
      {/* Header */}
      <header className="border-b border-mew-border/30 bg-mew-surface/50 backdrop-blur-sm sticky top-0 z-50">
        <div className="max-w-4xl mx-auto px-4 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="text-3xl">🐱</span>
            <div>
              <h1 className="text-xl font-bold text-mew-text">MewVoice</h1>
              <p className="text-xs text-mew-muted">Custom cat voices for Mewgenics</p>
            </div>
          </div>
          <div className="flex items-center gap-4">
            <nav className="flex gap-4">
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
                  {user.avatarUrl ? (
                    <img
                      src={user.avatarUrl}
                      alt={user.personaName}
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
                    onClick={logout}
                    className="text-xs text-mew-muted hover:text-mew-text transition-colors"
                  >
                    Log out
                  </button>
                </div>
              ) : (
                <button onClick={login} className="hover:opacity-80 transition-opacity">
                  <img
                    src="https://community.fastly.steamstatic.com/public/images/signinthroughsteam/sits_01.png"
                    alt="Sign in through Steam"
                    height="35"
                  />
                </button>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Main content */}
      <main className="px-4 py-8">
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
        <p className="text-center text-mew-muted text-sm">
          Community tool — not affiliated with Edmund McMillen or Tyler Glaiel.
          Voice packs are compatible with Mewtator for Mewgenics.
        </p>
      </footer>
    </div>
  );
}

export default App;
