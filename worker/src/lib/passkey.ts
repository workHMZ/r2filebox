import { Buffer } from 'node:buffer'
import { timingSafeEqual as cryptoTimingSafeEqual } from 'node:crypto'
import type { PasskeyAlgorithm, PasskeyDeviceType } from '../types'

const textEncoder = new TextEncoder()
const fatalUtf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })

export const WEBAUTHN_CHALLENGE_TTL_MS = 5 * 60 * 1000
export const WEBAUTHN_TIMEOUT_MS = 60 * 1000
export const MAX_ADMIN_PASSKEYS = 20
export const SUPPORTED_COSE_ALGORITHMS: readonly PasskeyAlgorithm[] = [-8, -7, -257]

const ALLOWED_TRANSPORTS = new Set([
  'ble',
  'cable',
  'hybrid',
  'internal',
  'nfc',
  'smart-card',
  'usb',
])

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/
const MAX_CLIENT_DATA_BYTES = 8 * 1024
const MAX_ATTESTATION_OBJECT_BYTES = 16 * 1024
const MAX_AUTH_DATA_BYTES = 8 * 1024
const MAX_SIGNATURE_BYTES = 1024
const MIN_CREDENTIAL_ID_BYTES = 16
const MAX_CREDENTIAL_ID_BYTES = 1023
const MAX_CBOR_DEPTH = 6
const MAX_CBOR_COLLECTION_ITEMS = 128

const AUTH_FLAG_UP = 0x01
const AUTH_FLAG_UV = 0x04
const AUTH_FLAG_BE = 0x08
const AUTH_FLAG_BS = 0x10
const AUTH_FLAG_AT = 0x40
const AUTH_FLAG_ED = 0x80

export interface RelyingPartyContext {
  rpId: string
  origin: string
}

export interface VerifiedRegistrationCredential {
  credentialId: string
  publicKeyJwk: string
  algorithm: PasskeyAlgorithm
  counter: number
  transports: string[]
  deviceType: PasskeyDeviceType
  backedUp: boolean
  aaguid: string | null
}

export interface VerifiedAuthenticationAssertion {
  nextCounter: number
  deviceType: PasskeyDeviceType
  backedUp: boolean
}

export type VerifyAuthenticationResult =
  | { ok: true, assertion: VerifiedAuthenticationAssertion }
  | { ok: false, reason: 'counter_regression' | 'invalid_assertion' }

export function encodeBase64Url(input: ArrayBuffer | Uint8Array): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  return Buffer.from(bytes).toString('base64url')
}

export function decodeBase64Url(value: unknown): Uint8Array | null {
  if (typeof value !== 'string' || !value.length || !BASE64URL_PATTERN.test(value)) {
    return null
  }
  const decoded = new Uint8Array(Buffer.from(value, 'base64url'))
  if (!decoded.byteLength || encodeBase64Url(decoded) !== value) {
    return null
  }
  return decoded
}

export function generateWebAuthnChallenge(): string {
  const nonce = crypto.getRandomValues(new Uint8Array(32))
  return encodeBase64Url(nonce)
}

export async function deriveAdminWebAuthnUserId(username: string, pepper: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    textEncoder.encode(`${pepper}:r2filebox-admin-webauthn:${username}`),
  )
  return encodeBase64Url(digest)
}

/**
 * WebAuthn requires a registrable domain name (or localhost) rather than an IP
 * literal, and browsers restrict navigator.credentials to secure contexts.
 */
export function resolveWebAuthnRelyingParty(requestUrl: string): RelyingPartyContext | null {
  let parsed: URL
  try {
    parsed = new URL(requestUrl)
  } catch {
    return null
  }

  const hostname = parsed.hostname.toLowerCase()
  if (!hostname || hostname.length > 253 || hostname.endsWith('.')) return null
  if (isIpLiteralHostname(hostname)) return null

  const isLocalhost = hostname === 'localhost' || hostname.endsWith('.localhost')
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocalhost)) {
    return null
  }

  return {
    rpId: hostname,
    origin: parsed.origin,
  }
}

export function normalizePasskeyLabel(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const trimmed = input.trim()
  if (!trimmed.length || trimmed.length > 64) return null
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return null
  return trimmed
}

export function normalizeAuthenticatorTransports(input: unknown): string[] {
  if (!Array.isArray(input)) return []
  const unique = new Set<string>()
  for (const item of input) {
    if (typeof item === 'string' && ALLOWED_TRANSPORTS.has(item)) {
      unique.add(item)
    }
  }
  return [...unique]
}

