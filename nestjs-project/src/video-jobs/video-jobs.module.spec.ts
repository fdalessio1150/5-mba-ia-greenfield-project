import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import queueConfig from '../config/queue.config';
import videoConfig from '../config/video.config';
import { QueueModule } from '../queue/queue.module';
import { VIDEOS_QUEUE } from './video-jobs.constants';
import { VideoJobsModule } from './video-jobs.module';
import { VideoJobsProducer } from './video-jobs.producer';

describe('QueueModule + VideoJobsModule', () => {
  it('should compile and register the videos queue on the redis host', async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [queueConfig, videoConfig],
        }),
        QueueModule,
        VideoJobsModule,
      ],
    }).compile();

    expect(module.get(VideoJobsProducer)).toBeInstanceOf(VideoJobsProducer);
    const queue = module.get<Queue>(getQueueToken(VIDEOS_QUEUE));
    expect(queue.name).toBe(VIDEOS_QUEUE);
    expect(queue.opts.connection).toMatchObject({ host: 'redis', port: 6379 });
    await module.close();
  }, 30000);
});
