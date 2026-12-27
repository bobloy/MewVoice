import { useEffect } from 'react';
import type { PlaygroundVoiceSource } from '@/lib/playground/voiceSources';
import { CatPlayground } from './CatPlayground';

interface PlaygroundModalProps {
  source: PlaygroundVoiceSource;
  onClose: () => void;
}

export function PlaygroundModal({ source, onClose }: PlaygroundModalProps) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label={`Cat Playground — ${source.name}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-4xl my-auto">
        <div className="flex items-center justify-between mb-2 px-1">
          <span className="text-sm font-semibold text-mew-text">Cat Playground</span>
          <button
            type="button"
            onClick={onClose}
            className="text-xs px-3 py-1 rounded-lg bg-mew-surface hover:bg-mew-highlight/40 text-mew-muted hover:text-mew-text border border-mew-border/30 transition-colors"
          >
            Close (Esc)
          </button>
        </div>
        <CatPlayground source={source} compact />
      </div>
    </div>
  );
}