export function parseStoredTransports(stored: string | null): string[] {
  if (!stored) return []
  try {
    return normalizeAuthenticatorTransports(JSON.parse(stored))
  } catch {
    return []
  }
}

export async function verifyRegistrationResponse(options: {
  credential: unknown
  expectedChallenge: string
  expectedOrigin: string
  expectedRpId: string
}): Promise<VerifiedRegistrationCredential | null> {
  try {
    const cred = asRecord(options.credential)
    if (!cred || cred.type !== 'public-key') return null

    const credentialId = typeof cred.id === 'string' ? cred.id : ''
    const rawId = typeof cred.rawId === 'string' ? cred.rawId : ''
    if (!credentialId || credentialId !== rawId) return null

    const credentialIdBytes = decodeBase64Url(credentialId)
    if (
      !credentialIdBytes ||
      credentialIdBytes.byteLength < MIN_CREDENTIAL_ID_BYTES ||
      credentialIdBytes.byteLength > MAX_CREDENTIAL_ID_BYTES
    ) {
      return null
    }

    const response = asRecord(cred.response)
    if (!response) return null

    const clientDataBytes = decodeBoundedBase64Url(response.clientDataJSON, MAX_CLIENT_DATA_BYTES)
    const attestationBytes = decodeBoundedBase64Url(response.attestationObject, MAX_ATTESTATION_OBJECT_BYTES)
    if (!clientDataBytes || !attestationBytes) return null

    const clientDataValid = verifyClientDataJson(clientDataBytes, {
      expectedType: 'webauthn.create',
      expectedChallenge: options.expectedChallenge,
      expectedOrigin: options.expectedOrigin,
    })
    if (!clientDataValid) return null

    const attestation = decodeCbor(attestationBytes)
    if (!(attestation instanceof Map)) return null
    const fmt = attestation.get('fmt')
    const authData = attestation.get('authData')
    if (typeof fmt !== 'string' || !(authData instanceof Uint8Array)) return null
    if (authData.byteLength < 55 || authData.byteLength > MAX_AUTH_DATA_BYTES) return null

    const parsedAuth = await parseAndVerifyAuthenticatorData(authData, options.expectedRpId, true)
    if (!parsedAuth || !parsedAuth.attested) return null

    if (!timingSafeEqual(parsedAuth.attested.credentialIdBytes, credentialIdBytes)) {
      return null
    }

    const validatedKey = await parseAndValidateCosePublicKey(parsedAuth.attested.cosePublicKey)
    if (!validatedKey) return null

    const transports = normalizeAuthenticatorTransports(response.transports)

    return {
      credentialId,
      publicKeyJwk: JSON.stringify(validatedKey.jwk),
      algorithm: validatedKey.algorithm,
      counter: parsedAuth.signCount,
      transports,
      deviceType: parsedAuth.deviceType,
      backedUp: parsedAuth.backedUp,
      aaguid: parsedAuth.attested.aaguid,
    }
  } catch {
    return null
  }
}

