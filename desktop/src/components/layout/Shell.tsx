import type { ReactNode } from 'react';
import Sidebar from './Sidebar';
import type { Panel } from './Sidebar';

interface ShellProps {
  activePanel: Panel;
  onNavigate: (panel: Panel) => void;
  patchDirty: boolean;
  gameRunning?: boolean;
  onRecheckGame?: () => void;
  statusNotice?: string | null;
  onClearStatusNotice?: () => void;
  error: string | null;
  onClearError: () => void;
  children: ReactNode;
}

export default function Shell({
  activePanel,
  onNavigate,
  patchDirty,
  gameRunning = false,
  onRecheckGame,
  statusNotice = null,
  onClearStatusNotice,
  error,
  onClearError,
  children,
}: ShellProps) {
  return (
    <div className="flex h-screen overflow-hidden">
      <Sidebar
        activePanel={activePanel}
        onNavigate={onNavigate}
        patchDirty={patchDirty}
      />

      <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {gameRunning && (
          <div
            role="alert"
            className="flex-shrink-0 bg-amber-900/40 border-b border-amber-700/50 px-4 py-2 flex items-center justify-between gap-3"
          >
            <span className="text-sm text-amber-200 selectable">
              Mewgenics is currently running. Close Mewgenics before installing,
              uninstalling, or modifying voice packs and patches.
            </span>
            {onRecheckGame && (
              <button
                type="button"
                onClick={onRecheckGame}
                className="flex-shrink-0 text-amber-200 hover:text-white text-xs px-2.5 py-1 rounded border border-amber-500/50 hover:bg-amber-800/40 transition-colors"
              >
                Recheck
              </button>
            )}
          </div>
        )}

        {statusNotice && (
          <div
            role="status"
            className="flex-shrink-0 bg-mew-sage/20 border-b border-mew-sage/40 px-4 py-2 flex items-center justify-between gap-3"
          >
            <span className="text-sm text-mew-sage selectable">{statusNotice}</span>
            {onClearStatusNotice && (
              <button
                type="button"
                onClick={onClearStatusNotice}
                className="text-mew-sage hover:text-white text-sm px-2"
              >
                Dismiss
              </button>
            )}
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="flex-shrink-0 bg-red-900/40 border-b border-red-700/50 px-4 py-2 flex items-center justify-between"
          >
            <span className="text-sm text-red-300 selectable">{error}</span>
            <button
              onClick={onClearError}
              className="text-red-400 hover:text-red-200 text-sm px-2"
            >
              Dismiss
            </button>
          </div>
        )}

        <div className="flex-1 flex flex-col min-h-0 p-6">
          {children}
        </div>
      </main>
    </div>
  );
}
