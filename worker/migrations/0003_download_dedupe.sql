-- Migration 0003: Per-IP+pack 24-hour download deduplication
-- Stores only a keyed SHA-256 hash of the normalized client IP (never raw IPs).

CREATE TABLE IF NOT EXISTS download_events (
  pack_id TEXT NOT NULL,
  client_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (pack_id, client_hash),
  FOREIGN KEY (pack_id) REFERENCES packs(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_download_events_expires_at ON download_events(expires_at);
