import { request } from '@/utils/request'
import type { ApiResponse } from '@/types/common'

// Day-based figures ("today", the daily trend) follow the administrator's
// calendar, which the Worker cannot know. getTimezoneOffset is inverted.
const localUtcOffsetMinutes = () => -new Date().getTimezoneOffset()

interface AdminStats {
  total_files: number
  text_shares: number
  total_shares: number
  active_shares: number
  expired_shares: number
  total_size: number
  today_uploads: number
  total_downloads: number
}

export interface AdminUser {
  id: string
  username: string
  nickname: string
  role: 'admin'
}

export type AdminAuthMode = 'either' | 'two_factor' | 'passwordless'

interface AdminSessionData {
  user: AdminUser
}

export type AdminLoginResponseData =
  | {
      mfa_required?: false
      user: AdminUser
    }
  | {
      mfa_required: true
      challenge_id: string
      public_key: import('@/utils/passkey').PasskeyRequestOptionsJSON
    }

export interface AdminShare {
  id: string
  type: 'text' | 'file'
  display_name: string | null
  mime_type: string | null
  size_bytes: number
  download_count: number
  max_downloads: number | null
  created_at: string
  expire_at: string
}

export interface AdminConfig {
  base: {
    name: string
    description: string
  }
  storage: {
    type: string
    max_size: number
    max_total_storage_bytes: number
  }
  transfer: {
    max_count: number
    expire_default: number
    max_expire_hours: number
    enable_text_share: number
    enable_file_share: number
    upload: {
      openupload: number
      uploadsize: number
    }
    rate_limit: {
      enabled: number
      upload_per_minute: number
      upload_part_per_minute: number
      resolve_per_minute: number
      download_per_minute: number
      auth_per_15_min: number
    }
  }
  security: {
    enable_audit_log: number
    enable_access_log: number
    auth_mode?: AdminAuthMode
    passkey_only?: number
    require_turnstile: number
    turnstile_site_key: string
  }
}

export interface AdminAuthMethods {
  auth_mode: AdminAuthMode
  password_enabled: boolean
  passkey_enabled: boolean
  mfa_required: boolean
}

export interface AdminPasskeyItem {
  id: string
  rp_id: string
  current_rp: boolean
  label: string
  algorithm: number
  transports: string[]
  device_type: 'singleDevice' | 'multiDevice'
  backed_up: boolean
  created_at: string
  last_used_at: string | null
}

export interface AdminPasskeysData {
  items: AdminPasskeyItem[]
  current_rp_id: string | null
  current_rp_count: number
  auth_mode: AdminAuthMode
  effective_auth_mode: AdminAuthMode
  passkey_only: boolean
  max_passkeys: number
}

interface AdminSystemInfo {
  runtime: string
  platform: string
  storage: string
  version: string
  r2_bucket_name: string | null
  d1_database_name: string | null
}

export interface AuditLog {
  id: string
  action: string
  share_id: string | null
  subject_type: string | null
  subject_name: string | null
  size_bytes: number | null
  ip_hash_prefix: string | null
  status: string
  created_at: string
}

interface AdminFilesData {
  items: AdminShare[]
  total: number
  page: number
  page_size: number
}

interface AuditLogsData {
  items: AuditLog[]
  pagination: { page: number; page_size: number; total: number }
  stats?: {
    total: number
    completedShares: number
    completedRetrievals: number
    activeSources: number
  }
}

