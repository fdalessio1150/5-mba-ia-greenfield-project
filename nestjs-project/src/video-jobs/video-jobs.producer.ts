import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { JobsOptions, JobState, Queue } from 'bullmq';
import videoConfig from '../config/video.config';
import {
  cleanupJobId,
  FAILED_JOBS_KEPT,
  processJobId,
  RECONCILE_SCHEDULER_ID,
  type ReconcileJobData,
  VIDEO_JOBS,
  VIDEOS_QUEUE,
  type VideoJobData,
  type VideoJobName,
} from './video-jobs.constants';

/** States in which a job will still run (or is running): never replaced. */
const PENDING_STATES: ReadonlySet<JobState | 'unknown'> = new Set([
  'waiting',
  'delayed',
  'prioritized',
  'waiting-children',
  'active',
]);

/**
 * Enqueues video jobs with deterministic ids, so adding the same job twice
 * is a no-op (BullMQ ignores an `add` whose id already exists).
 */
@Injectable()
export class VideoJobsProducer {
  constructor(
    @InjectQueue(VIDEOS_QUEUE)
    private readonly queue: Queue<VideoJobData | ReconcileJobData>,
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
  ) {}

  async enqueueProcess(videoId: string): Promise<void> {
    await this.add(VIDEO_JOBS.PROCESS, processJobId(videoId), { videoId });
  }

  async enqueueCleanup(videoId: string): Promise<void> {
    await this.add(VIDEO_JOBS.CLEANUP, cleanupJobId(videoId), { videoId });
  }

  /**
   * Creates or updates the `reconcile-videos` scheduler. Upserting by a fixed
   * id is idempotent: every worker boot keeps a single schedule (TD-16).
   */
  async scheduleReconcile(everyMs: number): Promise<void> {
    await this.queue.upsertJobScheduler(
      RECONCILE_SCHEDULER_ID,
      { every: everyMs },
      {
        name: VIDEO_JOBS.RECONCILE,
        data: {},
        // A failed sweep is not retried: the next run covers it.
        opts: { removeOnComplete: true, removeOnFail: FAILED_JOBS_KEPT },
      },
    );
  }

  /** Whether a job with this id is waiting, delayed or running. */
  async hasPendingJob(jobId: string): Promise<boolean> {
    const job = await this.queue.getJob(jobId);
    if (!job) return false;
    return PENDING_STATES.has(await job.getState());
  }

  /**
   * Adds the job again unless one with this id is still pending. A terminal
   * (completed/failed) job is removed first, otherwise BullMQ would ignore
   * the `add`. Returns whether a job was added.
   */
  async requeue(
    name: VideoJobName,
    jobId: string,
    data: VideoJobData,
  ): Promise<boolean> {
    const existing = await this.queue.getJob(jobId);
    if (existing) {
      const state = await existing.getState();
      if (PENDING_STATES.has(state)) return false;
      if (state !== 'unknown') await existing.remove();
    }
    await this.add(name, jobId, data);
    return true;
  }

  private async add(
    name: VideoJobName,
    jobId: string,
    data: VideoJobData,
  ): Promise<void> {
    await this.queue.add(name, data, this.jobOptions(jobId));
  }

  private jobOptions(jobId: string): JobsOptions {
    return {
      jobId,
      attempts: this.config.jobAttempts,
      backoff: { type: 'exponential', delay: this.config.jobBackoffMs },
      removeOnComplete: true,
      removeOnFail: FAILED_JOBS_KEPT,
    };
  }
}
