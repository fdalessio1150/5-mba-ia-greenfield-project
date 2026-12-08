/** Processing lifecycle (phase-03-videos/TD-10). Publication is a separate future column. */
export const VIDEO_STATUSES = [
  'draft',
  'processing',
  'ready',
  'error',
] as const;
export type VideoStatus = (typeof VIDEO_STATUSES)[number];

/** Values of `videos.error_reason`, set only when `status = 'error'`. */
export const VIDEO_ERROR_REASONS = [
  'UNSUPPORTED_FORMAT',
  'NO_VIDEO_STREAM',
  'CORRUPT_FILE',
  'UPLOAD_SIZE_MISMATCH',
  'PROCESSING_FAILED',
  'UNKNOWN_PROCESSING_ERROR',
] as const;
export type VideoErrorReason = (typeof VIDEO_ERROR_REASONS)[number];

/**
 * Failures that retrying can never fix: the original is deleted right away.
 * The other reasons are transient and keep the original for N days
 * (phase-03-videos/TD-15, TD-16).
 */
export const DETERMINISTIC_ERROR_REASONS = [
  'UNSUPPORTED_FORMAT',
  'NO_VIDEO_STREAM',
  'CORRUPT_FILE',
  'UPLOAD_SIZE_MISMATCH',
] as const satisfies readonly VideoErrorReason[];

/** Upload formats accepted at `POST /videos` (phase-03-videos/TD-15). */
export const VIDEO_CONTENT_TYPES = ['video/mp4', 'video/webm'] as const;
export type VideoContentType = (typeof VIDEO_CONTENT_TYPES)[number];

/** Extension of the downloaded file per accepted upload format (phase-03-videos/TD-08). */
export const VIDEO_FILE_EXTENSIONS = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
} as const satisfies Record<VideoContentType, string>;

/** Largest accepted upload: 10 GiB (phase-03-videos/TD-02). */
export const VIDEO_MAX_SIZE_BYTES = 10_737_418_240;