export async function verifyAuthenticationResponse(options: {
  credential: unknown
  expectedChallenge: string
  expectedOrigin: string
  expectedRpId: string
  storedCredentialId: string
  storedPublicKeyJwk: string
  storedAlgorithm: PasskeyAlgorithm
  storedCounter: number
}): Promise<VerifyAuthenticationResult> {
  try {
    const cred = asRecord(options.credential)
    if (!cred || cred.type !== 'public-key') {
      return { ok: false, reason: 'invalid_assertion' }
    }

    const credentialId = typeof cred.id === 'string' ? cred.id : ''
    const rawId = typeof cred.rawId === 'string' ? cred.rawId : ''
    if (!credentialId || credentialId !== rawId || credentialId !== options.storedCredentialId) {
      return { ok: false, reason: 'invalid_assertion' }
    }

    const response = asRecord(cred.response)
    if (!response) return { ok: false, reason: 'invalid_assertion' }

    const clientDataBytes = decodeBoundedBase64Url(response.clientDataJSON, MAX_CLIENT_DATA_BYTES)
    const authDataBytes = decodeBoundedBase64Url(response.authenticatorData, MAX_AUTH_DATA_BYTES)
    const signatureBytes = decodeBoundedBase64Url(response.signature, MAX_SIGNATURE_BYTES)
    if (!clientDataBytes || !authDataBytes || !signatureBytes) {
      return { ok: false, reason: 'invalid_assertion' }
    }

    const clientDataValid = verifyClientDataJson(clientDataBytes, {
      expectedType: 'webauthn.get',
      expectedChallenge: options.expectedChallenge,
      expectedOrigin: options.expectedOrigin,
    })
    if (!clientDataValid) return { ok: false, reason: 'invalid_assertion' }

    const parsedAuth = await parseAndVerifyAuthenticatorData(authDataBytes, options.expectedRpId, false)
    if (!parsedAuth) return { ok: false, reason: 'invalid_assertion' }

    const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes))
    const signedData = new Uint8Array(authDataBytes.byteLength + clientDataHash.byteLength)
    signedData.set(authDataBytes, 0)
    signedData.set(clientDataHash, authDataBytes.byteLength)

    const jwk = JSON.parse(options.storedPublicKeyJwk) as JsonWebKey
    const signatureValid = await verifyCoseSignature(
      options.storedAlgorithm,
      jwk,
      signatureBytes,
      signedData,
    )
    if (!signatureValid) return { ok: false, reason: 'invalid_assertion' }

    // Synced passkeys legitimately keep signCount at 0; counter-supporting
    // authenticators must strictly advance on each valid assertion. Checking
    // after signature verification avoids false clone alerts on bogus inputs.
    if (options.storedCounter > 0 || parsedAuth.signCount > 0) {
      if (parsedAuth.signCount <= options.storedCounter) {
        return { ok: false, reason: 'counter_regression' }
      }
    }

    return {
      ok: true,
      assertion: {
        nextCounter: parsedAuth.signCount,
        deviceType: parsedAuth.deviceType,
        backedUp: parsedAuth.backedUp,
      },
    }
  } catch {
    return { ok: false, reason: 'invalid_assertion' }
  }
}

function isIpLiteralHostname(hostname: string): boolean {
  if (hostname.startsWith('[') || hostname.includes(':')) return true
  const labels = hostname.split('.')
  const lastLabel = labels[labels.length - 1] || ''
  return /^\d+$/.test(lastLabel)
}

function decodeBoundedBase64Url(value: unknown, maxBytes: number): Uint8Array | null {
  if (typeof value !== 'string' || value.length > Math.ceil(maxBytes * 1.5) + 4) return null
  const decoded = decodeBase64Url(value)
  if (!decoded || decoded.byteLength > maxBytes) return null
  return decoded
}

function verifyClientDataJson(
  clientDataBytes: Uint8Array,
  expected: {
    expectedType: 'webauthn.create' | 'webauthn.get'
    expectedChallenge: string
    expectedOrigin: string
  },
): boolean {
  let parsed: unknown
  try {
    parsed = JSON.parse(fatalUtf8Decoder.decode(clientDataBytes))
  } catch {
    return false
  }
  const record = asRecord(parsed)
  if (!record) return false
  if (record.type !== expected.expectedType) return false
  if (record.origin !== expected.expectedOrigin) return false
  if (record.crossOrigin === true) return false
  if (typeof record.challenge !== 'string') return false

  return timingSafeEqual(
    textEncoder.encode(record.challenge),
    textEncoder.encode(expected.expectedChallenge),
  )
}

interface ParsedAttestedCredential {
  aaguid: string
  credentialIdBytes: Uint8Array
  cosePublicKey: Map<string | number, unknown>
}

interface ParsedAuthenticatorData {
  signCount: number
  deviceType: PasskeyDeviceType
  backedUp: boolean
  attested: ParsedAttestedCredential | null
}

