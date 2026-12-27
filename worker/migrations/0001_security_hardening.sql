-- Migration 0001: Security hardening
-- Adds build claim token hashes on packs and single-use OpenID response nonces.

ALTER TABLE packs ADD COLUMN claim_token_hash TEXT;

CREATE TABLE IF NOT EXISTS openid_nonces (
  nonce TEXT PRIMARY KEY,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_openid_nonces_expires_at ON openid_nonces(expires_at);
