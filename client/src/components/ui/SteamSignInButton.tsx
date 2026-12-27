interface SteamSignInButtonProps {
  onClick: () => void;
  className?: string;
}

export function SteamSignInButton({ onClick, className = '' }: SteamSignInButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`group inline-flex items-center gap-2 rounded-lg border border-mew-border/40 bg-[#171a21] hover:bg-[#2a475e] text-mew-text px-3 py-1.5 text-xs font-medium shadow-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-mew-accent ${className}`}
    >
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className="shrink-0 text-mew-text"
      >
        <circle cx="12" cy="12" r="10.2" stroke="currentColor" strokeWidth="1.6" />
        <line
          x1="2.2"
          y1="13.0"
          x2="9.0"
          y2="15.5"
          stroke="currentColor"
          strokeWidth="2.8"
          strokeLinecap="round"
        />
        <line
          x1="9.0"
          y1="15.5"
          x2="15.0"
          y2="9.0"
          stroke="currentColor"
          strokeWidth="3.2"
          strokeLinecap="round"
        />
        <circle
          cx="15.0"
          cy="9.0"
          r="3.2"
          stroke="currentColor"
          strokeWidth="1.6"
          className="fill-[#171a21] group-hover:fill-[#2a475e] transition-colors"
        />
        <circle cx="15.0" cy="9.0" r="1.2" fill="currentColor" />
        <circle
          cx="9.0"
          cy="15.5"
          r="2.1"
          stroke="currentColor"
          strokeWidth="1.5"
          className="fill-[#171a21] group-hover:fill-[#2a475e] transition-colors"
        />
      </svg>
      <span>Sign in through Steam</span>
    </button>
  );
}
