-- WebAuthn passkey credentials registered for the administrator console.
CREATE TABLE admin_passkeys (
  id TEXT PRIMARY KEY NOT NULL,
  rp_id TEXT NOT NULL,
  credential_id TEXT NOT NULL UNIQUE,
  public_key TEXT NOT NULL,
  algorithm INTEGER NOT NULL CHECK(algorithm IN (-8, -7, -257)),
  counter INTEGER NOT NULL DEFAULT 0 CHECK(counter >= 0),
  transports TEXT,
  device_type TEXT NOT NULL DEFAULT 'singleDevice' CHECK(device_type IN ('singleDevice', 'multiDevice')),
  backed_up INTEGER NOT NULL DEFAULT 0 CHECK(backed_up IN (0, 1)),
  aaguid TEXT,
  label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 64),
  created_at TEXT NOT NULL,
  last_used_at TEXT
);

-- Short-lived, single-use WebAuthn challenges consumed atomically on verify.
CREATE TABLE admin_passkey_challenges (
  id TEXT PRIMARY KEY NOT NULL,
  challenge TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL CHECK(purpose IN ('register', 'authenticate', 'mfa')),
  rp_id TEXT NOT NULL,
  origin TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expire_at TEXT NOT NULL
);

CREATE INDEX idx_admin_passkeys_created_at
ON admin_passkeys(created_at DESC);

CREATE INDEX idx_admin_passkeys_rp_id_created_at
ON admin_passkeys(rp_id, created_at DESC);

CREATE INDEX idx_admin_passkey_challenges_expire_at
ON admin_passkey_challenges(expire_at);
