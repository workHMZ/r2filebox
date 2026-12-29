export interface PasskeyDescriptorJSON {
  id: string
  type: 'public-key'
  transports?: string[]
}

export interface PasskeyCreationOptionsJSON {
  rp: {
    name: string
    id: string
  }
  user: {
    id: string
    name: string
    displayName: string
  }
  challenge: string
  pubKeyCredParams: Array<{
    type: 'public-key'
    alg: number
  }>
  timeout?: number
  attestation?: AttestationConveyancePreference
  authenticatorSelection?: AuthenticatorSelectionCriteria
  excludeCredentials?: PasskeyDescriptorJSON[]
}

export interface PasskeyRequestOptionsJSON {
  challenge: string
  rpId?: string
  timeout?: number
  userVerification?: UserVerificationRequirement
  allowCredentials?: PasskeyDescriptorJSON[]
}

export interface PasskeyRegistrationResponseJSON {
  id: string
  rawId: string
  type: 'public-key'
  response: {
    clientDataJSON: string
    attestationObject: string
    transports: string[]
  }
}

export interface PasskeyAuthenticationResponseJSON {
  id: string
  rawId: string
  type: 'public-key'
  response: {
    clientDataJSON: string
    authenticatorData: string
    signature: string
    userHandle: string | null
  }
}

export function isInvalidPasskeyDomain(): boolean {
  if (typeof window === 'undefined') return false
  if (!window.isSecureContext) return true
  const hostname = window.location.hostname.toLowerCase()
  if (!hostname || hostname.startsWith('[') || hostname.includes(':')) return true
  const labels = hostname.split('.')
  const lastLabel = labels[labels.length - 1] || ''
  return /^\d+$/.test(lastLabel)
}

export function isPasskeySupported(): boolean {
  if (typeof window === 'undefined' || !window.isSecureContext) return false
  if (isInvalidPasskeyDomain()) return false
  return (
    typeof window.PublicKeyCredential !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.credentials?.create === 'function' &&
    typeof navigator.credentials?.get === 'function'
  )
}

export function isPasskeyUserCancelled(error: unknown): boolean {
  return (
    error instanceof DOMException &&
    (error.name === 'NotAllowedError' || error.name === 'AbortError')
  )
}

export function isPasskeyAlreadyRegisteredError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'InvalidStateError'
}

export function resolvePasskeyBrowserErrorKey(error: unknown): string | null {
  if (!(error instanceof DOMException)) return null
  if (error.name === 'SecurityError') return 'passkey.domainHint'
  if (error.name === 'ConstraintError' || error.name === 'NotSupportedError') {
    return 'passkey.authenticatorUnsupported'
  }
  return 'passkey.ceremonyFailed'
}

export function suggestDefaultPasskeyLabel(): string {
  if (typeof navigator === 'undefined') return 'Passkey'
  const ua = navigator.userAgent || ''
  if (/iPhone/i.test(ua)) return 'iPhone'
  if (/iPad/i.test(ua)) return 'iPad'
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac'
  if (/Android/i.test(ua)) return 'Android'
  if (/Windows/i.test(ua)) return 'Windows'
  if (/Linux/i.test(ua)) return 'Linux'
  return 'Passkey'
}

export function formatPasskeyAlgorithm(alg: number): string {
  if (alg === -8) return 'EdDSA'
  if (alg === -7) return 'ES256'
  if (alg === -257) return 'RS256'
  return `COSE (${alg})`
}

export async function createPasskeyCredential(
  options: PasskeyCreationOptionsJSON,
): Promise<PasskeyRegistrationResponseJSON> {
  const publicKey: PublicKeyCredentialCreationOptions = {
    rp: options.rp,
    user: {
      id: base64UrlToBuffer(options.user.id),
      name: options.user.name,
      displayName: options.user.displayName,
    },
    challenge: base64UrlToBuffer(options.challenge),
    pubKeyCredParams: options.pubKeyCredParams,
    timeout: options.timeout,
    attestation: options.attestation,
    authenticatorSelection: options.authenticatorSelection,
    excludeCredentials: (options.excludeCredentials || []).map(toCredentialDescriptor),
  }

  const created = await navigator.credentials.create({ publicKey })
  if (!created || !(created instanceof PublicKeyCredential)) {
    throw new Error('Passkey creation did not return a public-key credential')
  }
  const response = created.response as AuthenticatorAttestationResponse
  const transports = typeof response.getTransports === 'function'
    ? response.getTransports()
    : []

  const rawId = bufferToBase64Url(created.rawId)
  return {
    id: rawId,
    rawId,
    type: 'public-key',
    response: {
      clientDataJSON: bufferToBase64Url(response.clientDataJSON),
      attestationObject: bufferToBase64Url(response.attestationObject),
      transports,
    },
  }
}

export async function getPasskeyAssertion(
  options: PasskeyRequestOptionsJSON,
): Promise<PasskeyAuthenticationResponseJSON> {
  const publicKey: PublicKeyCredentialRequestOptions = {
    challenge: base64UrlToBuffer(options.challenge),
    rpId: options.rpId,
    timeout: options.timeout,
    userVerification: options.userVerification,
    allowCredentials: (options.allowCredentials || []).map(toCredentialDescriptor),
  }

  const asserted = await navigator.credentials.get({ publicKey })
  if (!asserted || !(asserted instanceof PublicKeyCredential)) {
    throw new Error('Passkey authentication did not return a public-key credential')
  }
  const response = asserted.response as AuthenticatorAssertionResponse
  const rawId = bufferToBase64Url(asserted.rawId)

  return {
    id: rawId,
    rawId,
    type: 'public-key',
    response: {
      clientDataJSON: bufferToBase64Url(response.clientDataJSON),
      authenticatorData: bufferToBase64Url(response.authenticatorData),
      signature: bufferToBase64Url(response.signature),
      userHandle: response.userHandle ? bufferToBase64Url(response.userHandle) : null,
    },
  }
}

function toCredentialDescriptor(item: PasskeyDescriptorJSON): PublicKeyCredentialDescriptor {
  return {
    id: base64UrlToBuffer(item.id),
    type: 'public-key',
    ...(item.transports?.length
      ? { transports: item.transports as AuthenticatorTransport[] }
      : {}),
  }
}

export function base64UrlToBuffer(value: string): ArrayBuffer {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
  const padLength = (4 - (normalized.length % 4)) % 4
  const padded = normalized + '='.repeat(padLength)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes.buffer
}

export function bufferToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}
