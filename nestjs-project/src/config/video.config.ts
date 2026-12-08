import { registerAs } from '@nestjs/config';

const int = (value: string | undefined, fallback: number): number =>
  parseInt(value ?? String(fallback), 10);

/** Upload, delivery, processing and retention parameters of phase-03-videos. */
export default registerAs('video', () => ({
  maxSizeBytes: int(process.env.VIDEO_MAX_SIZE_BYTES, 10737418240),
  partSizeBytes: int(process.env.VIDEO_PART_SIZE_BYTES, 67108864),
  uploadUrlTtlSeconds: int(process.env.VIDEO_UPLOAD_URL_TTL_SECONDS, 3600),
  streamUrlTtlSeconds: int(process.env.VIDEO_STREAM_URL_TTL_SECONDS, 14400),
  downloadUrlTtlSeconds: int(process.env.VIDEO_DOWNLOAD_URL_TTL_SECONDS, 900),
  workerUrlTtlSeconds: int(process.env.VIDEO_WORKER_URL_TTL_SECONDS, 900),
  jobAttempts: int(process.env.VIDEO_JOB_ATTEMPTS, 3),
  jobBackoffMs: int(process.env.VIDEO_JOB_BACKOFF_MS, 5000),
  workerConcurrency: int(process.env.VIDEO_WORKER_CONCURRENCY, 2),
  ffmpegTimeoutMs: int(process.env.VIDEO_FFMPEG_TIMEOUT_MS, 120000),
  sweepIntervalMs: int(process.env.VIDEO_SWEEP_INTERVAL_MS, 900000),
  orphanDraftHours: int(process.env.VIDEO_ORPHAN_DRAFT_HOURS, 24),
  stuckProcessingMinutes: int(process.env.VIDEO_STUCK_PROCESSING_MINUTES, 30),
  stuckCleanupMinutes: int(process.env.VIDEO_STUCK_CLEANUP_MINUTES, 30),
  failedOriginalRetentionDays: int(
    process.env.VIDEO_FAILED_ORIGINAL_RETENTION_DAYS,
    7,
  ),
}));
