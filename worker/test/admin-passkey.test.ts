import { Buffer } from 'node:buffer'
import { createExecutionContext, env, SELF } from 'cloudflare:test'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import worker from '../src/index'
import { cleanupExpiredShares } from '../src/lib/cleanup'
import {
  decodeCbor,
  derEcdsaToP1363,
  encodeBase64Url,
  verifyRegistrationResponse,
} from '../src/lib/passkey'
import type { Env } from '../src/types'

const textEncoder = new TextEncoder()

describe('administrator WebAuthn passkeys', () => {
  beforeAll(async () => {
    await env.DB.batch([
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS abuse_counters (
        key TEXT PRIMARY KEY,
        action TEXT NOT NULL,
        ip_hash TEXT NOT NULL,
        bucket_start TEXT NOT NULL,
        count INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      )`),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        action TEXT NOT NULL,
        share_id TEXT,
        subject_type TEXT,
        subject_name TEXT,
        size_bytes INTEGER,
        ip_hash TEXT,
        user_agent_hash TEXT,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS admin_passkeys (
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
      )`),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS admin_passkey_challenges (
        id TEXT PRIMARY KEY NOT NULL,
        challenge TEXT NOT NULL UNIQUE,
        purpose TEXT NOT NULL CHECK(purpose IN ('register', 'authenticate', 'mfa')),
        rp_id TEXT NOT NULL,
        origin TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expire_at TEXT NOT NULL
      )`),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS shares (
        id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE,
        type TEXT NOT NULL, r2_key TEXT NOT NULL, display_name TEXT,
        mime_type TEXT, size_bytes INTEGER NOT NULL, title TEXT,
        created_at TEXT NOT NULL, expire_at TEXT NOT NULL, deleted_at TEXT,
        max_downloads INTEGER, download_count INTEGER NOT NULL,
        created_ip_hash TEXT, last_access_at TEXT, object_etag TEXT,
        object_uploaded_at TEXT, blob_id TEXT
      )`),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS upload_sessions (
        id TEXT PRIMARY KEY, share_id TEXT NOT NULL UNIQUE,
        upload_id TEXT NOT NULL, code_hash TEXT NOT NULL UNIQUE,
        r2_key TEXT NOT NULL, display_name TEXT NOT NULL, mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL, title TEXT, expire_at TEXT NOT NULL,
        max_downloads INTEGER, created_ip_hash TEXT, created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS file_blobs (
        id TEXT PRIMARY KEY,
        fingerprint_algorithm TEXT,
        content_fingerprint TEXT,
        r2_key TEXT NOT NULL UNIQUE,
        size_bytes INTEGER NOT NULL,
        object_etag TEXT,
        object_uploaded_at TEXT,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        orphaned_at TEXT
      )`),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS upload_cleanup_jobs (
        id TEXT PRIMARY KEY,
        upload_id TEXT NOT NULL,
        r2_key TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        claimed_at TEXT NOT NULL
      )`),
    ])
  })

  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM settings'),
      env.DB.prepare('DELETE FROM abuse_counters'),
      env.DB.prepare('DELETE FROM audit_logs'),
      env.DB.prepare('DELETE FROM admin_passkeys'),
      env.DB.prepare('DELETE FROM admin_passkey_challenges'),
    ])
  })

  it('reports password-only authentication before any passkey is registered and prevents premature lockout', async () => {
    const methodsRes = await SELF.fetch('https://example.test/admin/auth-methods')
    expect(methodsRes.status).toBe(200)
    await expect(methodsRes.json()).resolves.toMatchObject({
      code: 200,
      data: {
        password_enabled: true,
        passkey_enabled: false,
      },
    })

    const unauthList = await SELF.fetch('https://example.test/admin/passkeys')
    expect(unauthList.status).toBe(401)

    const sessionCookie = await passwordLoginCookie('https://example.test')
    const enableWithoutKeys = await SELF.fetch('https://example.test/admin/config', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: sessionCookie,
        Origin: 'https://example.test',
      },
      body: JSON.stringify({
        security: { passkey_only: 1 },
      }),
    })
    expect(enableWithoutKeys.status).toBe(400)
    await expect(enableWithoutKeys.json()).resolves.toMatchObject({
      error_code: 'api.admin.passkeyRequiredForPasswordless',
    })
  })

  it('registers and authenticates synced ES256 passkeys end-to-end with single-use challenges', async () => {
    const origin = 'https://example.test'
    const rpId = 'example.test'
    const adminCookie = await passwordLoginCookie(origin)

    const authnr = await createVirtualEs256Authenticator({
      rpId,
      synced: true,
      initialCounter: 0,
    })

    const regOptsRes = await SELF.fetch(`${origin}/admin/passkeys/register/options`, {
      method: 'POST',
      headers: {
        Cookie: adminCookie,
        Origin: origin,
      },
    })
    expect(regOptsRes.status).toBe(200)
    const regOptsBody = await regOptsRes.json<{
      data: {
        challenge_id: string
        public_key: { challenge: string; rp: { id: string } }
      }
    }>()
    expect(regOptsBody.data.public_key.rp.id).toBe(rpId)

    const attestation = await authnr.attest(regOptsBody.data.public_key.challenge, origin)
    const regVerifyRes = await SELF.fetch(`${origin}/admin/passkeys/register/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
        Origin: origin,
      },
      body: JSON.stringify({
        challenge_id: regOptsBody.data.challenge_id,
        label: 'MacBook Touch ID',
        credential: attestation,
      }),
    })
    expect(regVerifyRes.status).toBe(200)
    const registered = await regVerifyRes.json<{
      data: {
        passkey: {
          id: string
          label: string
          algorithm: number
          device_type: string
          backed_up: boolean
        }
      }
    }>()
    expect(registered.data.passkey).toMatchObject({
      label: 'MacBook Touch ID',
      algorithm: -7,
      device_type: 'multiDevice',
      backed_up: true,
    })

    // Replaying the consumed registration challenge must fail.
    const replayReg = await SELF.fetch(`${origin}/admin/passkeys/register/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
        Origin: origin,
      },
      body: JSON.stringify({
        challenge_id: regOptsBody.data.challenge_id,
        label: 'Replay',
        credential: attestation,
      }),
    })
    expect(replayReg.status).toBe(400)
    await expect(replayReg.json()).resolves.toMatchObject({
      error_code: 'api.admin.passkeyChallengeExpired',
    })

    // Re-registering the exact same credential_id with a fresh challenge must return 409.
    const secondRegOpts = await (await SELF.fetch(`${origin}/admin/passkeys/register/options`, {
      method: 'POST',
      headers: { Cookie: adminCookie, Origin: origin },
    })).json<{ data: { challenge_id: string; public_key: { challenge: string; excludeCredentials: Array<{ id: string }> } } }>()
    expect(secondRegOpts.data.public_key.excludeCredentials.map((c) => c.id)).toContain(authnr.credentialId)

    const duplicateAttestation = await authnr.attest(secondRegOpts.data.public_key.challenge, origin)
    const duplicateRes = await SELF.fetch(`${origin}/admin/passkeys/register/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
        Origin: origin,
      },
      body: JSON.stringify({
        challenge_id: secondRegOpts.data.challenge_id,
        label: 'Duplicate Mac',
        credential: duplicateAttestation,
      }),
    })
    expect(duplicateRes.status).toBe(409)
    await expect(duplicateRes.json()).resolves.toMatchObject({
      error_code: 'api.admin.passkeyAlreadyExists',
    })

    // Now authenticate passwordlessly via Passkey (twice, confirming synced counter 0 -> 0 is allowed).
    for (let attempt = 0; attempt < 2; attempt++) {
      const loginOptsRes = await SELF.fetch(`${origin}/admin/passkey/login/options`, {
        method: 'POST',
        headers: { Origin: origin },
      })
      expect(loginOptsRes.status).toBe(200)
      const loginOpts = await loginOptsRes.json<{
        data: {
          challenge_id: string
          public_key: { challenge: string; allowCredentials: Array<{ id: string }> }
        }
      }>()
      expect(loginOpts.data.public_key.allowCredentials[0]?.id).toBe(authnr.credentialId)

      const assertion = await authnr.assert(loginOpts.data.public_key.challenge, origin, 0)
      const loginVerifyRes = await SELF.fetch(`${origin}/admin/passkey/login/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: origin,
        },
        body: JSON.stringify({
          challenge_id: loginOpts.data.challenge_id,
          credential: assertion,
        }),
      })
      expect(loginVerifyRes.status).toBe(200)
      const loginBody = await loginVerifyRes.json<Record<string, unknown>>()
      expect(JSON.stringify(loginBody)).not.toContain('token')

      const passkeyCookie = cookiePair(loginVerifyRes.headers.get('set-cookie') || '')
      expect(passkeyCookie).toContain('admin_session=')

      const sessionRes = await SELF.fetch(`${origin}/admin/session`, {
        headers: { Cookie: passkeyCookie },
      })
      expect(sessionRes.status).toBe(200)

      // Replaying the consumed login challenge must fail immediately.
      const replayLogin = await SELF.fetch(`${origin}/admin/passkey/login/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: origin,
        },
        body: JSON.stringify({
          challenge_id: loginOpts.data.challenge_id,
          credential: assertion,
        }),
      })
      expect(replayLogin.status).toBe(400)
      await expect(replayLogin.json()).resolves.toMatchObject({
        error_code: 'api.admin.passkeyChallengeExpired',
      })
    }

    const logs = await env.DB.prepare(
      "SELECT action, subject_name FROM audit_logs WHERE action LIKE 'admin_passkey_%' ORDER BY created_at ASC",
    ).all<{ action: string; subject_name: string }>()
    expect(logs.results).toEqual([
      { action: 'admin_passkey_register', subject_name: 'MacBook Touch ID' },
      { action: 'admin_passkey_login', subject_name: 'MacBook Touch ID' },
      { action: 'admin_passkey_login', subject_name: 'MacBook Touch ID' },
    ])
  })

  it('supports EdDSA hardware security keys, enforces monotonic signCount, and blocks passkey-only lockout', async () => {
    const origin = 'http://localhost:8787'
    const rpId = 'localhost'
    const adminCookie = await passwordLoginCookie(origin)

    const yubiKey = await createVirtualEd25519Authenticator({
      rpId,
      initialCounter: 10,
    })

    const regOpts = await (await SELF.fetch(`${origin}/admin/passkeys/register/options`, {
      method: 'POST',
      headers: { Cookie: adminCookie, Origin: origin },
    })).json<{ data: { challenge_id: string; public_key: { challenge: string } } }>()

    const regVerify = await SELF.fetch(`${origin}/admin/passkeys/register/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
        Origin: origin,
      },
      body: JSON.stringify({
        challenge_id: regOpts.data.challenge_id,
        label: 'YubiKey 5C',
        credential: await yubiKey.attest(regOpts.data.public_key.challenge, origin),
      }),
    })
    expect(regVerify.status).toBe(200)
    const { data: { passkey } } = await regVerify.json<{ data: { passkey: { id: string; algorithm: number } } }>()
    expect(passkey.algorithm).toBe(-8)

    // Enable passkey-only mode now that a passkey is registered.
    const enablePasskeyOnly = await SELF.fetch(`${origin}/admin/config`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
        Origin: origin,
      },
      body: JSON.stringify({
        security: { passkey_only: 1 },
      }),
    })
    expect(enablePasskeyOnly.status).toBe(200)

    const authMethods = await (await SELF.fetch(`${origin}/admin/auth-methods`)).json<{
      data: { auth_mode: string; password_enabled: boolean; passkey_enabled: boolean; mfa_required: boolean }
    }>()
    expect(authMethods.data).toEqual({
      auth_mode: 'passwordless',
      password_enabled: false,
      passkey_enabled: true,
      mfa_required: false,
    })

    // Repeated blocked password attempts must not drain the passkey rate-limit bucket.
    await SELF.fetch(`${origin}/admin/config`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
        Origin: origin,
      },
      body: JSON.stringify({
        transfer: { rate_limit: { auth_per_15_min: 2 } },
      }),
    })
    for (let i = 0; i < 4; i++) {
      const attempt = await SELF.fetch(`${origin}/admin/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: origin, 'CF-Connecting-IP': '203.0.113.9' },
        body: JSON.stringify({ username: 'admin', password: 'local-test-password' }),
      })
      expect(attempt.status).toBe(403)
    }

    // Password login must now be blocked with 403 even with the correct password.
    const blockedPasswordLogin = await SELF.fetch(`${origin}/admin/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: origin,
      },
      body: JSON.stringify({
        username: 'admin',
        password: 'local-test-password',
      }),
    })
    expect(blockedPasswordLogin.status).toBe(403)
    await expect(blockedPasswordLogin.json()).resolves.toMatchObject({
      error_code: 'api.admin.passwordLoginDisabled',
    })

    // Hardware key login with advancing counter (10 -> 11) succeeds.
    const loginOpts1 = await (await SELF.fetch(`${origin}/admin/passkey/login/options`, {
      method: 'POST',
      headers: { Origin: origin },
    })).json<{ data: { challenge_id: string; public_key: { challenge: string } } }>()
    const loginRes1 = await SELF.fetch(`${origin}/admin/passkey/login/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({
        challenge_id: loginOpts1.data.challenge_id,
        credential: await yubiKey.assert(loginOpts1.data.public_key.challenge, origin, 11),
      }),
    })
    expect(loginRes1.status).toBe(200)

    // Cloned hardware key presenting stale counter (11 -> 11) must be rejected!
    const loginOpts2 = await (await SELF.fetch(`${origin}/admin/passkey/login/options`, {
      method: 'POST',
      headers: { Origin: origin },
    })).json<{ data: { challenge_id: string; public_key: { challenge: string } } }>()
    const staleCounterRes = await SELF.fetch(`${origin}/admin/passkey/login/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({
        challenge_id: loginOpts2.data.challenge_id,
        credential: await yubiKey.assert(loginOpts2.data.public_key.challenge, origin, 11),
      }),
    })
    expect(staleCounterRes.status).toBe(401)
    await expect(staleCounterRes.json()).resolves.toMatchObject({
      error_code: 'api.admin.passkeyVerifyFailed',
    })
    const cloneLog = await env.DB.prepare(
      "SELECT action, status FROM audit_logs WHERE action = 'admin_passkey_clone_rejected'",
    ).first<{ action: string; status: string }>()
    expect(cloneLog).toEqual({ action: 'admin_passkey_clone_rejected', status: 'failed' })

    // Rename passkey label.
    const renameRes = await SELF.fetch(`${origin}/admin/passkeys/${passkey.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
        Origin: origin,
      },
      body: JSON.stringify({ label: 'YubiKey Primary' }),
    })
    expect(renameRes.status).toBe(200)
    await expect(renameRes.json()).resolves.toMatchObject({
      data: { passkey: { label: 'YubiKey Primary' } },
    })

    // Deleting the last passkey while passkey_only is enabled must be refused.
    const blockedDelete = await SELF.fetch(`${origin}/admin/passkeys/${passkey.id}`, {
      method: 'DELETE',
      headers: {
        Cookie: adminCookie,
        Origin: origin,
      },
    })
    expect(blockedDelete.status).toBe(400)
    await expect(blockedDelete.json()).resolves.toMatchObject({
      error_code: 'api.admin.lastPasskeyProtected',
    })

    // Re-enabling password login allows removing the last passkey cleanly.
    const disablePasskeyOnly = await SELF.fetch(`${origin}/admin/config`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
        Origin: origin,
      },
      body: JSON.stringify({
        security: { passkey_only: 0 },
      }),
    })
    expect(disablePasskeyOnly.status).toBe(200)

    const allowedDelete = await SELF.fetch(`${origin}/admin/passkeys/${passkey.id}`, {
      method: 'DELETE',
      headers: {
        Cookie: adminCookie,
        Origin: origin,
      },
    })
    expect(allowedDelete.status).toBe(200)
  })

  it('rejects IP-literal relying parties, non-canonical DER signatures, and malformed CBOR', () => {
    expect(derEcdsaToP1363(new Uint8Array([0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x02]), 32)).not.toBeNull()
    // Non-minimal leading zero (0x00 followed by 0x01 without high bit set)
    expect(derEcdsaToP1363(new Uint8Array([0x30, 0x07, 0x02, 0x02, 0x00, 0x01, 0x02, 0x01, 0x02]), 32)).toBeNull()
    // Trailing garbage byte after sequence
    expect(derEcdsaToP1363(new Uint8Array([0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x02, 0xff]), 32)).toBeNull()
    // Indefinite-length CBOR byte string (0x5f) must throw
    expect(() => decodeCbor(new Uint8Array([0x5f, 0xff]))).toThrow()
  })

  it('rejects WebAuthn ceremonies requested over raw IP addresses', async () => {
    const adminCookie = await passwordLoginCookie('https://example.test')
    const ipOriginRes = await SELF.fetch('https://127.0.0.1/admin/passkeys/register/options', {
      method: 'POST',
      headers: {
        Cookie: adminCookie,
        Origin: 'https://127.0.0.1',
      },
    })
    expect(ipOriginRes.status).toBe(400)
    await expect(ipOriginRes.json()).resolves.toMatchObject({
      error_code: 'api.admin.passkeyInvalidDomain',
    })
  })

  it('enforces password + passkey two-factor (2FA) sign-in and blocks direct single-step bypass', async () => {
    const origin = 'https://mfa.example.test'
    const rpId = 'mfa.example.test'
    const adminCookie = await passwordLoginCookie(origin)
    const authnr = await createVirtualEs256Authenticator({
      rpId,
      synced: false,
      backupEligible: true,
      initialCounter: 0,
    })

    const regOpts = await (await SELF.fetch(`${origin}/admin/passkeys/register/options`, {
      method: 'POST',
      headers: { Cookie: adminCookie, Origin: origin },
    })).json<{ data: { challenge_id: string; public_key: { challenge: string } } }>()
    const regRes = await SELF.fetch(`${origin}/admin/passkeys/register/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie, Origin: origin },
      body: JSON.stringify({
        challenge_id: regOpts.data.challenge_id,
        label: '2FA Key',
        credential: await authnr.attest(regOpts.data.public_key.challenge, origin),
      }),
    })
    expect(regRes.status).toBe(200)

    const enableMfa = await SELF.fetch(`${origin}/admin/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie, Origin: origin },
      body: JSON.stringify({ security: { auth_mode: 'two_factor' } }),
    })
    expect(enableMfa.status).toBe(200)

    const methods = await (await SELF.fetch(`${origin}/admin/auth-methods`)).json<{
      data: { auth_mode: string; password_enabled: boolean; passkey_enabled: boolean; mfa_required: boolean }
    }>()
    expect(methods.data).toEqual({
      auth_mode: 'two_factor',
      password_enabled: true,
      passkey_enabled: false,
      mfa_required: true,
    })

    // Direct passwordless passkey login must be rejected while 2FA is active.
    const directPasskey = await SELF.fetch(`${origin}/admin/passkey/login/options`, {
      method: 'POST',
      headers: { Origin: origin },
    })
    expect(directPasskey.status).toBe(403)
    await expect(directPasskey.json()).resolves.toMatchObject({
      error_code: 'api.admin.passkeyMfaPasswordFirst',
    })

    // Step 1: password verification succeeds without issuing an admin_session cookie.
    const step1 = await SELF.fetch(`${origin}/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ username: 'admin', password: 'local-test-password' }),
    })
    expect(step1.status).toBe(200)
    expect(step1.headers.get('set-cookie')).toBeNull()
    const step1Body = await step1.json<{
      data: {
        mfa_required: boolean
        challenge_id: string
        public_key: { challenge: string; allowCredentials: Array<{ id: string }> }
      }
    }>()
    expect(step1Body.data.mfa_required).toBe(true)
    expect(step1Body.data.public_key.allowCredentials.map((c) => c.id)).toEqual([authnr.credentialId])

    // Attempting to redeem an MFA challenge on the single-step endpoint must fail.
    const wrongEndpoint = await SELF.fetch(`${origin}/admin/passkey/login/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({
        challenge_id: step1Body.data.challenge_id,
        credential: await authnr.assert(step1Body.data.public_key.challenge, origin, 0, true),
      }),
    })
    expect(wrongEndpoint.status).toBe(403)

    // Step 2: completing the MFA passkey assertion issues the admin_session cookie
    // and updates backed_up from 0 -> 1 when the authenticator becomes synced.
    const step2 = await SELF.fetch(`${origin}/admin/passkey/mfa/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({
        challenge_id: step1Body.data.challenge_id,
        credential: await authnr.assert(step1Body.data.public_key.challenge, origin, 0, true),
      }),
    })
    expect(step2.status).toBe(200)
    const mfaCookie = cookiePair(step2.headers.get('set-cookie') || '')
    expect(mfaCookie).toContain('admin_session=')

    const listBody = await (await SELF.fetch(`${origin}/admin/passkeys`, {
      headers: { Cookie: mfaCookie },
    })).json<{ data: { items: Array<{ backed_up: boolean; rp_id: string; current_rp: boolean }> } }>()
    expect(listBody.data.items[0]).toMatchObject({
      backed_up: true,
      rp_id: rpId,
      current_rp: true,
    })

    const mfaAudit = await env.DB.prepare(
      "SELECT action, status FROM audit_logs WHERE action = 'admin_passkey_mfa_login'",
    ).first<{ action: string; status: string }>()
    expect(mfaAudit).toEqual({ action: 'admin_passkey_mfa_login', status: 'success' })
  })

  it('isolates passkeys per rp_id to prevent cross-domain lockout and honours ADMIN_ALLOW_PASSWORD', async () => {
    const previewOrigin = 'https://preview-r2filebox.workers.dev'
    const customOrigin = 'https://box.example.test'

    const previewCookie = await passwordLoginCookie(previewOrigin)
    const previewAuthnr = await createVirtualEs256Authenticator({
      rpId: 'preview-r2filebox.workers.dev',
      synced: true,
      initialCounter: 0,
    })

    const regOpts = await (await SELF.fetch(`${previewOrigin}/admin/passkeys/register/options`, {
      method: 'POST',
      headers: { Cookie: previewCookie, Origin: previewOrigin },
    })).json<{ data: { challenge_id: string; public_key: { challenge: string } } }>()
    const regRes = await SELF.fetch(`${previewOrigin}/admin/passkeys/register/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: previewCookie, Origin: previewOrigin },
      body: JSON.stringify({
        challenge_id: regOpts.data.challenge_id,
        label: 'Preview Key',
        credential: await previewAuthnr.attest(regOpts.data.public_key.challenge, previewOrigin),
      }),
    })
    const { data: { passkey: previewKey } } = await regRes.json<{ data: { passkey: { id: string } } }>()

    // Enabling passwordless on the preview domain disables password login on previewOrigin...
    const enableRes = await SELF.fetch(`${previewOrigin}/admin/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: previewCookie, Origin: previewOrigin },
      body: JSON.stringify({ security: { auth_mode: 'passwordless' } }),
    })
    expect(enableRes.status).toBe(200)

    const previewBlocked = await SELF.fetch(`${previewOrigin}/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: previewOrigin },
      body: JSON.stringify({ username: 'admin', password: 'local-test-password' }),
    })
    expect(previewBlocked.status).toBe(403)

    // ...but customOrigin (which has 0 keys for box.example.test) stays accessible via password!
    const customMethods = await (await SELF.fetch(`${customOrigin}/admin/auth-methods`)).json<{
      data: { auth_mode: string; password_enabled: boolean; passkey_enabled: boolean }
    }>()
    expect(customMethods.data).toMatchObject({
      auth_mode: 'either',
      password_enabled: true,
      passkey_enabled: false,
    })
    const customCookie = await passwordLoginCookie(customOrigin)

    // Enabling passwordless from customOrigin without a key on customOrigin is refused.
    const prematureEnable = await SELF.fetch(`${customOrigin}/admin/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: customCookie, Origin: customOrigin },
      body: JSON.stringify({ security: { auth_mode: 'passwordless' } }),
    })
    expect(prematureEnable.status).toBe(400)

    // Emergency ADMIN_ALLOW_PASSWORD=true restores password login on previewOrigin too.
    const emergencyEnv = { ...env, ADMIN_ALLOW_PASSWORD: 'true' } as unknown as Env
    const emergencyLogin = await worker.fetch(
      new Request(`${previewOrigin}/admin/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: previewOrigin },
        body: JSON.stringify({ username: 'admin', password: 'local-test-password' }),
      }),
      emergencyEnv,
      createExecutionContext(),
    )
    expect(emergencyLogin.status).toBe(200)

    // Cleaning up the stale preview key from customOrigin is allowed and resets auth_mode when 0 keys remain.
    const deletePreviewFromCustom = await SELF.fetch(`${customOrigin}/admin/passkeys/${previewKey.id}`, {
      method: 'DELETE',
      headers: { Cookie: customCookie, Origin: customOrigin },
    })
    expect(deletePreviewFromCustom.status).toBe(200)

    const storedMode = await env.DB.prepare(
      "SELECT value FROM settings WHERE key = 'ADMIN_AUTH_MODE'",
    ).first<{ value: string }>()
    expect(storedMode?.value).toBe('either')

    // Even if admin_passkeys is wiped directly via raw D1 SQL while passwordless
    // remains in settings, registering a new key must clear the stale policy
    // rather than silently locking out password login again.
    await env.DB.prepare(
      "INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('ADMIN_AUTH_MODE', 'passwordless', ?)",
    ).bind(new Date().toISOString()).run()
    const freshAuthnr = await createVirtualEs256Authenticator({
      rpId: 'box.example.test',
      synced: true,
      initialCounter: 0,
    })
    const freshOpts = await (await SELF.fetch(`${customOrigin}/admin/passkeys/register/options`, {
      method: 'POST',
      headers: { Cookie: customCookie, Origin: customOrigin },
    })).json<{ data: { challenge_id: string; public_key: { challenge: string } } }>()
    const freshReg = await SELF.fetch(`${customOrigin}/admin/passkeys/register/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: customCookie, Origin: customOrigin },
      body: JSON.stringify({
        challenge_id: freshOpts.data.challenge_id,
        label: 'Fresh Production Key',
        credential: await freshAuthnr.attest(freshOpts.data.public_key.challenge, customOrigin),
      }),
    })
    expect(freshReg.status).toBe(200)
    const postManualWipeMethods = await (await SELF.fetch(`${customOrigin}/admin/auth-methods`)).json<{
      data: { auth_mode: string; password_enabled: boolean; passkey_enabled: boolean }
    }>()
    expect(postManualWipeMethods.data).toMatchObject({
      auth_mode: 'either',
      password_enabled: true,
      passkey_enabled: true,
    })
  })

  it('verifies RS256 (-257) passkeys, enforces COSE kty === 3, and purges expired challenges in scheduled cleanup', async () => {
    const origin = 'https://rsa.example.test'
    const rpId = 'rsa.example.test'
    const adminCookie = await passwordLoginCookie(origin)
    const rsaAuthnr = await createVirtualRs256Authenticator({ rpId, initialCounter: 1 })

    const regOpts = await (await SELF.fetch(`${origin}/admin/passkeys/register/options`, {
      method: 'POST',
      headers: { Cookie: adminCookie, Origin: origin },
    })).json<{ data: { challenge_id: string; public_key: { challenge: string } } }>()

    // Malformed COSE key claiming alg -257 with wrong kty (2 instead of 3) must be rejected.
    const badKtyCred = await rsaAuthnr.attest(regOpts.data.public_key.challenge, origin, 2)
    expect(await verifyRegistrationResponse({
      credential: badKtyCred,
      expectedChallenge: regOpts.data.public_key.challenge,
      expectedOrigin: origin,
      expectedRpId: rpId,
    })).toBeNull()

    const regRes = await SELF.fetch(`${origin}/admin/passkeys/register/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie, Origin: origin },
      body: JSON.stringify({
        challenge_id: regOpts.data.challenge_id,
        label: 'Windows Hello TPM',
        credential: await rsaAuthnr.attest(regOpts.data.public_key.challenge, origin),
      }),
    })
    expect(regRes.status).toBe(200)

    const loginOpts = await (await SELF.fetch(`${origin}/admin/passkey/login/options`, {
      method: 'POST',
      headers: { Origin: origin },
    })).json<{ data: { challenge_id: string; public_key: { challenge: string } } }>()
    const loginRes = await SELF.fetch(`${origin}/admin/passkey/login/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({
        challenge_id: loginOpts.data.challenge_id,
        credential: await rsaAuthnr.assert(loginOpts.data.public_key.challenge, origin, 2),
      }),
    })
    expect(loginRes.status).toBe(200)

    // Seed an expired challenge and verify scheduled cleanup purges it.
    const past = new Date(Date.now() - 60_000).toISOString()
    await env.DB.prepare(`
      INSERT INTO admin_passkey_challenges (id, challenge, purpose, rp_id, origin, created_at, expire_at)
      VALUES ('expired-ch', 'expired-nonce', 'authenticate', ?, ?, ?, ?)
    `).bind(rpId, origin, past, past).run()

    await cleanupExpiredShares(env.DB, env.BUCKET, 100)
    const remaining = await env.DB.prepare(
      "SELECT COUNT(*) AS c FROM admin_passkey_challenges WHERE id = 'expired-ch'",
    ).first<{ c: number }>()
    expect(remaining?.c).toBe(0)
  })
})

