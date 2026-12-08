import { Inject, Module, OnApplicationBootstrap } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import videoConfig from '../config/video.config';
import { StorageModule } from '../storage/storage.module';
import { VideoJobsModule } from '../video-jobs/video-jobs.module';
import { VideoJobsProducer } from '../video-jobs/video-jobs.producer';
import { VideoProcessingModule } from '../video-processing/video-processing.module';
import { Video } from '../videos/entities/video.entity';
import { VideoCleanupService } from './video-cleanup.service';
import { VideoReconciliationService } from './video-reconciliation.service';

/**
 * Worker-side upkeep of videos: deletion cleanup and the reconciliation
 * sweep. Imported only by the worker, so only the worker schedules the sweep.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Video]),
    StorageModule,
    VideoJobsModule,
    // `markFailed` is the one place that moves a video to `error`.
    VideoProcessingModule,
  ],
  providers: [VideoCleanupService, VideoReconciliationService],
  exports: [VideoCleanupService, VideoReconciliationService],
})
export class VideoMaintenanceModule implements OnApplicationBootstrap {
  constructor(
    private readonly videoJobsProducer: VideoJobsProducer,
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
  ) {}

  /** Registers the `reconcile-videos` schedule on every boot, idempotently (TD-16). */
  async onApplicationBootstrap(): Promise<void> {
    await this.videoJobsProducer.scheduleReconcile(this.config.sweepIntervalMs);
  }
}