async function parseAndVerifyAuthenticatorData(
  authData: Uint8Array,
  expectedRpId: string,
  requireAttestedCredential: boolean,
): Promise<ParsedAuthenticatorData | null> {
  if (authData.byteLength < 37) return null

  const expectedRpIdHash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', textEncoder.encode(expectedRpId)),
  )
  const actualRpIdHash = authData.subarray(0, 32)
  if (!timingSafeEqual(actualRpIdHash, expectedRpIdHash)) return null

  const flags = authData[32]
  const userPresent = (flags & AUTH_FLAG_UP) !== 0
  const userVerified = (flags & AUTH_FLAG_UV) !== 0
  const backupEligible = (flags & AUTH_FLAG_BE) !== 0
  const backedUp = (flags & AUTH_FLAG_BS) !== 0
  const hasAttestedData = (flags & AUTH_FLAG_AT) !== 0
  const hasExtensions = (flags & AUTH_FLAG_ED) !== 0

  if (!userPresent || !userVerified) return null
  if (!backupEligible && backedUp) return null
  if (requireAttestedCredential && !hasAttestedData) return null

  const view = new DataView(authData.buffer, authData.byteOffset, authData.byteLength)
  const signCount = view.getUint32(33, false)

  let offset = 37
  let attested: ParsedAttestedCredential | null = null

  if (hasAttestedData) {
    if (authData.byteLength < 55) return null
    const aaguid = formatUuid(authData.subarray(37, 53))
    const credIdLen = view.getUint16(53, false)
    if (credIdLen < MIN_CREDENTIAL_ID_BYTES || credIdLen > MAX_CREDENTIAL_ID_BYTES) return null
    const coseOffset = 55 + credIdLen
    if (authData.byteLength <= coseOffset) return null

    const credentialIdBytes = authData.subarray(55, coseOffset)
    const decodedKey = decodeCborItem(authData, coseOffset, 0)
    if (!decodedKey || !(decodedKey.value instanceof Map)) return null

    attested = {
      aaguid,
      credentialIdBytes,
      cosePublicKey: decodedKey.value,
    }
    offset = decodedKey.nextOffset
  }

  if (hasExtensions) {
    if (offset >= authData.byteLength) return null
    const decodedExt = decodeCborItem(authData, offset, 0)
    if (!decodedExt || !(decodedExt.value instanceof Map)) return null
    offset = decodedExt.nextOffset
  }

  if (offset !== authData.byteLength) return null

  return {
    signCount,
    deviceType: backupEligible ? 'multiDevice' : 'singleDevice',
    backedUp,
    attested,
  }
}

async function parseAndValidateCosePublicKey(
  coseKey: Map<string | number, unknown>,
): Promise<{ algorithm: PasskeyAlgorithm, jwk: JsonWebKey } | null> {
  const kty = coseKey.get(1)
  const alg = coseKey.get(3)

  if (alg === -7) {
    // COSE EC2 (2) on P-256 (1) with ES256 (-7)
    const crv = coseKey.get(-1)
    const x = coseKey.get(-2)
    const y = coseKey.get(-3)
    if (
      kty !== 2 ||
      crv !== 1 ||
      !(x instanceof Uint8Array) ||
      !(y instanceof Uint8Array) ||
      x.byteLength !== 32 ||
      y.byteLength !== 32
    ) {
      return null
    }
    const jwk: JsonWebKey = {
      kty: 'EC',
      crv: 'P-256',
      x: encodeBase64Url(x),
      y: encodeBase64Url(y),
      ext: true,
    }
    await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    )
    return { algorithm: -7, jwk }
  }

  if (alg === -8) {
    // COSE OKP (1) on Ed25519 (6) with EdDSA (-8)
    const crv = coseKey.get(-1)
    const x = coseKey.get(-2)
    if (
      kty !== 1 ||
      crv !== 6 ||
      !(x instanceof Uint8Array) ||
      x.byteLength !== 32
    ) {
      return null
    }
    const jwk: JsonWebKey = {
      kty: 'OKP',
      crv: 'Ed25519',
      x: encodeBase64Url(x),
      ext: true,
    }
    await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'Ed25519' },
      false,
      ['verify'],
    )
    return { algorithm: -8, jwk }
  }

  if (alg === -257) {
    // COSE RSA (3) with RS256 (-257)
    const nRaw = coseKey.get(-1)
    const eRaw = coseKey.get(-2)
    if (kty !== 3 || !(nRaw instanceof Uint8Array) || !(eRaw instanceof Uint8Array)) return null
    const n = trimUnsignedBigEndian(nRaw)
    const e = trimUnsignedBigEndian(eRaw)
    if (n.byteLength < 256 || n.byteLength > 1024) return null
    if (e.byteLength < 1 || e.byteLength > 8 || (e[e.byteLength - 1] & 1) === 0) return null
    let exponentValue = 0n
    for (const byte of e) exponentValue = (exponentValue << 8n) | BigInt(byte)
    if (exponentValue < 65537n) return null

    const jwk: JsonWebKey = {
      kty: 'RSA',
      alg: 'RS256',
      n: encodeBase64Url(n),
      e: encodeBase64Url(e),
      ext: true,
    }
    await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    )
    return { algorithm: -257, jwk }
  }

  return null
}