async function passwordLoginCookie(origin: string): Promise<string> {
  const response = await SELF.fetch(`${origin}/admin/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: origin,
    },
    body: JSON.stringify({
      username: 'admin',
      password: 'local-test-password',
    }),
  })
  expect(response.status).toBe(200)
  return cookiePair(response.headers.get('set-cookie') || '')
}

function cookiePair(setCookie: string): string {
  return setCookie.split(';', 1)[0]
}

// ---- Test WebAuthn Virtual Authenticators & CBOR / DER Helpers ------------

async function createVirtualEs256Authenticator(opts: {
  rpId: string
  synced: boolean
  backupEligible?: boolean
  initialCounter: number
}) {
  const credentialIdBytes = crypto.getRandomValues(new Uint8Array(32))
  const credentialId = encodeBase64Url(credentialIdBytes)
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  ) as CryptoKeyPair
  const publicJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey) as JsonWebKey
  const xBytes = new Uint8Array(Buffer.from(publicJwk.x!, 'base64url'))
  const yBytes = new Uint8Array(Buffer.from(publicJwk.y!, 'base64url'))

  const cosePublicKey = encodeCborMap([
    [1, 2], // kty: EC2
    [3, -7], // alg: ES256
    [-1, 1], // crv: P-256
    [-2, xBytes],
    [-3, yBytes],
  ])

  const eligible = opts.synced || Boolean(opts.backupEligible)
  const baseFlags = 0x01 | 0x04 | (eligible ? 0x08 : 0) | (opts.synced ? 0x10 : 0)

  return {
    credentialId,
    async attest(challenge: string, origin: string) {
      const rpIdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', textEncoder.encode(opts.rpId)))
      const authData = buildAttestedAuthData(
        rpIdHash,
        baseFlags | 0x40,
        opts.initialCounter,
        credentialIdBytes,
        cosePublicKey,
      )
      const attestationObject = encodeCborMap([
        ['fmt', 'none'],
        ['attStmt', encodeCborMap([])],
        ['authData', authData],
      ])
      const clientDataJSON = textEncoder.encode(JSON.stringify({
        type: 'webauthn.create',
        challenge,
        origin,
        crossOrigin: false,
      }))
      return {
        id: credentialId,
        rawId: credentialId,
        type: 'public-key' as const,
        response: {
          clientDataJSON: encodeBase64Url(clientDataJSON),
          attestationObject: encodeBase64Url(attestationObject),
          transports: opts.synced ? ['internal', 'hybrid'] : ['usb'],
        },
      }
    },
    async assert(challenge: string, origin: string, signCount: number, backedUpNow = opts.synced) {
      const rpIdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', textEncoder.encode(opts.rpId)))
      const assertionFlags = 0x01 | 0x04 | ((eligible || backedUpNow) ? 0x08 : 0) | (backedUpNow ? 0x10 : 0)
      const authData = buildAssertionAuthData(rpIdHash, assertionFlags, signCount)
      const clientDataBytes = textEncoder.encode(JSON.stringify({
        type: 'webauthn.get',
        challenge,
        origin,
        crossOrigin: false,
      }))
      const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes))
      const signedPayload = concatBytes([authData, clientDataHash])
      const p1363Sig = new Uint8Array(
        await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keyPair.privateKey, signedPayload),
      )
      const derSig = p1363ToDerEcdsa(p1363Sig)
      return {
        id: credentialId,
        rawId: credentialId,
        type: 'public-key' as const,
        response: {
          clientDataJSON: encodeBase64Url(clientDataBytes),
          authenticatorData: encodeBase64Url(authData),
          signature: encodeBase64Url(derSig),
          userHandle: null,
        },
      }
    },
  }
}

async function createVirtualEd25519Authenticator(opts: {
  rpId: string
  initialCounter: number
}) {
  const credentialIdBytes = crypto.getRandomValues(new Uint8Array(24))
  const credentialId = encodeBase64Url(credentialIdBytes)
  const keyPair = await crypto.subtle.generateKey(
    { name: 'Ed25519' },
    true,
    ['sign', 'verify'],
  ) as CryptoKeyPair
  const publicJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey) as JsonWebKey
  const xBytes = new Uint8Array(Buffer.from(publicJwk.x!, 'base64url'))

  const cosePublicKey = encodeCborMap([
    [1, 1], // kty: OKP
    [3, -8], // alg: EdDSA
    [-1, 6], // crv: Ed25519
    [-2, xBytes],
  ])

  const baseFlags = 0x01 | 0x04

  return {
    credentialId,
    async attest(challenge: string, origin: string) {
      const rpIdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', textEncoder.encode(opts.rpId)))
      const authData = buildAttestedAuthData(
        rpIdHash,
        baseFlags | 0x40,
        opts.initialCounter,
        credentialIdBytes,
        cosePublicKey,
      )
      const attestationObject = encodeCborMap([
        ['fmt', 'none'],
        ['attStmt', encodeCborMap([])],
        ['authData', authData],
      ])
      const clientDataJSON = textEncoder.encode(JSON.stringify({
        type: 'webauthn.create',
        challenge,
        origin,
      }))
      return {
        id: credentialId,
        rawId: credentialId,
        type: 'public-key' as const,
        response: {
          clientDataJSON: encodeBase64Url(clientDataJSON),
          attestationObject: encodeBase64Url(attestationObject),
          transports: ['usb'],
        },
      }
    },
    async assert(challenge: string, origin: string, signCount: number) {
      const rpIdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', textEncoder.encode(opts.rpId)))
      const authData = buildAssertionAuthData(rpIdHash, baseFlags, signCount)
      const clientDataBytes = textEncoder.encode(JSON.stringify({
        type: 'webauthn.get',
        challenge,
        origin,
      }))
      const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes))
      const signedPayload = concatBytes([authData, clientDataHash])
      const sig = new Uint8Array(
        await crypto.subtle.sign({ name: 'Ed25519' }, keyPair.privateKey, signedPayload),
      )
      return {
        id: credentialId,
        rawId: credentialId,
        type: 'public-key' as const,
        response: {
          clientDataJSON: encodeBase64Url(clientDataBytes),
          authenticatorData: encodeBase64Url(authData),
          signature: encodeBase64Url(sig),
          userHandle: null,
        },
      }
    },
  }
}

async function createVirtualRs256Authenticator(opts: {
  rpId: string
  initialCounter: number
}) {
  const credentialIdBytes = crypto.getRandomValues(new Uint8Array(24))
  const credentialId = encodeBase64Url(credentialIdBytes)
  const keyPair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([0x01, 0x00, 0x01]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  ) as CryptoKeyPair
  const publicJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey) as JsonWebKey
  const nBytes = new Uint8Array(Buffer.from(publicJwk.n!, 'base64url'))
  const eBytes = new Uint8Array(Buffer.from(publicJwk.e!, 'base64url'))

  const baseFlags = 0x01 | 0x04

  return {
    credentialId,
    async attest(challenge: string, origin: string, kty = 3) {
      const cosePublicKey = encodeCborMap([
        [1, kty], // kty: RSA (3)
        [3, -257], // alg: RS256
        [-1, nBytes],
        [-2, eBytes],
      ])
      const rpIdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', textEncoder.encode(opts.rpId)))
      const authData = buildAttestedAuthData(
        rpIdHash,
        baseFlags | 0x40,
        opts.initialCounter,
        credentialIdBytes,
        cosePublicKey,
      )
      const attestationObject = encodeCborMap([
        ['fmt', 'none'],
        ['attStmt', encodeCborMap([])],
        ['authData', authData],
      ])
      const clientDataJSON = textEncoder.encode(JSON.stringify({
        type: 'webauthn.create',
        challenge,
        origin,
      }))
      return {
        id: credentialId,
        rawId: credentialId,
        type: 'public-key' as const,
        response: {
          clientDataJSON: encodeBase64Url(clientDataJSON),
          attestationObject: encodeBase64Url(attestationObject),
          transports: ['internal'],
        },
      }
    },
    async assert(challenge: string, origin: string, signCount: number) {
      const rpIdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', textEncoder.encode(opts.rpId)))
      const authData = buildAssertionAuthData(rpIdHash, baseFlags, signCount)
      const clientDataBytes = textEncoder.encode(JSON.stringify({
        type: 'webauthn.get',
        challenge,
        origin,
      }))
      const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes))
      const signedPayload = concatBytes([authData, clientDataHash])
      const sig = new Uint8Array(
        await crypto.subtle.sign({ name: 'RSASSA-PKCS1-v1_5' }, keyPair.privateKey, signedPayload),
      )
      return {
        id: credentialId,
        rawId: credentialId,
        type: 'public-key' as const,
        response: {
          clientDataJSON: encodeBase64Url(clientDataBytes),
          authenticatorData: encodeBase64Url(authData),
          signature: encodeBase64Url(sig),
          userHandle: null,
        },
      }
    },
  }
}

function buildAssertionAuthData(rpIdHash: Uint8Array, flags: number, signCount: number): Uint8Array {
  const header = new Uint8Array(37)
  header.set(rpIdHash, 0)
  header[32] = flags
  new DataView(header.buffer).setUint32(33, signCount, false)
  return header
}

function buildAttestedAuthData(
  rpIdHash: Uint8Array,
  flags: number,
  signCount: number,
  credentialIdBytes: Uint8Array,
  coseKeyBytes: Uint8Array,
): Uint8Array {
  const header = buildAssertionAuthData(rpIdHash, flags, signCount)
  const aaguid = new Uint8Array(16)
  const lenBytes = new Uint8Array(2)
  new DataView(lenBytes.buffer).setUint16(0, credentialIdBytes.byteLength, false)
  return concatBytes([header, aaguid, lenBytes, credentialIdBytes, coseKeyBytes])
}

function p1363ToDerEcdsa(p1363: Uint8Array): Uint8Array {
  const half = p1363.byteLength / 2
  const rDer = encodeDerInteger(p1363.subarray(0, half))
  const sDer = encodeDerInteger(p1363.subarray(half))
  return concatBytes([new Uint8Array([0x30, rDer.byteLength + sDer.byteLength]), rDer, sDer])
}

function encodeDerInteger(raw: Uint8Array): Uint8Array {
  let start = 0
  while (start < raw.byteLength - 1 && raw[start] === 0) start++
  const stripped = raw.subarray(start)
  const needsZeroPad = (stripped[0] & 0x80) !== 0
  const body = needsZeroPad ? concatBytes([new Uint8Array([0x00]), stripped]) : stripped
  return concatBytes([new Uint8Array([0x02, body.byteLength]), body])
}

class PreEncodedCbor {
  readonly bytes: Uint8Array
  constructor(bytes: Uint8Array) {
    this.bytes = bytes
  }
}

function encodeCborMap(entries: Array<[string | number, unknown]>): Uint8Array {
  const chunks: Uint8Array[] = [encodeCborHead(5, entries.length)]
  for (const [k, v] of entries) {
    chunks.push(encodeCborValue(k), encodeCborValue(v))
  }
  return new PreEncodedCbor(concatBytes(chunks)).bytes
}

function encodeCborValue(value: unknown): Uint8Array {
  if (value instanceof PreEncodedCbor) return value.bytes
  if (typeof value === 'number') {
    if (value >= 0) return encodeCborHead(0, value)
    return encodeCborHead(1, -1 - value)
  }
  if (typeof value === 'string') {
    const utf8 = textEncoder.encode(value)
    return concatBytes([encodeCborHead(3, utf8.byteLength), utf8])
  }
  if (value instanceof Uint8Array) {
    // Distinguish raw byte string vs nested CBOR map only when wrapped; raw
    // Uint8Array values here are CBOR byte strings unless pre-encoded.
    if (isPreEncodedEmptyMap(value)) return value
    return concatBytes([encodeCborHead(2, value.byteLength), value])
  }
  throw new Error('Unsupported test CBOR value')
}

function isPreEncodedEmptyMap(bytes: Uint8Array): boolean {
  return bytes.byteLength === 1 && bytes[0] === 0xa0
}

function encodeCborHead(major: number, arg: number): Uint8Array {
  const prefix = major << 5
  if (arg < 24) return new Uint8Array([prefix | arg])
  if (arg < 256) return new Uint8Array([prefix | 24, arg])
  if (arg < 65536) {
    const out = new Uint8Array(3)
    out[0] = prefix | 25
    new DataView(out.buffer).setUint16(1, arg, false)
    return out
  }
  const out = new Uint8Array(5)
  out[0] = prefix | 26
  new DataView(out.buffer).setUint32(1, arg, false)
  return out
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0)
  const merged = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    merged.set(part, offset)
    offset += part.byteLength
  }
  return merged
}
