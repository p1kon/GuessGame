ALTER TABLE web_accounts ADD COLUMN recovery_email TEXT;

CREATE TABLE web_email_tokens (
  account_id TEXT NOT NULL REFERENCES web_accounts(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify', 'reset')),
  token_hash TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, purpose)
);

PRAGMA user_version=5;
