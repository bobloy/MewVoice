import { useState, useRef, useEffect, useCallback, ReactNode } from 'react';

interface PopoverProps {
  triggerLabel: ReactNode;
  triggerTitle?: string;
  triggerClassName?: string;
  activeTriggerClassName?: string;
  panelClassName?: string;
  children: (close: () => void) => ReactNode;
}

/**
 * Accessible dropdown popover menu: sets ARIA attributes, closes on outside
 * click or Escape, and restores focus to the trigger when dismissed.
 */
export function Popover({
  triggerLabel,
  triggerTitle,
  triggerClassName = '',
  activeTriggerClassName = '',
  panelClassName = '',
  children,
}: PopoverProps) {
  const [state, setState] = useState<{ open: boolean; restoreFocus: boolean }>({
    open: false,
    restoreFocus: false,
  });
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const closeAndFocus = useCallback(() => {
    setState({ open: false, restoreFocus: true });
  }, []);

  useEffect(() => {
    if (!state.open && state.restoreFocus) {
      triggerRef.current?.focus();
    }
  }, [state.open, state.restoreFocus]);

  useEffect(() => {
    if (!state.open) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeAndFocus();
      }
    };

    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setState({ open: false, restoreFocus: false });
      }
    };

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [state.open, closeAndFocus]);

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={state.open}
        title={triggerTitle}
        onClick={() => setState((prev) => ({ open: !prev.open, restoreFocus: false }))}
        className={state.open ? activeTriggerClassName : triggerClassName}
      >
        {triggerLabel}
      </button>

      {state.open && (
        <div
          role="menu"
          className={`absolute right-0 top-full mt-1 bg-mew-surface border border-mew-border/50 rounded-lg shadow-xl z-20 ${panelClassName}`}
        >
          {children(closeAndFocus)}
        </div>
      )}
    </div>
  );
}
