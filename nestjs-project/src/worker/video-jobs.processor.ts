import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, OnApplicationBootstrap } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { type Job, UnrecoverableError } from 'bullmq';
import videoConfig from '../config/video.config';
import {
  VIDEO_JOBS,
  VIDEOS_QUEUE,
  type VideoJobData,
} from '../video-jobs/video-jobs.constants';
import { VideoCleanupService } from '../video-maintenance/video-cleanup.service';
import { VideoReconciliationService } from '../video-maintenance/video-reconciliation.service';
import { VideoProcessingFailure } from '../video-processing/processing-failure';
import { VideoProcessingService } from '../video-processing/video-processing.service';

/**
 * Consumer of the `videos` queue (phase-03-videos/TD-04, TD-10). It catches
 * only to classify a failure and always rethrows, so BullMQ owns the retry
 * policy: deterministic failures stop at once, transient ones are retried
 * and move the video to `error` only on the last attempt.
 */
@Processor(VIDEOS_QUEUE)
export class VideoJobsProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  private readonly logger = new Logger(VideoJobsProcessor.name);

  constructor(
    private readonly processing: VideoProcessingService,
    private readonly cleanup: VideoCleanupService,
    private readonly reconciliation: VideoReconciliationService,
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
  ) {
    super();
  }

  /**
   * `@Processor` options are fixed at import time, before `.env` is loaded,
   * so the configured concurrency is applied to the running worker here.
   */
  onApplicationBootstrap(): void {
    this.worker.concurrency = this.config.workerConcurrency;
  }

  async process(job: Job<VideoJobData>): Promise<void> {
    switch (job.name) {
      case VIDEO_JOBS.PROCESS:
        return this.processVideo(job);
      case VIDEO_JOBS.CLEANUP:
        // Failures propagate into the normal retries (phase-03-videos/TD-10).
        return this.cleanup.cleanup(job.data.videoId);
      case VIDEO_JOBS.RECONCILE:
        await this.reconciliation.run(new Date());
        return;
      default:
        throw new UnrecoverableError(`Unknown job ${job.name}`);
    }
  }

  /** Logs every failed attempt; an event listener must never throw. */
  @OnWorkerEvent('failed')
  onFailed(job: Job<VideoJobData> | undefined, error: Error): void {
    const failure = processingFailureOf(error);
    const attempts = job?.opts.attempts ?? 1;
    const attempt = job?.attemptsMade ?? 0;
    const final =
      error instanceof UnrecoverableError || attempt >= attempts
        ? 'final'
        : 'will retry';
    const stderr = failure?.stderr ? `\n${failure.stderr.trim()}` : '';
    this.logger.error(
      `Job ${job?.name ?? '?'} failed (${final}): video=${job?.data?.videoId ?? '?'} ` +
        `reason=${failure?.reason ?? 'none'} attempt=${attempt}/${attempts}: ${error.message}${stderr}`,
    );
  }

  private async processVideo(job: Job<VideoJobData>): Promise<void> {
    const { videoId } = job.data;
    try {
      await this.processing.process(videoId);
    } catch (error) {
      // Storage or database errors outside ffprobe/ffmpeg are transient
      // network/storage trouble (phase-03-videos Error Catalog).
      const failure =
        error instanceof VideoProcessingFailure
          ? error
          : VideoProcessingFailure.transient(
              'PROCESSING_FAILED',
              error instanceof Error ? error.message : String(error),
              error,
            );
      if (failure.deterministic) {
        await this.processing.markFailed(videoId, failure.reason);
        const unrecoverable = new UnrecoverableError(
          `${failure.reason}: ${failure.message}`,
        );
        unrecoverable.cause = failure;
        throw unrecoverable;
      }
      if (isLastAttempt(job)) {
        await this.processing.markFailed(videoId, failure.reason);
      }
      throw failure;
    }
  }
}

/** BullMQ retries while `attemptsMade + 1 < attempts`. */
function isLastAttempt(job: Job): boolean {
  return job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
}

function processingFailureOf(error: Error): VideoProcessingFailure | undefined {
  if (error instanceof VideoProcessingFailure) return error;
  return error.cause instanceof VideoProcessingFailure
    ? error.cause
    : undefined;
}
