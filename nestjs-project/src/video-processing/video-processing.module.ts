import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { StorageModule } from '../storage/storage.module';
import { Video } from '../videos/entities/video.entity';
import { ExecFileFfmpegRunner, FFMPEG_RUNNER } from './ffmpeg-runner';
import { MediaProbeService } from './media-probe.service';
import { VideoProcessingService } from './video-processing.service';

/** Media analysis and processing, used only by the worker (phase-03-videos/TD-04). */
@Module({
  imports: [TypeOrmModule.forFeature([Video]), StorageModule],
  providers: [
    { provide: FFMPEG_RUNNER, useClass: ExecFileFfmpegRunner },
    MediaProbeService,
    VideoProcessingService,
  ],
  exports: [VideoProcessingService],
})
export class VideoProcessingModule {}
