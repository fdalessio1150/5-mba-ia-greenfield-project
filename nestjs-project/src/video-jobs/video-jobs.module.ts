import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { VIDEOS_QUEUE } from './video-jobs.constants';
import { VideoJobsProducer } from './video-jobs.producer';

/**
 * Producer side of the `videos` queue. It declares no `@Processor`, so a
 * process importing it never consumes jobs (phase-03-videos/TD-04).
 */
@Module({
  imports: [BullModule.registerQueue({ name: VIDEOS_QUEUE })],
  providers: [VideoJobsProducer],
  exports: [VideoJobsProducer],
})
export class VideoJobsModule {}
