import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videoConfig from '../config/video.config';
import { QueueModule } from '../queue/queue.module';
import { createTestDataSource } from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import {
  RECONCILE_SCHEDULER_ID,
  VIDEO_JOBS,
  VIDEOS_QUEUE,
} from '../video-jobs/video-jobs.constants';
import { Video } from '../videos/entities/video.entity';
import { VideoMaintenanceModule } from './video-maintenance.module';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

/** Boots the module like the worker does: `init()` runs `onApplicationBootstrap`. */
async function bootMaintenance(): Promise<TestingModule> {
  const module = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        load: [storageConfig, queueConfig, videoConfig],
      }),
      TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
      QueueModule,
      VideoMaintenanceModule,
    ],
  }).compile();
  await module.init();
  return module;
}

describe('VideoMaintenanceModule bootstrap (integration, Redis)', () => {
  let queue: Queue;
  let first: TestingModule | undefined;
  let second: TestingModule | undefined;

  afterEach(async () => {
    await queue.obliterate({ force: true });
    await first?.close();
    await second?.close();
  });

  it('should register a single reconcile-videos scheduler, even across reboots', async () => {
    first = await bootMaintenance();
    queue = first.get<Queue>(getQueueToken(VIDEOS_QUEUE));

    second = await bootMaintenance();

    const schedulers = await queue.getJobSchedulers();
    expect(schedulers).toHaveLength(1);
    expect(schedulers[0]).toMatchObject({
      key: RECONCILE_SCHEDULER_ID,
      name: VIDEO_JOBS.RECONCILE,
      every: 900000,
    });
  }, 30000);
});
