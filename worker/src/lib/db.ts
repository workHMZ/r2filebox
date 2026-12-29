import type {
  AdminPasskey,
  AdminPasskeyChallenge,
  PasskeyChallengePurpose,
  Share,
  AuditLog,
  FileBlob,
  UploadCleanupJob,
  UploadSession,
  Setting,
} from '../types'

export interface SystemStats {
  total_files: number
  text_shares: number
  total_shares: number
  active_shares: number
  expired_shares: number
  total_size: number
  today_uploads: number
  total_downloads: number
}

export interface UploadTrendPoint {
  date: string
  uploads: number
}

export interface FileTypeCount {
  mime_type: string
  count: number
}

export interface AuditLogDetails {
  id: string
  action: string
  share_id: string | null
  subject_type: string | null
  ip_hash: string | null
  status: string
  created_at: string
  subject_name: string | null
  size_bytes: number | null
}

export interface AuditStats {
  total: number
  completedShares: number
  completedRetrievals: number
  activeSources: number
}

export interface VerifiedUploadCompletion {
  share: Share
  blob: FileBlob
  candidateOrphaned: boolean
}

export class DB {
  /**
   * Settings are read on nearly every route, and several routes read them more
   * than once (a handler plus its audit call). One DB instance lives for exactly
   * one request, so memoising here removes those duplicate reads without ever
   * serving a value from a previous request. upsertSettings clears it so a
   * writer still observes its own write.
   */
  private readonly db: D1Database
  private settingsRead: Promise<Record<string, string>> | null = null

  constructor(db: D1Database) {
    this.db = db
  }

  async createShare(share: Share, maxStorageBytes: number): Promise<boolean> {
    const created = await this.prepareCreateShare(share, maxStorageBytes).first<{ id: string }>()
    return created?.id === share.id
  }

  async completeUploadSession(share: Share, session: UploadSession): Promise<void> {
    const insertShare = this.db.prepare(`
      INSERT INTO shares (
        id, code_hash, type, r2_key, display_name, mime_type, size_bytes, title,
        created_at, expire_at, deleted_at, max_downloads, download_count,
        created_ip_hash, last_access_at, object_etag, object_uploaded_at, blob_id
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE EXISTS (
        SELECT 1
        FROM upload_sessions
        WHERE id = ? AND share_id = ? AND upload_id = ? AND r2_key = ?
      )
      RETURNING id
    `).bind(
      share.id,
      share.code_hash,
      share.type,
      share.r2_key,
      share.display_name,
      share.mime_type,
      share.size_bytes,
      share.title,
      share.created_at,
      share.expire_at,
      share.deleted_at,
      share.max_downloads,
      share.download_count,
      share.created_ip_hash,
      share.last_access_at,
      share.object_etag,
      share.object_uploaded_at,
      share.blob_id ?? null,
      session.id,
      session.share_id,
      session.upload_id,
      session.r2_key,
    )
    const deleteSession = this.db.prepare(`
      DELETE FROM upload_sessions
      WHERE id = ? AND share_id = ? AND upload_id = ? AND r2_key = ?
        AND EXISTS (
          SELECT 1 FROM shares
          WHERE shares.id = ?
            AND shares.code_hash = ?
            AND shares.r2_key = ?
        )
      RETURNING id
    `).bind(
      session.id,
      session.share_id,
      session.upload_id,
      session.r2_key,
      share.id,
      share.code_hash,
      share.r2_key,
    )
    const [created, removed] = await this.db.batch([insertShare, deleteSession])
    const createdIds = created.results as Array<{ id?: string }>
    const removedIds = removed.results as Array<{ id?: string }>
    if (createdIds[0]?.id !== share.id || removedIds[0]?.id !== session.id) {
      throw new Error('Upload session changed before completion')
    }
  }