async function verifyCoseSignature(
  algorithm: PasskeyAlgorithm,
  jwk: JsonWebKey,
  signatureBytes: Uint8Array,
  signedData: Uint8Array,
): Promise<boolean> {
  if (algorithm === -7) {
    const p1363Signature = derEcdsaToP1363(signatureBytes, 32)
    if (!p1363Signature) return false
    const key = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    )
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      p1363Signature,
      signedData,
    )
  }

  if (algorithm === -8) {
    if (signatureBytes.byteLength !== 64) return false
    const key = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'Ed25519' },
      false,
      ['verify'],
    )
    return await crypto.subtle.verify(
      { name: 'Ed25519' },
      key,
      signatureBytes,
      signedData,
    )
  }

  if (algorithm === -257) {
    const key = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    )
    return await crypto.subtle.verify(
      { name: 'RSASSA-PKCS1-v1_5' },
      key,
      signatureBytes,
      signedData,
    )
  }

  return false
}

/**
 * WebAuthn ECDSA signatures are ASN.1 DER `SEQUENCE { r INTEGER, s INTEGER }`,
 * whereas Web Crypto ECDSA expects fixed-width IEEE P1363 `r || s`.
 */
export function derEcdsaToP1363(der: Uint8Array, componentBytes = 32): Uint8Array | null {
  if (der.byteLength < 8 || der[0] !== 0x30) return null

  let offset = 1
  const seqLength = readDerLength(der, offset)
  if (!seqLength) return null
  offset = seqLength.nextOffset
  if (offset + seqLength.length !== der.byteLength) return null

  const r = readDerPositiveInteger(der, offset, componentBytes)
  if (!r) return null
  const s = readDerPositiveInteger(der, r.nextOffset, componentBytes)
  if (!s || s.nextOffset !== der.byteLength) return null

  const out = new Uint8Array(componentBytes * 2)
  out.set(r.bytes, componentBytes - r.bytes.byteLength)
  out.set(s.bytes, componentBytes * 2 - s.bytes.byteLength)
  return out
}

function readDerLength(bytes: Uint8Array, offset: number): { length: number, nextOffset: number } | null {
  if (offset >= bytes.byteLength) return null
  const first = bytes[offset]
  if ((first & 0x80) === 0) {
    return { length: first, nextOffset: offset + 1 }
  }
  const numBytes = first & 0x7f
  if (numBytes !== 1 && numBytes !== 2) return null
  if (offset + 1 + numBytes > bytes.byteLength) return null
  let length = 0
  for (let i = 0; i < numBytes; i++) {
    length = (length << 8) | bytes[offset + 1 + i]
  }
  if (length < 128) return null
  return { length, nextOffset: offset + 1 + numBytes }
}

function readDerPositiveInteger(
  bytes: Uint8Array,
  offset: number,
  maxBytes: number,
): { bytes: Uint8Array, nextOffset: number } | null {
  if (offset + 2 > bytes.byteLength || bytes[offset] !== 0x02) return null
  const lenInfo = readDerLength(bytes, offset + 1)
  if (!lenInfo || lenInfo.length < 1) return null

  const start = lenInfo.nextOffset
  const end = start + lenInfo.length
  if (end > bytes.byteLength) return null

  // Reject negative DER integers and non-minimal leading zero padding.
  if ((bytes[start] & 0x80) !== 0) return null
  if (lenInfo.length > 1 && bytes[start] === 0x00 && (bytes[start + 1] & 0x80) === 0) {
    return null
  }

  const trimmed = bytes[start] === 0x00 ? bytes.subarray(start + 1, end) : bytes.subarray(start, end)
  if (trimmed.byteLength < 1 || trimmed.byteLength > maxBytes) return null
  if (trimmed.every((b) => b === 0)) return null

  return { bytes: trimmed, nextOffset: end }
}

function trimUnsignedBigEndian(bytes: Uint8Array): Uint8Array {
  let index = 0
  while (index < bytes.byteLength - 1 && bytes[index] === 0) {
    index++
  }
  return bytes.subarray(index)
}

