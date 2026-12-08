import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import { Video } from '../videos/entities/video.entity';
import { videoStoragePrefix } from '../videos/video-storage-keys';

/**
 * Consumer side of `cleanup-video` (phase-03-videos/TD-16): removes from
 * storage everything a deleted video owns, then the row. Every step is
 * idempotent and the row goes last, so a failure part-way leaves the row for
 * the next attempt or for the reconciliation sweep.
 */
@Injectable()
export class VideoCleanupService {
  private readonly logger = new Logger(VideoCleanupService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
  ) {}

  async cleanup(videoId: string): Promise<void> {
    const video = await this.videoRepository.findOne({
      where: { id: videoId },
      withDeleted: true,
    });
    if (!video) return;
    if (!video.deleted_at) {
      // Only a soft-deleted video is ever enqueued; never wipe a live one.
      this.logger.warn(`Skipping cleanup of video ${videoId}: not deleted`);
      return;
    }

    if (video.upload_id && video.storage_key) {
      await this.storageService.abortMultipartUpload(
        video.storage_key,
        video.upload_id,
      );
    }
    const prefix = videoStoragePrefix(video.channel_id, video.id);
    await this.storageService.deletePrefix(
      this.storageService.videosBucket,
      prefix,
    );
    await this.storageService.deletePrefix(
      this.storageService.thumbnailsBucket,
      prefix,
    );
    await this.videoRepository.delete({ id: video.id });
  }
}