  async completeVerifiedUploadSession(
    share: Share,
    session: UploadSession,
    candidate: FileBlob,
  ): Promise<VerifiedUploadCompletion> {
    const fingerprintAlgorithm = session.fingerprint_algorithm || ''
    const contentFingerprint = session.content_fingerprint || ''
    if (!fingerprintAlgorithm || !contentFingerprint) {
      throw new Error('Verified upload session is missing its content fingerprint')
    }

    const insertCandidate = this.db.prepare(`
      INSERT INTO file_blobs (
        id, fingerprint_algorithm, content_fingerprint, r2_key, size_bytes,
        object_etag, object_uploaded_at, status, created_at, orphaned_at
      )
      SELECT ?, NULL, NULL, ?, ?, ?, ?, 'pending', ?, NULL
      WHERE EXISTS (
        SELECT 1 FROM upload_sessions
        WHERE id = ? AND share_id = ? AND upload_id = ? AND r2_key = ?
      )
      ON CONFLICT(r2_key) DO NOTHING
      RETURNING id
    `).bind(
      candidate.id,
      candidate.r2_key,
      candidate.size_bytes,
      candidate.object_etag,
      candidate.object_uploaded_at,
      candidate.created_at,
      session.id,
      session.share_id,
      session.upload_id,
      session.r2_key,
    )
    const promoteCandidate = this.db.prepare(`
      UPDATE file_blobs
      SET fingerprint_algorithm = ?, content_fingerprint = ?, status = 'active', orphaned_at = NULL
      WHERE id = ? AND r2_key = ? AND status = 'pending'
        AND NOT EXISTS (
          SELECT 1 FROM file_blobs
          WHERE status = 'active'
            AND fingerprint_algorithm = ?
            AND content_fingerprint = ?
            AND size_bytes = ?
            AND id <> ?
        )
      RETURNING id
    `).bind(
      fingerprintAlgorithm,
      contentFingerprint,
      candidate.id,
      candidate.r2_key,
      fingerprintAlgorithm,
      contentFingerprint,
      session.size_bytes,
      candidate.id,
    )
    const orphanCandidate = this.db.prepare(`
      UPDATE file_blobs
      SET fingerprint_algorithm = ?, content_fingerprint = ?, status = 'orphaned', orphaned_at = ?
      WHERE id = ? AND r2_key = ? AND status = 'pending'
      RETURNING id
    `).bind(
      fingerprintAlgorithm,
      contentFingerprint,
      candidate.created_at,
      candidate.id,
      candidate.r2_key,
    )
    const insertShare = this.db.prepare(`
      INSERT INTO shares (
        id, code_hash, type, r2_key, display_name, mime_type, size_bytes, title,
        created_at, expire_at, deleted_at, max_downloads, download_count,
        created_ip_hash, last_access_at, object_etag, object_uploaded_at, blob_id
      )
      SELECT
        ?, ?, 'file', blobs.r2_key, ?, ?, ?, ?, ?, ?, NULL, ?, 0, ?, NULL,
        blobs.object_etag, blobs.object_uploaded_at, blobs.id
      FROM upload_sessions AS uploads
      JOIN file_blobs AS blobs
        ON blobs.status = 'active'
        AND blobs.fingerprint_algorithm = ?
        AND blobs.content_fingerprint = ?
        AND blobs.size_bytes = ?
      WHERE uploads.id = ?
        AND uploads.share_id = ?
        AND uploads.upload_id = ?
        AND uploads.r2_key = ?
      ORDER BY CASE WHEN blobs.id = ? THEN 0 ELSE 1 END
      LIMIT 1
      RETURNING *
    `).bind(
      share.id,
      share.code_hash,
      share.display_name,
      share.mime_type,
      share.size_bytes,
      share.title,
      share.created_at,
      share.expire_at,
      share.max_downloads,
      share.created_ip_hash,
      fingerprintAlgorithm,
      contentFingerprint,
      session.size_bytes,
      session.id,
      session.share_id,
      session.upload_id,
      session.r2_key,
      candidate.id,
    )
    const deleteSession = this.db.prepare(`
      DELETE FROM upload_sessions
      WHERE id = ? AND share_id = ? AND upload_id = ? AND r2_key = ?
        AND EXISTS (
          SELECT 1 FROM shares
          WHERE shares.id = ?
            AND shares.code_hash = ?
            AND shares.blob_id IS NOT NULL
        )
      RETURNING id
    `).bind(
      session.id,
      session.share_id,
      session.upload_id,
      session.r2_key,
      share.id,
      share.code_hash,
    )
    const selectBlob = this.db.prepare(`
      SELECT blobs.*
      FROM file_blobs AS blobs
      JOIN shares ON shares.blob_id = blobs.id
      WHERE shares.id = ?
    `).bind(share.id)

    const [, promoted, orphaned, created, removed, selectedBlob] = await this.db.batch([
      insertCandidate,
      promoteCandidate,
      orphanCandidate,
      insertShare,
      deleteSession,
      selectBlob,
    ])
    const createdShare = (created.results as Share[])[0]
    const blob = (selectedBlob.results as FileBlob[])[0]
    const removedId = (removed.results as Array<{ id?: string }>)[0]?.id
    if (!createdShare || !blob || removedId !== session.id) {
      throw new Error('Verified upload session changed before completion')
    }

    return {
      share: createdShare,
      blob,
      candidateOrphaned: (orphaned.results as Array<{ id?: string }>)[0]?.id === candidate.id &&
        (promoted.results as Array<{ id?: string }>)[0]?.id !== candidate.id,
    }
  }

  async createInstantFileShare(
    share: Share,
    blobId: string,
    fingerprintAlgorithm: string,
    contentFingerprint: string,
  ): Promise<Share | null> {
    return await this.db.prepare(`
      INSERT INTO shares (
        id, code_hash, type, r2_key, display_name, mime_type, size_bytes, title,
        created_at, expire_at, deleted_at, max_downloads, download_count,
        created_ip_hash, last_access_at, object_etag, object_uploaded_at, blob_id
      )
      SELECT
        ?, ?, 'file', blobs.r2_key, ?, ?, ?, ?, ?, ?, NULL, ?, 0, ?, NULL,
        blobs.object_etag, blobs.object_uploaded_at, blobs.id
      FROM file_blobs AS blobs
      WHERE blobs.id = ?
        AND blobs.status = 'active'
        AND blobs.fingerprint_algorithm = ?
        AND blobs.content_fingerprint = ?
        AND blobs.size_bytes = ?
      RETURNING *
    `).bind(
      share.id,
      share.code_hash,
      share.display_name,
      share.mime_type,
      share.size_bytes,
      share.title,
      share.created_at,
      share.expire_at,
      share.max_downloads,
      share.created_ip_hash,
      blobId,
      fingerprintAlgorithm,
      contentFingerprint,
      share.size_bytes,
    ).first<Share>()
  }