function formatUuid(bytes: Uint8Array): string {
  const hex = Buffer.from(bytes).toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false
  return cryptoTimingSafeEqual(a, b)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

// ---- Minimal strict RFC 8949 CBOR decoder for WebAuthn / CTAP2 ------------

interface DecodedCborItem {
  value: unknown
  nextOffset: number
}

export function decodeCbor(bytes: Uint8Array): unknown {
  const result = decodeCborItem(bytes, 0, 0)
  if (!result || result.nextOffset !== bytes.byteLength) {
    throw new Error('Invalid CBOR payload')
  }
  return result.value
}

function decodeCborItem(bytes: Uint8Array, offset: number, depth: number): DecodedCborItem | null {
  if (depth > MAX_CBOR_DEPTH || offset >= bytes.byteLength) return null

  const initial = bytes[offset]
  const major = initial >> 5
  const info = initial & 0x1f

  if (major === 7) {
    if (info === 20) return { value: false, nextOffset: offset + 1 }
    if (info === 21) return { value: true, nextOffset: offset + 1 }
    if (info === 22) return { value: null, nextOffset: offset + 1 }
    if (info === 23) return { value: undefined, nextOffset: offset + 1 }
    if (info === 25) {
      if (offset + 3 > bytes.byteLength) return null
      return { value: 0, nextOffset: offset + 3 }
    }
    if (info === 26) {
      if (offset + 5 > bytes.byteLength) return null
      const view = new DataView(bytes.buffer, bytes.byteOffset + offset + 1, 4)
      return { value: view.getFloat32(0, false), nextOffset: offset + 5 }
    }
    if (info === 27) {
      if (offset + 9 > bytes.byteLength) return null
      const view = new DataView(bytes.buffer, bytes.byteOffset + offset + 1, 8)
      return { value: view.getFloat64(0, false), nextOffset: offset + 9 }
    }
    return null
  }

  const argInfo = readCborArgument(bytes, offset + 1, info)
  if (!argInfo) return null
  const { arg, nextOffset } = argInfo

  if (major === 0) {
    return { value: arg, nextOffset }
  }

  if (major === 1) {
    if (arg >= Number.MAX_SAFE_INTEGER) return null
    return { value: -1 - arg, nextOffset }
  }

  if (major === 2) {
    const end = nextOffset + arg
    if (end > bytes.byteLength) return null
    return { value: bytes.slice(nextOffset, end), nextOffset: end }
  }

  if (major === 3) {
    const end = nextOffset + arg
    if (end > bytes.byteLength) return null
    try {
      const str = fatalUtf8Decoder.decode(bytes.subarray(nextOffset, end))
      return { value: str, nextOffset: end }
    } catch {
      return null
    }
  }

  if (major === 4) {
    if (arg > MAX_CBOR_COLLECTION_ITEMS) return null
    const items: unknown[] = []
    let cursor = nextOffset
    for (let i = 0; i < arg; i++) {
      const elem = decodeCborItem(bytes, cursor, depth + 1)
      if (!elem) return null
      items.push(elem.value)
      cursor = elem.nextOffset
    }
    return { value: items, nextOffset: cursor }
  }

  if (major === 5) {
    if (arg > MAX_CBOR_COLLECTION_ITEMS) return null
    const map = new Map<string | number, unknown>()
    let cursor = nextOffset
    for (let i = 0; i < arg; i++) {
      const keyItem = decodeCborItem(bytes, cursor, depth + 1)
      if (!keyItem) return null
      if (typeof keyItem.value !== 'string' && typeof keyItem.value !== 'number') {
        return null
      }
      if (map.has(keyItem.value)) return null
      const valItem = decodeCborItem(bytes, keyItem.nextOffset, depth + 1)
      if (!valItem) return null
      map.set(keyItem.value, valItem.value)
      cursor = valItem.nextOffset
    }
    return { value: map, nextOffset: cursor }
  }

  return null
}

function readCborArgument(
  bytes: Uint8Array,
  offset: number,
  info: number,
): { arg: number, nextOffset: number } | null {
  if (info < 24) {
    return { arg: info, nextOffset: offset }
  }
  if (info === 24) {
    if (offset + 1 > bytes.byteLength) return null
    return { arg: bytes[offset], nextOffset: offset + 1 }
  }
  if (info === 25) {
    if (offset + 2 > bytes.byteLength) return null
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 2)
    return { arg: view.getUint16(0, false), nextOffset: offset + 2 }
  }
  if (info === 26) {
    if (offset + 4 > bytes.byteLength) return null
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 4)
    return { arg: view.getUint32(0, false), nextOffset: offset + 4 }
  }
  if (info === 27) {
    if (offset + 8 > bytes.byteLength) return null
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 8)
    const big = view.getBigUint64(0, false)
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) return null
    return { arg: Number(big), nextOffset: offset + 8 }
  }
  return null
}
