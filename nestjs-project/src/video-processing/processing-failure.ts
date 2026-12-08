import type { VideoErrorReason } from '../videos/video.constants';
import { FfmpegExecutionError } from './ffmpeg-runner';

/**
 * A classified processing failure. `deterministic` failures can never be
 * fixed by retrying: the job stops and the original is deleted; the others
 * are retried and keep the original (phase-03-videos/TD-10, TD-16).
 */
export class VideoProcessingFailure extends Error {
  constructor(
    public readonly reason: VideoErrorReason,
    public readonly deterministic: boolean,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'VideoProcessingFailure';
  }

  /** stderr of the ffprobe/ffmpeg call behind this failure, for the worker log. */
  get stderr(): string | undefined {
    return this.cause instanceof FfmpegExecutionError
      ? this.cause.stderr
      : undefined;
  }

  static deterministic(
    reason: VideoErrorReason,
    message: string,
    cause?: unknown,
  ): VideoProcessingFailure {
    return new VideoProcessingFailure(reason, true, message, { cause });
  }

  static transient(
    reason: VideoErrorReason,
    message: string,
    cause?: unknown,
  ): VideoProcessingFailure {
    return new VideoProcessingFailure(reason, false, message, { cause });
  }
}

/** Storage or network trouble reaching the input: retrying can succeed. */
const TRANSIENT_STDERR = [
  /Server returned \d{3}/i,
  /Server returned 5XX/i,
  /Connection refused/i,
  /Connection reset/i,
  /Connection timed out/i,
  /Failed to resolve hostname/i,
  /Network is unreachable/i,
  /Broken pipe/i,
];

/** The input itself is not a readable media file: retrying cannot help. */
const CORRUPT_STDERR = [
  /Invalid data found when processing input/i,
  /moov atom not found/i,
];

/**
 * Classifies a failed ffprobe/ffmpeg call (phase-03-videos/TD-10 (i)).
 * Network/storage signs win over corrupt-input signs, and anything not
 * recognized is transient, because keeping the original is the safe default.
 */
export function classifyFfmpegError(
  error: FfmpegExecutionError,
): VideoProcessingFailure {
  const summary = `${error.binary} failed: ${error.stderr.trim().split('\n').pop() ?? ''}`;
  if (
    error.timedOut ||
    TRANSIENT_STDERR.some((pattern) => pattern.test(error.stderr))
  ) {
    return VideoProcessingFailure.transient(
      'PROCESSING_FAILED',
      summary,
      error,
    );
  }
  if (CORRUPT_STDERR.some((pattern) => pattern.test(error.stderr))) {
    return VideoProcessingFailure.deterministic('CORRUPT_FILE', summary, error);
  }
  return VideoProcessingFailure.transient(
    'UNKNOWN_PROCESSING_ERROR',
    summary,
    error,
  );
}
