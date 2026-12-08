import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import videoConfig from '../config/video.config';
import { StorageService } from '../storage/storage.service';
import { Video } from '../videos/entities/video.entity';
import {
  DETERMINISTIC_ERROR_REASONS,
  type VideoContentType,
  type VideoErrorReason,
} from '../videos/video.constants';
import { thumbnailStorageKey } from '../videos/video-storage-keys';
import { assertAllowed } from './format-allowlist';
import { MediaProbeService } from './media-probe.service';

/** The thumbnail is taken at 10% of the duration (phase-03-videos/TD-06). */
const THUMBNAIL_POSITION = 0.1;

/**
 * Processes one video in the worker: probe, allowlist, thumbnail, `ready`.
 * Never swallows processing errors: the processor classifies and rethrows.
 */
@Injectable()
export class VideoProcessingService {
  private readonly logger = new Logger(VideoProcessingService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
    private readonly mediaProbe: MediaProbeService,
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
  ) {}

  /** `process-video` steps 1–5 (phase-03-videos/TD-05, TD-06, TD-15). */
  async process(videoId: string): Promise<void> {
    const video = await this.videoRepository.findOne({
      where: { id: videoId },
      withDeleted: true,
    });
    // At-least-once delivery: anything but a live `processing` row is a no-op.
    if (
      !video ||
      video.deleted_at !== null ||
      video.status !== 'processing' ||
      !video.storage_key
    ) {
      return;
    }

    // Internal endpoint: the worker reads from inside the Compose network.
    const url = await this.storageService.presignGetObject(
      this.storageService.videosBucket,
      video.storage_key,
      this.config.workerUrlTtlSeconds,
      { signer: 'internal' },
    );
    const probe = await this.mediaProbe.probe(url);
    assertAllowed(probe, video.content_type as VideoContentType);
    const frame = await this.mediaProbe.extractFrame(
      url,
      probe.metadata.duration_seconds * THUMBNAIL_POSITION,
    );

    const thumbnailKey = thumbnailStorageKey(video.channel_id, video.id);
    await this.storageService.putObject(
      this.storageService.thumbnailsBucket,
      thumbnailKey,
      frame,
      'image/jpeg',
    );

    const result = await this.videoRepository.update(
      { id: video.id, status: 'processing', deleted_at: IsNull() },
      {
        ...probe.metadata,
        status: 'ready',
        thumbnail_key: thumbnailKey,
        status_changed_at: () => 'now()',
      },
    );
    if (result.affected === 0) {
      // Deleted (or moved on) while processing: drop the thumbnail just written.
      await this.storageService.deleteObject(
        this.storageService.thumbnailsBucket,
        thumbnailKey,
      );
    }
  }

  /**
   * Terminal failure: moves a `processing` video to `error`. A deterministic
   * reason also deletes the original; a transient one keeps it for the
   * retention window (phase-03-videos/TD-10, TD-16).
   */
  async markFailed(videoId: string, reason: VideoErrorReason): Promise<void> {
    const result = await this.videoRepository.update(
      { id: videoId, status: 'processing', deleted_at: IsNull() },
      {
        status: 'error',
        error_reason: reason,
        status_changed_at: () => 'now()',
      },
    );
    if (result.affected === 0) return;
    if (!(DETERMINISTIC_ERROR_REASONS as readonly string[]).includes(reason)) {
      return;
    }

    const video = await this.videoRepository.findOneBy({ id: videoId });
    if (!video?.storage_key) return;
    try {
      await this.storageService.deleteObject(
        this.storageService.videosBucket,
        video.storage_key,
      );
      await this.videoRepository.update({ id: videoId }, { storage_key: null });
    } catch (error) {
      // Worker context: the row is already `error` with a deterministic
      // reason, so the reconciliation sweep deletes the original later.
      this.logger.error(
        `Could not delete the original of video ${videoId} after ${reason}; the sweep will retry`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
