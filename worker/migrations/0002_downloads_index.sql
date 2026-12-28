-- Migration 0002: Downloads sort index
-- Supports ORDER BY downloads DESC, created_at DESC, id DESC for Most Downloads sorting.

CREATE INDEX IF NOT EXISTS idx_packs_downloads ON packs(downloads);
