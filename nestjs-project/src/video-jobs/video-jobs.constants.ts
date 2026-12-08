/** The single queue every video job goes through (phase-03-videos/TD-01). */
export const VIDEOS_QUEUE = 'videos';

export const VIDEO_JOBS = {
  PROCESS: 'process-video',
  CLEANUP: 'cleanup-video',
  RECONCILE: 'reconcile-videos',
} as const;
export type VideoJobName = (typeof VIDEO_JOBS)[keyof typeof VIDEO_JOBS];

export interface VideoJobData {
  videoId: string;
}

/** `reconcile-videos` carries no payload. */
export type ReconcileJobData = Record<string, never>;

/** Id of the job scheduler that produces `reconcile-videos` (phase-03-videos/TD-16). */
export const RECONCILE_SCHEDULER_ID = 'reconcile-videos';

/** `process-video` uses the video id itself as job id. */
export function processJobId(videoId: string): string {
  return videoId;
}

export function cleanupJobId(videoId: string): string {
  return `cleanup-${videoId}`;
}

/** How many failed jobs Redis keeps for inspection. */
export const FAILED_JOBS_KEPT = 1000;
