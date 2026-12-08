import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, LessThan, Not, Repository } from 'typeorm';
import videoConfig from '../config/video.config';
import { StorageService } from '../storage/storage.service';
import {
  cleanupJobId,
  processJobId,
  VIDEO_JOBS,
} from '../video-jobs/video-jobs.constants';
import { VideoJobsProducer } from '../video-jobs/video-jobs.producer';
import { VideoProcessingService } from '../video-processing/video-processing.service';
import { Video } from '../videos/entities/video.entity';
import { DETERMINISTIC_ERROR_REASONS } from '../videos/video.constants';
import { videoStoragePrefix } from '../videos/video-storage-keys';

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export interface ReconcileSummary {
  orphanDraftsRemoved: number;
  stuckProcessingFailed: number;
  originalsPurged: number;
  cleanupsRequeued: number;
}

/**
 * The periodic `reconcile-videos` sweep (phase-03-videos/TD-10 (iv), TD-16):
 * closes the gaps no client closes. Each pass is idempotent. A failure on
 * one video is logged and does not stop the others; the run then throws an
 * aggregate error so the job counts as failed.
 */
@Injectable()
export class VideoReconciliationService {
  private readonly logger = new Logger(VideoReconciliationService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
    private readonly videoJobsProducer: VideoJobsProducer,
    private readonly videoProcessingService: VideoProcessingService,
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
  ) {}

  async run(now: Date): Promise<ReconcileSummary> {
    const failures: Error[] = [];
    const summary: ReconcileSummary = {
      orphanDraftsRemoved: await this.removeOrphanDrafts(now, failures),
      stuckProcessingFailed: await this.failStuckProcessing(now, failures),
      originalsPurged: await this.purgeFailedOriginals(now, failures),
      cleanupsRequeued: await this.requeueStalledDeletes(now, failures),
    };
    this.logger.log(`Reconciliation done: ${JSON.stringify(summary)}`);
    if (failures.length > 0) {
      throw new AggregateError(
        failures,
        `Reconciliation failed for ${failures.length} video(s)`,
      );
    }
    return summary;
  }

  /** (1) Drafts never completed: abort the multipart upload, then drop the row. */
  private async removeOrphanDrafts(
    now: Date,
    failures: Error[],
  ): Promise<number> {
    const videos = await this.videoRepository.find({
      where: {
        status: 'draft',
        status_changed_at: LessThan(
          this.ago(now, this.config.orphanDraftHours * HOUR_MS),
        ),
      },
    });
    return this.forEach(videos, 'orphan draft', failures, async (video) => {
      if (video.upload_id && video.storage_key) {
        await this.storageService.abortMultipartUpload(
          video.storage_key,
          video.upload_id,
        );
      }
      // An original assembled by a `complete` that never moved the row on.
      await this.storageService.deletePrefix(
        this.storageService.videosBucket,
        videoStoragePrefix(video.channel_id, video.id),
      );
      await this.videoRepository.delete({ id: video.id, status: 'draft' });
      return true;
    });
  }

  /**
   * (2) `processing` with nothing left to finish it: the job was lost, or it
   * died without marking the video (e.g. a file that crashes the worker).
   * The video fails as `PROCESSING_FAILED`, keeping the original for the
   * retention period. It is not re-enqueued: a file that always kills the
   * worker would otherwise loop forever (user decision, revises TD-10 (iv)).
   */
  private async failStuckProcessing(
    now: Date,
    failures: Error[],
  ): Promise<number> {
    const videos = await this.videoRepository.find({
      where: {
        status: 'processing',
        status_changed_at: LessThan(
          this.ago(now, this.config.stuckProcessingMinutes * MINUTE_MS),
        ),
      },
    });
    return this.forEach(videos, 'stuck processing', failures, async (video) => {
      if (await this.videoJobsProducer.hasPendingJob(processJobId(video.id))) {
        return false;
      }
      await this.videoProcessingService.markFailed(
        video.id,
        'PROCESSING_FAILED',
      );
      return true;
    });
  }

  /**
   * (3) Originals of failed videos: deterministic failures right away,
   * transient ones after the retention period.
   */
  private async purgeFailedOriginals(
    now: Date,
    failures: Error[],
  ): Promise<number> {
    const base = { status: 'error' as const, storage_key: Not(IsNull()) };
    const videos = await this.videoRepository.find({
      where: [
        { ...base, error_reason: In([...DETERMINISTIC_ERROR_REASONS]) },
        {
          ...base,
          status_changed_at: LessThan(
            this.ago(now, this.config.failedOriginalRetentionDays * DAY_MS),
          ),
        },
      ],
    });
    return this.forEach(videos, 'failed original', failures, async (video) => {
      await this.storageService.deleteObject(
        this.storageService.videosBucket,
        video.storage_key!,
      );
      await this.videoRepository.update(
        { id: video.id, status: 'error' },
        { storage_key: null },
      );
      return true;
    });
  }

  /** (4) Deleted videos whose cleanup never finished: enqueue it again. */
  private async requeueStalledDeletes(
    now: Date,
    failures: Error[],
  ): Promise<number> {
    const videos = await this.videoRepository.find({
      where: {
        deleted_at: LessThan(
          this.ago(now, this.config.stuckCleanupMinutes * MINUTE_MS),
        ),
      },
      withDeleted: true,
    });
    return this.forEach(videos, 'stalled delete', failures, (video) =>
      this.videoJobsProducer.requeue(
        VIDEO_JOBS.CLEANUP,
        cleanupJobId(video.id),
        { videoId: video.id },
      ),
    );
  }

  /** Runs one pass item per video; counts the ones that acted, collects failures. */
  private async forEach(
    videos: Video[],
    pass: string,
    failures: Error[],
    action: (video: Video) => Promise<boolean>,
  ): Promise<number> {
    let acted = 0;
    for (const video of videos) {
      try {
        if (await action(video)) acted++;
      } catch (error) {
        const failure =
          error instanceof Error ? error : new Error(String(error));
        failures.push(failure);
        this.logger.error(
          `Reconciliation (${pass}) failed for video ${video.id}: ${failure.message}`,
          failure.stack,
        );
      }
    }
    return acted;
  }

  private ago(now: Date, ms: number): Date {
    return new Date(now.getTime() - ms);
  }
}
