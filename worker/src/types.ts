interface SecretBindings {
  REQUIRE_TURNSTILE?: string
  TURNSTILE_SITE_KEY?: string
  ADMIN_USERNAME?: string
  ADMIN_PASSWORD?: string
  ADMIN_PASSWORD_HASH?: string
  ADMIN_ALLOW_PASSWORD?: string
  CODE_HASH_PEPPER?: string
  SESSION_SECRET?: string
  TURNSTILE_SECRET_KEY?: string
}

interface DeploymentMetadataBindings {
  GIT_COMMIT_HASH?: string
}

export type Env = CloudflareBindings & SecretBindings & DeploymentMetadataBindings

export interface Share {
  id: string
  code_hash: string
  type: 'text' | 'file'
  r2_key: string
  display_name: string | null
  mime_type: string | null
  size_bytes: number
  title: string | null
  created_at: string
  expire_at: string
  deleted_at: string | null
  max_downloads: number | null
  download_count: number
  created_ip_hash: string | null
  last_access_at: string | null
  object_etag: string | null
  object_uploaded_at: string | null
  blob_id?: string | null
}

export interface UploadSession {
  id: string
  share_id: string
  upload_id: string
  code_hash: string
  r2_key: string
  display_name: string
  mime_type: string
  size_bytes: number
  title: string | null
  expire_at: string
  max_downloads: number | null
  created_ip_hash: string | null
  created_at: string
  updated_at: string
  fingerprint_algorithm?: string | null
  content_fingerprint?: string | null
}

export interface FileBlob {
  id: string
  fingerprint_algorithm: string | null
  content_fingerprint: string | null
  r2_key: string
  size_bytes: number
  object_etag: string | null
  object_uploaded_at: string | null
  status: 'pending' | 'active' | 'orphaned'
  created_at: string
  orphaned_at: string | null
}

export interface UploadCleanupJob {
  id: string
  upload_id: string
  r2_key: string
  size_bytes: number
  claimed_at: string
}

export interface Setting {
  key: string
  value: string
  updated_at: string
}

export interface AuditLog {
  id: string
  action: string
  share_id: string | null
  subject_type: string | null
  subject_name: string | null
  size_bytes: number | null
  ip_hash: string | null
  user_agent_hash: string | null
  status: string
  created_at: string
}

export interface AuditSubject {
  type: string
  name: string | null
  sizeBytes: number | null
}

export type AdminAuthMode = 'either' | 'two_factor' | 'passwordless'
export type PasskeyAlgorithm = -8 | -7 | -257
export type PasskeyDeviceType = 'singleDevice' | 'multiDevice'
export type PasskeyChallengePurpose = 'register' | 'authenticate' | 'mfa'

export interface AdminPasskey {
  id: string
  rp_id: string
  credential_id: string
  public_key: string
  algorithm: PasskeyAlgorithm
  counter: number
  transports: string | null
  device_type: PasskeyDeviceType
  backed_up: number
  aaguid: string | null
  label: string
  created_at: string
  last_used_at: string | null
}

export interface AdminPasskeyChallenge {
  id: string
  challenge: string
  purpose: PasskeyChallengePurpose
  rp_id: string
  origin: string
  created_at: string
  expire_at: string
}