  async getFileBlobById(id: string): Promise<FileBlob | null> {
    return await this.db.prepare('SELECT * FROM file_blobs WHERE id = ?').bind(id).first<FileBlob>()
  }

  async getOrphanedFileBlobs(limit: number = 100): Promise<FileBlob[]> {
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 1000)
    const { results } = await this.db.prepare(`
      SELECT * FROM file_blobs
      WHERE status = 'orphaned'
      ORDER BY orphaned_at ASC, created_at ASC
      LIMIT ?
    `).bind(safeLimit).all<FileBlob>()
    return results
  }

  async orphanUnreferencedFileBlobs(blobIds: string[], orphanedAt: string): Promise<FileBlob[]> {
    const uniqueIds = [...new Set(blobIds.filter(Boolean))]
    if (!uniqueIds.length) return []
    const { results } = await this.db.prepare(`
      UPDATE file_blobs
      SET status = 'orphaned', orphaned_at = ?
      WHERE status = 'active'
        AND id IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (
          SELECT 1 FROM shares
          WHERE shares.blob_id = file_blobs.id
            AND shares.deleted_at IS NULL
        )
      RETURNING *
    `).bind(orphanedAt, JSON.stringify(uniqueIds)).all<FileBlob>()
    return results
  }

  async deleteOrphanedFileBlob(id: string): Promise<boolean> {
    const deleted = await this.db.prepare(`
      DELETE FROM file_blobs
      WHERE id = ? AND status = 'orphaned'
        AND NOT EXISTS (
          SELECT 1 FROM shares
          WHERE shares.blob_id = file_blobs.id
            AND shares.deleted_at IS NULL
        )
      RETURNING id
    `).bind(id).first<{ id: string }>()
    return deleted?.id === id
  }

  async deleteOrphanedFileBlobs(ids: string[]): Promise<{ deleted: number; retained: number }> {
    const uniqueIds = [...new Set(ids.filter(Boolean))]
    if (!uniqueIds.length) return { deleted: 0, retained: 0 }
    const idsJson = JSON.stringify(uniqueIds)
    // Verify in the same transaction. A concurrent cleanup may already have
    // removed some rows; absence is success, while a retained row needs retry.
    const [deleted, remaining] = await this.db.batch([
      this.db.prepare(`
        DELETE FROM file_blobs
        WHERE id IN (SELECT value FROM json_each(?)) AND status = 'orphaned'
          AND NOT EXISTS (
            SELECT 1 FROM shares WHERE shares.blob_id = file_blobs.id
              AND shares.deleted_at IS NULL
          )
        RETURNING id
      `).bind(idsJson),
      this.db.prepare(`
        SELECT COUNT(*) AS count FROM file_blobs
        WHERE id IN (SELECT value FROM json_each(?))
      `).bind(idsJson),
    ])
    return {
      deleted: deleted.results.length,
      retained: Number((remaining.results as Array<{ count: number }>)[0].count),
    }
  }

  private prepareCreateShare(share: Share, maxStorageBytes: number): D1PreparedStatement {
    return this.db.prepare(`
      INSERT INTO shares (
        id, code_hash, type, r2_key, display_name, mime_type, size_bytes, title,
        created_at, expire_at, deleted_at, max_downloads, download_count,
        created_ip_hash, last_access_at, object_etag, object_uploaded_at, blob_id
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE COALESCE((SELECT active_bytes FROM storage_usage WHERE id = 1), 0) + ? <= ?
      RETURNING id
    `).bind(
      share.id,
      share.code_hash,
      share.type,
      share.r2_key,
      share.display_name,
      share.mime_type,
      share.size_bytes,
      share.title,
      share.created_at,
      share.expire_at,
      share.deleted_at,
      share.max_downloads,
      share.download_count,
      share.created_ip_hash,
      share.last_access_at,
      share.object_etag,
      share.object_uploaded_at,
      share.blob_id ?? null,
      share.size_bytes,
      maxStorageBytes,
    )
  }

  async getShareByCodeHash(codeHash: string): Promise<Share | null> {
    const stmt = this.db.prepare('SELECT * FROM shares WHERE code_hash = ? AND deleted_at IS NULL').bind(codeHash)
    return await stmt.first<Share>()
  }

  /**
   * shares.code_hash and upload_sessions.code_hash are both UNIQUE, and a share
   * keeps its row until the deleted-share purge runs, so a reusable code must be
   * absent from both tables.
   */
  async isCodeHashAvailable(codeHash: string): Promise<boolean> {
    const taken = await this.db.prepare(`
      SELECT 1 AS taken FROM shares WHERE code_hash = ?
      UNION ALL
      SELECT 1 AS taken FROM upload_sessions WHERE code_hash = ?
      LIMIT 1
    `).bind(codeHash, codeHash).first<{ taken: number }>()
    return taken === null
  }

  async getShareById(id: string): Promise<Share | null> {
    const stmt = this.db.prepare('SELECT * FROM shares WHERE id = ? AND deleted_at IS NULL').bind(id)
    return await stmt.first<Share>()
  }

  async consumeShareDownload(id: string): Promise<boolean> {
    const now = new Date().toISOString()
    const result = await this.db.prepare(`
      UPDATE shares
      SET download_count = download_count + 1, last_access_at = ?
      WHERE id = ?
        AND deleted_at IS NULL
        AND expire_at > ?
        AND (max_downloads IS NULL OR download_count < max_downloads)
    `).bind(now, id, now).run()
    return (result.meta.changes || 0) === 1
  }

  async deleteShareById(id: string): Promise<Share | null> {
    const now = new Date().toISOString()
    return await this.db.prepare(`
      UPDATE shares
      SET deleted_at = ?
      WHERE id = ? AND deleted_at IS NULL
      RETURNING *
    `).bind(now, id).first<Share>()
  }

  async getSharesList(limit: number, offset: number): Promise<{items: Share[], total: number}> {
    const safeLimit = Math.min(Math.max(limit, 1), 100)
    const safeOffset = Math.max(offset, 0)

    const countStmt = this.db.prepare('SELECT count(*) as count FROM shares WHERE deleted_at IS NULL')
    const itemsStmt = this.db.prepare('SELECT * FROM shares WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT ? OFFSET ?')
      .bind(safeLimit, safeOffset)
    const [countRes, itemsRes] = await this.db.batch([countStmt, itemsStmt])
    
    return {
      items: (itemsRes.results || []) as Share[],
      total: (countRes.results as Array<{ count: number }>)?.[0]?.count || 0,
    }
  }


  /**
   * @param utcOffsetMinutes the viewer's offset from UTC, so "today" is the
   * administrator's calendar day rather than the UTC one.
   */
  async getSystemStats(utcOffsetMinutes = 0): Promise<SystemStats> {
    const now = new Date().toISOString()
    const todayStartMs = localDayStartUtcMs(Date.now(), utcOffsetMinutes)
    const todayStart = new Date(todayStartMs).toISOString()
    const tomorrowStart = new Date(todayStartMs + DAY_MS).toISOString()
    // Uploads are counted whether or not the share has since expired and been
    // cleaned up; the other figures describe what is still live.
    const stats = await this.db.prepare(`
      SELECT
        SUM(CASE WHEN type = 'file' THEN 1 ELSE 0 END) AS total_files,
        SUM(CASE WHEN type = 'text' THEN 1 ELSE 0 END) AS text_shares,
        COUNT(*) AS total_shares,
        SUM(CASE WHEN expire_at > ?
          AND (max_downloads IS NULL OR download_count < max_downloads)
          THEN 1 ELSE 0 END) AS active_shares,
        SUM(CASE WHEN expire_at <= ? THEN 1 ELSE 0 END) AS expired_shares,
        COALESCE((SELECT active_bytes FROM storage_usage WHERE id = 1), 0) AS total_size,
        (
          SELECT count(*) FROM shares AS uploads
          WHERE uploads.created_at >= ? AND uploads.created_at < ?
        ) AS today_uploads,
        COALESCE(SUM(download_count), 0) AS total_downloads
      FROM shares
      WHERE deleted_at IS NULL
    `).bind(now, now, todayStart, tomorrowStart).first<{
      total_files: number | null
      text_shares: number | null
      total_shares: number | null
      active_shares: number | null
      expired_shares: number | null
      total_size: number | null
      today_uploads: number | null
      total_downloads: number | null
    }>()

    return {
      total_files: Number(stats?.total_files || 0),
      text_shares: Number(stats?.text_shares || 0),
      total_shares: Number(stats?.total_shares || 0),
      active_shares: Number(stats?.active_shares || 0),
      expired_shares: Number(stats?.expired_shares || 0),
      total_size: Number(stats?.total_size || 0),
      today_uploads: Number(stats?.today_uploads || 0),
      total_downloads: Number(stats?.total_downloads || 0),
    }
  }

  /**
   * One point per calendar day in the viewer's time zone, oldest first, with
   * quiet days reported as zero so the chart's spacing matches the calendar.
   * Soft-deleted rows still count: a share that expired and was cleaned up was
   * still uploaded that day, and the purge keeps them for seven days.
   */
  async getUploadTrend(days: number, utcOffsetMinutes = 0): Promise<UploadTrendPoint[]> {
    const limit = Math.min(Math.max(days, 1), 30)
    const offsetMs = utcOffsetMinutes * 60 * 1000
    const startMs = localDayStartUtcMs(Date.now(), utcOffsetMinutes) - ((limit - 1) * DAY_MS)
    const result = await this.db.prepare(`
      SELECT
        date(created_at, ?) AS date,
        count(*) AS uploads
      FROM shares
      WHERE created_at >= ?
      GROUP BY 1
    `).bind(`${utcOffsetMinutes >= 0 ? '+' : ''}${utcOffsetMinutes} minutes`, new Date(startMs).toISOString())
      .all<UploadTrendPoint>()
    const uploadsByDate = new Map((result.results || []).map((row) => [row.date, Number(row.uploads) || 0]))
    return Array.from({ length: limit }, (_, index) => {
      // Shift into the viewer's zone so the UTC calendar fields read as local.
      const date = new Date(startMs + (index * DAY_MS) + offsetMs).toISOString().slice(0, 10)
      return { date, uploads: uploadsByDate.get(date) ?? 0 }
    })
  }

  async getFileTypeDistribution(): Promise<FileTypeCount[]> {
    const result = await this.db.prepare(`
      SELECT 
        CASE 
          WHEN type = 'text' THEN 'text/plain'
          ELSE COALESCE(mime_type, 'application/octet-stream')
        END as mime_type,
        count(*) as count
      FROM shares
      WHERE deleted_at IS NULL
      GROUP BY 1
      ORDER BY count DESC
      LIMIT 10
    `).all<FileTypeCount>()
    return result.results || []
  }

  async createUploadSession(session: UploadSession, maxStorageBytes: number): Promise<boolean> {
    const created = await this.db.prepare(`
      INSERT INTO upload_sessions (
        id, share_id, upload_id, code_hash, r2_key, display_name, mime_type,
        size_bytes, title, expire_at, max_downloads, created_ip_hash, created_at, updated_at,
        fingerprint_algorithm, content_fingerprint
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE (
        COALESCE((SELECT active_bytes FROM storage_usage WHERE id = 1), 0) + ? <= ?
      )
      RETURNING id
    `).bind(
      session.id,
      session.share_id,
      session.upload_id,
      session.code_hash,
      session.r2_key,
      session.display_name,
      session.mime_type,
      session.size_bytes,
      session.title,
      session.expire_at,
      session.max_downloads,
      session.created_ip_hash,
      session.created_at,
      session.updated_at,
      session.fingerprint_algorithm ?? null,
      session.content_fingerprint ?? null,
      session.size_bytes,
      maxStorageBytes,
    ).first<{ id: string }>()
    return created?.id === session.id
  }

  async getUploadSession(id: string): Promise<UploadSession | null> {
    return await this.db.prepare('SELECT * FROM upload_sessions WHERE id = ?').bind(id).first<UploadSession>()
  }

  async deleteUploadSession(id: string): Promise<void> {
    await this.db.prepare('DELETE FROM upload_sessions WHERE id = ?').bind(id).run()
  }

  async claimUploadSessionsForCleanup(
    sessions: UploadSession[],
    claimedAt: string,
  ): Promise<{ jobs: UploadCleanupJob[], removedSessionIds: string[] }> {
    const ids = [...new Set(sessions.map((session) => session.id).filter(Boolean))]
    if (!ids.length) return { jobs: [], removedSessionIds: [] }
    const idsJson = JSON.stringify(ids)
    const insertJobs = this.db.prepare(`
      INSERT INTO upload_cleanup_jobs (
        id, upload_id, r2_key, size_bytes, claimed_at
      )
      SELECT
        uploads.id,
        uploads.upload_id,
        uploads.r2_key,
        uploads.size_bytes,
        ?
      FROM upload_sessions AS uploads
      WHERE uploads.id IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (
          SELECT 1 FROM shares
          WHERE shares.r2_key = uploads.r2_key
            AND shares.deleted_at IS NULL
        )
      ON CONFLICT(id) DO NOTHING
      RETURNING *
    `).bind(claimedAt, idsJson)
    const deleteSessions = this.db.prepare(`
      DELETE FROM upload_sessions
      WHERE id IN (SELECT value FROM json_each(?))
        AND (
          EXISTS (
            SELECT 1 FROM shares
            WHERE shares.r2_key = upload_sessions.r2_key
              AND shares.deleted_at IS NULL
          )
          OR EXISTS (
            SELECT 1 FROM upload_cleanup_jobs AS jobs
            WHERE jobs.id = upload_sessions.id
              AND jobs.upload_id = upload_sessions.upload_id
              AND jobs.r2_key = upload_sessions.r2_key
          )
        )
      RETURNING id
    `).bind(idsJson)
    const [createdJobs, removedSessions] = await this.db.batch([insertJobs, deleteSessions])
    const jobs = (createdJobs.results || []) as UploadCleanupJob[]
    const removedSessionIds = (removedSessions.results || [])
      .map((row) => String((row as { id: unknown }).id))
    const removedSessionIdSet = new Set(removedSessionIds)
    if (jobs.some((job) => !removedSessionIdSet.has(job.id))) {
      throw new Error('Upload cleanup claim did not remove its matching session')
    }
    return {
      jobs,
      removedSessionIds,
    }
  }

  async getUploadCleanupJob(id: string): Promise<UploadCleanupJob | null> {
    return await this.db.prepare('SELECT * FROM upload_cleanup_jobs WHERE id = ?')
      .bind(id)
      .first<UploadCleanupJob>()
  }

  async getUploadCleanupJobs(limit: number = 100): Promise<UploadCleanupJob[]> {
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 1000)
    const { results } = await this.db.prepare(`
      SELECT * FROM upload_cleanup_jobs
      ORDER BY claimed_at ASC
      LIMIT ?
    `).bind(safeLimit).all<UploadCleanupJob>()
    return results
  }

  async deleteUploadCleanupJobsByIds(ids: string[]): Promise<number> {
    const uniqueIds = [...new Set(ids.filter(Boolean))]
    if (!uniqueIds.length) return 0
    const { results } = await this.db.prepare(`
      DELETE FROM upload_cleanup_jobs
      WHERE id IN (SELECT value FROM json_each(?))
      RETURNING id
    `).bind(JSON.stringify(uniqueIds)).all<{ id: string }>()
    return results.length
  }

  async getActiveR2Keys(keys: string[]): Promise<string[]> {
    const uniqueKeys = [...new Set(keys.filter(Boolean))]
    if (!uniqueKeys.length) return []
    const { results } = await this.db.prepare(`
      SELECT DISTINCT r2_key
      FROM shares
      WHERE deleted_at IS NULL
        AND r2_key IN (SELECT value FROM json_each(?))
    `).bind(JSON.stringify(uniqueKeys)).all<{ r2_key: string }>()
    return results.map((row) => row.r2_key)
  }

  async getExpiredUploadSessions(limit: number, staleBefore: string): Promise<UploadSession[]> {
    const now = new Date().toISOString()
    const safeLimit = Math.min(Math.max(limit, 1), 100)
    const stmt = this.db.prepare(`
      SELECT * FROM upload_sessions
      WHERE expire_at < ?
        OR created_at < ?
      ORDER BY created_at ASC
      LIMIT ?
    `).bind(now, staleBefore, safeLimit)

    const { results } = await stmt.all<UploadSession>()
    return results
  }

  async getExpiredShares(limit: number): Promise<Share[]> {
    const now = new Date().toISOString()
    const safeLimit = Math.min(Math.max(limit, 1), 100)
    const stmt = this.db.prepare(`
      SELECT * FROM shares 
      WHERE deleted_at IS NULL 
        AND expire_at < ? 
      ORDER BY expire_at ASC
      LIMIT ?
    `).bind(now, safeLimit)
    
    const { results } = await stmt.all<Share>()
    return results
  }

  async markSharesDeletedByIds(ids: string[], deletedAt: string): Promise<number> {
    if (!ids.length) return 0
    const { results } = await this.db.prepare(`
      UPDATE shares
      SET deleted_at = ?
      WHERE deleted_at IS NULL
        AND id IN (SELECT value FROM json_each(?))
      RETURNING id
    `).bind(deletedAt, JSON.stringify(ids)).all<{ id: string }>()
    return results.length
  }

  async incrementAbuseCounter(
    action: string,
    ipHash: string,
    bucketStart: string,
    maxCount: number,
  ): Promise<number> {
    const key = `${action}:${ipHash}:${bucketStart}`
    const now = new Date().toISOString()
    const row = await this.db.prepare(`
      INSERT INTO abuse_counters (key, action, ip_hash, bucket_start, count, updated_at)
      VALUES (?, ?, ?, ?, 1, ?)
      ON CONFLICT(key) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at
      WHERE abuse_counters.count <= ?
      RETURNING count
    `).bind(key, action, ipHash, bucketStart, now, maxCount).first<{count: number}>()
    // Once the first blocked request raises the stored count to maxCount + 1,
    // later blocked requests skip the UPDATE and therefore stop consuming D1
    // rows-written. The effective count remains blocked for this window.
    return row?.count ?? (maxCount + 1)
  }

  async purgeAbuseCounters(before: string, limit: number = 1000): Promise<number> {
    const result = await this.db.prepare(`
      DELETE FROM abuse_counters
      WHERE rowid IN (
        SELECT rowid FROM abuse_counters
        WHERE updated_at < ?
        ORDER BY updated_at ASC
        LIMIT ?
      )
    `).bind(before, boundedPurgeLimit(limit)).run()
    return result.meta.changes || 0
  }

  async createAuditLog(log: AuditLog): Promise<void> {
    await this.db.prepare(`
      INSERT INTO audit_logs (
        id, action, share_id, subject_type, subject_name, size_bytes,
        ip_hash, user_agent_hash, status, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      log.id,
      log.action,
      log.share_id,
      log.subject_type,
      log.subject_name,
      log.size_bytes,
      log.ip_hash,
      log.user_agent_hash,
      log.status,
      log.created_at,
    ).run()
  }

  async getAuditLogs(
    limit: number,
    offset: number,
    includeStats = false,
  ): Promise<{ items: AuditLogDetails[], total: number, stats?: AuditStats }> {
    const safeLimit = Math.min(Math.max(limit, 1), 100)
    const safeOffset = Math.max(offset, 0)
    const itemsStmt = this.db.prepare(`
      SELECT
        audit.id,
        audit.action,
        audit.share_id,
        COALESCE(
          audit.subject_type,
          shares.type,
          CASE WHEN uploads.id IS NOT NULL THEN 'file' END
        ) AS subject_type,
        audit.ip_hash,
        audit.status,
        audit.created_at,
        COALESCE(audit.subject_name, shares.display_name, uploads.display_name) AS subject_name,
        COALESCE(audit.size_bytes, shares.size_bytes, uploads.size_bytes) AS size_bytes
      FROM audit_logs AS audit
      LEFT JOIN shares ON shares.id = audit.share_id
      LEFT JOIN upload_sessions AS uploads ON uploads.share_id = audit.share_id
      ORDER BY audit.created_at DESC, audit.id DESC
      LIMIT ? OFFSET ?
    `).bind(safeLimit, safeOffset)

    if (includeStats) {
      const [itemsRes, statsRes] = await this.db.batch([itemsStmt, this.prepareAuditStatsStatement()])
      const stats = normalizeAuditStats(
        (statsRes.results as Array<AuditStatsRow> | undefined)?.[0],
      )
      return {
        items: (itemsRes.results || []) as AuditLogDetails[],
        total: stats.total,
        stats,
      }
    }

    const countStmt = this.db.prepare('SELECT count(*) as c FROM audit_logs')
    const [countRes, itemsRes] = await this.db.batch([countStmt, itemsStmt])
    return {
      items: (itemsRes.results || []) as AuditLogDetails[],
      total: Number((countRes.results as Array<{ c: number }> | undefined)?.[0]?.c || 0),
    }
  }

  async getAuditStats(): Promise<AuditStats> {
    const row = await this.prepareAuditStatsStatement().first<AuditStatsRow>()
    return normalizeAuditStats(row)
  }

  private prepareAuditStatsStatement(): D1PreparedStatement {
    return this.db.prepare(`
      SELECT
        count(*) AS total,
        sum(CASE
          WHEN status = 'success'
            AND action IN ('share_text_create', 'multipart_file_complete', 'instant_file_create')
          THEN 1 ELSE 0
        END) AS completed_shares,
        -- One resolve is one counted retrieval: it consumes a download slot and
        -- issues the short-lived session that serves the bytes. 'share_download_file'
        -- is deliberately absent - it has not been written since 1.0, and 1.0 wrote
        -- it alongside 'share_resolve_file', so counting both would double-count
        -- any surviving legacy row.
        sum(CASE
          WHEN status = 'success'
            AND action IN ('share_resolve_text', 'share_resolve_file')
          THEN 1 ELSE 0
        END) AS completed_retrievals,
        count(DISTINCT CASE
          WHEN created_at >= ?
            AND ip_hash IS NOT NULL
            AND action NOT LIKE 'admin_%'
          THEN ip_hash
        END) AS active_sources
      FROM audit_logs
    `).bind(new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString())
  }

  async purgeAuditLogs(before: string, limit: number = 1000): Promise<number> {
    const result = await this.db.prepare(`
      DELETE FROM audit_logs
      WHERE rowid IN (
        SELECT rowid FROM audit_logs
        WHERE created_at < ?
        ORDER BY created_at ASC
        LIMIT ?
      )
    `).bind(before, boundedPurgeLimit(limit)).run()
    return result.meta.changes || 0
  }

  async purgeDeletedShares(before: string, limit: number = 1000): Promise<number> {
    const result = await this.db.prepare(`
      DELETE FROM shares
      WHERE rowid IN (
        SELECT rowid FROM shares
        WHERE deleted_at IS NOT NULL AND deleted_at < ?
        ORDER BY deleted_at ASC
        LIMIT ?
      )
    `).bind(before, boundedPurgeLimit(limit)).run()
    return result.meta.changes || 0
  }

  async getSettings(): Promise<Record<string, string>> {
    if (!this.settingsRead) {
      // Cache the promise, not the result, so concurrent readers within one
      // request share a single query. A rejection is not retained: clearing it
      // in the catch keeps a transient D1 failure from poisoning later reads.
      this.settingsRead = this.readSettings().catch((cause) => {
        this.settingsRead = null
        throw cause
      })
    }
    // Hand out a copy so a caller cannot mutate what a later caller reads.
    return { ...await this.settingsRead }
  }

  private async readSettings(): Promise<Record<string, string>> {
    const { results } = await this.db.prepare('SELECT key, value, updated_at FROM settings').all<Setting>()
    return Object.fromEntries(results.map((row) => [row.key, row.value]))
  }

  async upsertSettings(settings: Record<string, string>): Promise<void> {
    const now = new Date().toISOString()
    const entries = Object.entries(settings)
    if (!entries.length) return
    await this.db.batch(entries.map(([key, value]) => this.db.prepare(`
      INSERT INTO settings (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).bind(key, value, now)))
    // The writer re-reads the effective configuration straight after this.
    this.settingsRead = null
  }

  async countAdminPasskeys(): Promise<number> {
    const row = await this.db.prepare('SELECT COUNT(*) AS count FROM admin_passkeys')
      .first<{ count: number | null }>()
    return Number(row?.count || 0)
  }

  async countAdminPasskeysByRpId(rpId: string): Promise<number> {
    const row = await this.db.prepare('SELECT COUNT(*) AS count FROM admin_passkeys WHERE rp_id = ?')
      .bind(rpId)
      .first<{ count: number | null }>()
    return Number(row?.count || 0)
  }

  async getAdminPasskeys(): Promise<AdminPasskey[]> {
    const { results } = await this.db.prepare(
      'SELECT * FROM admin_passkeys ORDER BY created_at DESC, id DESC',
    ).all<AdminPasskey>()
    return results || []
  }

  async getAdminPasskeysByRpId(rpId: string): Promise<AdminPasskey[]> {
    const { results } = await this.db.prepare(
      'SELECT * FROM admin_passkeys WHERE rp_id = ? ORDER BY created_at DESC, id DESC',
    ).bind(rpId).all<AdminPasskey>()
    return results || []
  }

  async getAdminPasskeyById(id: string): Promise<AdminPasskey | null> {
    return await this.db.prepare('SELECT * FROM admin_passkeys WHERE id = ?')
      .bind(id)
      .first<AdminPasskey>()
  }

  async getAdminPasskeyByCredentialId(credentialId: string): Promise<AdminPasskey | null> {
    return await this.db.prepare('SELECT * FROM admin_passkeys WHERE credential_id = ?')
      .bind(credentialId)
      .first<AdminPasskey>()
  }

  async createAdminPasskey(
    passkey: AdminPasskey,
    maxPasskeys: number,
  ): Promise<'created' | 'duplicate' | 'limit'> {
    const created = await this.db.prepare(`
      INSERT INTO admin_passkeys (
        id, rp_id, credential_id, public_key, algorithm, counter, transports,
        device_type, backed_up, aaguid, label, created_at, last_used_at
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE (SELECT COUNT(*) FROM admin_passkeys) < ?
        AND NOT EXISTS (SELECT 1 FROM admin_passkeys WHERE credential_id = ?)
      RETURNING id
    `).bind(
      passkey.id,
      passkey.rp_id,
      passkey.credential_id,
      passkey.public_key,
      passkey.algorithm,
      passkey.counter,
      passkey.transports,
      passkey.device_type,
      passkey.backed_up,
      passkey.aaguid,
      passkey.label,
      passkey.created_at,
      passkey.last_used_at,
      maxPasskeys,
      passkey.credential_id,
    ).first<{ id: string }>()
    if (created?.id === passkey.id) return 'created'
    const duplicate = await this.getAdminPasskeyByCredentialId(passkey.credential_id)
    return duplicate ? 'duplicate' : 'limit'
  }

  async updateAdminPasskeyLabel(id: string, label: string): Promise<AdminPasskey | null> {
    return await this.db.prepare(`
      UPDATE admin_passkeys
      SET label = ?
      WHERE id = ?
      RETURNING *
    `).bind(label, id).first<AdminPasskey>()
  }

  async touchAdminPasskeyUsage(
    id: string,
    nextCounter: number,
    backedUp: number,
    usedAt: string,
  ): Promise<boolean> {
    const updated = await this.db.prepare(`
      UPDATE admin_passkeys
      SET counter = ?, backed_up = ?, last_used_at = ?
      WHERE id = ?
        AND ((counter = 0 AND ? = 0) OR ? > counter)
      RETURNING id
    `).bind(nextCounter, backedUp, usedAt, id, nextCounter, nextCounter).first<{ id: string }>()
    return updated?.id === id
  }

  async deleteAdminPasskey(
    id: string,
    protectedRpId: string | null,
  ): Promise<'deleted' | 'not_found' | 'last_protected'> {
    const deleted = await this.db.prepare(`
      DELETE FROM admin_passkeys
      WHERE id = ?
        AND (
          ? IS NULL
          OR (SELECT COUNT(*) FROM admin_passkeys WHERE rp_id = ? AND id != ?) >= 1
        )
      RETURNING id
    `).bind(id, protectedRpId, protectedRpId, id).first<{ id: string }>()
    if (deleted?.id === id) return 'deleted'
    const existing = await this.getAdminPasskeyById(id)
    return existing ? 'last_protected' : 'not_found'
  }

  async createPasskeyChallenge(challenge: AdminPasskeyChallenge): Promise<void> {
    await this.db.batch([
      this.db.prepare(`
        DELETE FROM admin_passkey_challenges
        WHERE rowid IN (
          SELECT rowid FROM admin_passkey_challenges
          WHERE expire_at <= ?
          ORDER BY expire_at ASC
          LIMIT 100
        )
      `).bind(challenge.created_at),
      this.db.prepare(`
        INSERT INTO admin_passkey_challenges (
          id, challenge, purpose, rp_id, origin, created_at, expire_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `).bind(
        challenge.id,
        challenge.challenge,
        challenge.purpose,
        challenge.rp_id,
        challenge.origin,
        challenge.created_at,
        challenge.expire_at,
      ),
    ])
  }

  async purgeExpiredPasskeyChallenges(before: string, limit: number = 1000): Promise<number> {
    const result = await this.db.prepare(`
      DELETE FROM admin_passkey_challenges
      WHERE rowid IN (
        SELECT rowid FROM admin_passkey_challenges
        WHERE expire_at <= ?
        ORDER BY expire_at ASC
        LIMIT ?
      )
    `).bind(before, boundedPurgeLimit(limit)).run()
    return result.meta.changes || 0
  }

  async consumePasskeyChallenge(
    id: string,
    purpose: PasskeyChallengePurpose,
    nowIso: string,
  ): Promise<AdminPasskeyChallenge | null> {
    return await this.db.prepare(`
      DELETE FROM admin_passkey_challenges
      WHERE id = ?
        AND purpose = ?
        AND expire_at > ?
      RETURNING *
    `).bind(id, purpose, nowIso).first<AdminPasskeyChallenge>()
  }

}

const DAY_MS = 24 * 60 * 60 * 1000

/** The UTC instant at which the local calendar day containing `nowMs` began. */
function localDayStartUtcMs(nowMs: number, utcOffsetMinutes: number): number {
  const offsetMs = utcOffsetMinutes * 60 * 1000
  return (Math.floor((nowMs + offsetMs) / DAY_MS) * DAY_MS) - offsetMs
}

function boundedPurgeLimit(limit: number): number {
  const normalized = Number.isFinite(limit) ? Math.trunc(limit) : 1000
  return Math.min(Math.max(normalized, 1), 1000)
}

interface AuditStatsRow {
  total: number | null
  completed_shares: number | null
  completed_retrievals: number | null
  active_sources: number | null
}

function normalizeAuditStats(stats?: AuditStatsRow | null): AuditStats {
  return {
    total: Number(stats?.total || 0),
    completedShares: Number(stats?.completed_shares || 0),
    completedRetrievals: Number(stats?.completed_retrievals || 0),
    activeSources: Number(stats?.active_sources || 0),
  }
}