export const adminApi = {
  getAuthMethods: () => request<ApiResponse<AdminAuthMethods>>({
    url: '/admin/auth-methods',
    method: 'GET',
    suppressErrorMessage: true,
    suppressAuthRedirect: true,
  }),

  login: (data: { username: string; password: string }) => request<ApiResponse<AdminLoginResponseData>>({
    url: '/admin/login',
    method: 'POST',
    data,
    suppressErrorMessage: true,
    suppressAuthRedirect: true,
  }),

  getPasskeyLoginOptions: () => request<ApiResponse<{
    challenge_id: string
    public_key: import('@/utils/passkey').PasskeyRequestOptionsJSON
  }>>({
    url: '/admin/passkey/login/options',
    method: 'POST',
    suppressErrorMessage: true,
    suppressAuthRedirect: true,
  }),

  verifyPasskeyLogin: (data: {
    challenge_id: string
    credential: import('@/utils/passkey').PasskeyAuthenticationResponseJSON
  }) => request<ApiResponse<AdminSessionData>>({
    url: '/admin/passkey/login/verify',
    method: 'POST',
    data,
    suppressErrorMessage: true,
    suppressAuthRedirect: true,
  }),

  verifyPasskeyMfa: (data: {
    challenge_id: string
    credential: import('@/utils/passkey').PasskeyAuthenticationResponseJSON
  }) => request<ApiResponse<AdminSessionData>>({
    url: '/admin/passkey/mfa/verify',
    method: 'POST',
    data,
    suppressErrorMessage: true,
    suppressAuthRedirect: true,
  }),

  getPasskeys: () => request<ApiResponse<AdminPasskeysData>>({
    url: '/admin/passkeys',
    method: 'GET',
  }),

  getPasskeyRegisterOptions: () => request<ApiResponse<{
    challenge_id: string
    public_key: import('@/utils/passkey').PasskeyCreationOptionsJSON
  }>>({
    url: '/admin/passkeys/register/options',
    method: 'POST',
  }),

  verifyPasskeyRegister: (data: {
    challenge_id: string
    label: string
    credential: import('@/utils/passkey').PasskeyRegistrationResponseJSON
  }) => request<ApiResponse<{ passkey: AdminPasskeyItem }>>({
    url: '/admin/passkeys/register/verify',
    method: 'POST',
    data,
  }),

  renamePasskey: (id: string, label: string) => request<ApiResponse<{ passkey: AdminPasskeyItem }>>({
    url: `/admin/passkeys/${encodeURIComponent(id)}`,
    method: 'PATCH',
    data: { label },
  }),

  deletePasskey: (id: string) => request<ApiResponse<void>>({
    url: `/admin/passkeys/${encodeURIComponent(id)}`,
    method: 'DELETE',
  }),

  getSession: () => request<ApiResponse<AdminSessionData>>({
    url: '/admin/session',
    method: 'GET',
    suppressErrorMessage: true,
    suppressAuthRedirect: true,
  }),

  logout: () => request<ApiResponse<void>>({
    url: '/admin/logout',
    method: 'POST',
    suppressErrorMessage: true,
  }),

  getStats: () => request<ApiResponse<AdminStats>>({
    url: '/admin/stats',
    method: 'GET',
    params: { utc_offset_minutes: localUtcOffsetMinutes() },
  }),

  getFiles: (params: { page?: number; page_size?: number }) => request<ApiResponse<AdminFilesData>>({
    url: '/admin/files',
    method: 'GET',
    params,
  }),

  deleteFile: (id: string) => request<ApiResponse<void>>({
    url: `/admin/files/${encodeURIComponent(id)}`,
    method: 'DELETE',
  }),

  getRecentFiles: () => request<ApiResponse<AdminFilesData>>({
    url: '/admin/files',
    method: 'GET',
    params: { page: 1, page_size: 5 },
  }),

  getUploadTrend: (days = 7) => request<ApiResponse<Array<{ date: string; uploads: number }>>>({
    url: '/admin/stats/trend',
    method: 'GET',
    params: { days, utc_offset_minutes: localUtcOffsetMinutes() },
  }),

  getFileTypeDistribution: () => request<ApiResponse<Array<{ mime_type: string; count: number }>>>({
    url: '/admin/stats/file-types',
    method: 'GET',
  }),

  getConfig: () => request<ApiResponse<AdminConfig>>({
    url: '/admin/config',
    method: 'GET',
  }),

  updateConfig: (config: unknown) => request<ApiResponse<AdminConfig>>({
    url: '/admin/config',
    method: 'PUT',
    data: { config },
  }),

  getAuditLogs: (params: { page?: number; page_size?: number; include_stats?: boolean }) => request<ApiResponse<AuditLogsData>>({
    url: '/admin/logs/audit',
    method: 'GET',
    params,
  }),

  getSystemInfo: () => request<ApiResponse<AdminSystemInfo>>({
    url: '/admin/maintenance/system-info',
    method: 'GET',
  }),

  cleanExpiredFiles: () => request<ApiResponse<{
    deleted_count: number
    deleted_r2_objects: number
    aborted_uploads: number
    purged_counters: number
    purged_audit_logs: number
    purged_shares: number
    failures: number
  }>>({
    url: '/admin/maintenance/clean-expired',
    method: 'POST',
  }),
}
