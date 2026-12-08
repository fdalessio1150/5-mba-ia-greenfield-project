import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { randomBytes, randomUUID } from 'crypto';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videoConfig from '../config/video.config';
import { QueueModule } from '../queue/queue.module';
import { isNoSuchUpload } from '../storage/storage-errors';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { cleanupTestPrefix, createTestStorageService } from '../test/storage';
import { User } from '../users/entities/user.entity';
import {
  cleanupJobId,
  VIDEO_JOBS,
  VIDEOS_QUEUE,
} from '../video-jobs/video-jobs.constants';
import { Video } from '../videos/entities/video.entity';
import { originalStorageKey } from '../videos/video-storage-keys';
import { VideoMaintenanceModule } from './video-maintenance.module';
import { VideoReconciliationService } from './video-reconciliation.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const PART_SIZE = 5 * 1024 * 1024;
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

describe('VideoReconciliationService (integration, DB + MinIO + Redis)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let queue: Queue;
  let service: VideoReconciliationService;
  let channel: Channel;
  let now: Date;

  beforeAll(async () => {
    // compile() without init(): the sweep's scheduler is not registered here.
    module = await Test.createTestingModule({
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
    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    storage = module.get(StorageService);
    queue = module.get<Queue>(getQueueToken(VIDEOS_QUEUE));
    service = module.get(VideoReconciliationService);
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    const user = await dataSource.getRepository(User).save({
      email: `sweep_${randomUUID()}@example.com`,
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: 'Sweep',
      nickname: `swp_${randomUUID().slice(0, 8)}`,
      user_id: user.id,
    });
    now = new Date();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    const open = await videoRepository.find({ withDeleted: true });
    for (const video of open) {
      if (video.upload_id && video.storage_key) {
        await storage.abortMultipartUpload(video.storage_key, video.upload_id);
      }
    }
    await cleanupTestPrefix(storage, `${channel.id}/`);
  });

  function ago(ms: number): Date {
    return new Date(now.getTime() - ms);
  }

  async function seed(overrides: Partial<Video>): Promise<Video> {
    const id = overrides.id ?? randomUUID();
    return videoRepository.save(
      videoRepository.create({
        id,
        public_id: randomBytes(8).toString('base64url'),
        channel_id: channel.id,
        title: 'Swept',
        status: 'draft',
        content_type: 'video/mp4',
        declared_size: PART_SIZE,
        part_size: PART_SIZE,
        part_count: 1,
        storage_key: originalStorageKey(channel.id, id),
        ...overrides,
      }),
    );
  }

  /** A draft with an open multipart upload in storage. */
  async function seedDraft(age: number): Promise<Video> {
    const id = randomUUID();
    const storageKey = originalStorageKey(channel.id, id);
    const uploadId = await storage.createMultipartUpload(
      storageKey,
      'video/mp4',
    );
    return seed({
      id,
      upload_id: uploadId,
      storage_key: storageKey,
      status_changed_at: ago(age),
    });
  }

  /** A failed video whose original is still in storage. */
  async function seedFailed(
    reason: Video['error_reason'],
    age: number,
  ): Promise<Video> {
    const video = await seed({
      status: 'error',
      error_reason: reason,
      status_changed_at: ago(age),
    });
    await storage.putObject(
      storage.videosBucket,
      video.storage_key!,
      randomBytes(512),
      'video/mp4',
    );
    return video;
  }

  async function uploadIsOpen(video: Video): Promise<boolean> {
    return storage.listParts(video.storage_key!, video.upload_id!).then(
      () => true,
      (error: unknown) => {
        if (isNoSuchUpload(error)) return false;
        throw error;
      },
    );
  }

  it('should remove drafts older than 24 h and abort their upload', async () => {
    const orphan = await seedDraft(25 * HOUR_MS);
    const recent = await seedDraft(23 * HOUR_MS);

    const summary = await service.run(now);

    expect(summary.orphanDraftsRemoved).toBe(1);
    expect(await videoRepository.findOneBy({ id: orphan.id })).toBeNull();
    expect(await uploadIsOpen(orphan)).toBe(false);
    expect(await videoRepository.findOneBy({ id: recent.id })).not.toBeNull();
    expect(await uploadIsOpen(recent)).toBe(true);
  });

  it('should fail processing stuck for 31 min with no job, keep its original, and leave a pending one alone', async () => {
    const stuck = await seed({
      status: 'processing',
      status_changed_at: ago(31 * MINUTE_MS),
    });
    await storage.putObject(
      storage.videosBucket,
      stuck.storage_key!,
      randomBytes(512),
      'video/mp4',
    );
    const queued = await seed({
      status: 'processing',
      status_changed_at: ago(31 * MINUTE_MS),
    });
    await queue.add(
      VIDEO_JOBS.PROCESS,
      { videoId: queued.id },
      { jobId: queued.id, delay: 60_000 },
    );
    const recent = await seed({
      status: 'processing',
      status_changed_at: ago(29 * MINUTE_MS),
    });

    const summary = await service.run(now);

    expect(summary.stuckProcessingFailed).toBe(1);
    const failed = await videoRepository.findOneByOrFail({ id: stuck.id });
    expect(failed).toMatchObject({
      status: 'error',
      error_reason: 'PROCESSING_FAILED',
      storage_key: stuck.storage_key,
    });
    expect(
      await storage.headObject(storage.videosBucket, stuck.storage_key!),
    ).toBe(512);
    expect(await queue.getJob(stuck.id)).toBeUndefined();
    for (const untouched of [queued, recent]) {
      const row = await videoRepository.findOneByOrFail({ id: untouched.id });
      expect(row.status).toBe('processing');
    }
    expect(await (await queue.getJob(queued.id))?.getState()).toBe('delayed');
  });

  it('should purge originals of deterministic failures at once and of transient ones after 7 days', async () => {
    const unsupported = await seedFailed('UNSUPPORTED_FORMAT', 0);
    const oldTransient = await seedFailed('PROCESSING_FAILED', 8 * DAY_MS);
    const recentTransient = await seedFailed('PROCESSING_FAILED', 6 * DAY_MS);

    const summary = await service.run(now);

    expect(summary.originalsPurged).toBe(2);
    for (const purged of [unsupported, oldTransient]) {
      const row = await videoRepository.findOneByOrFail({ id: purged.id });
      expect(row.storage_key).toBeNull();
      expect(
        await storage.headObject(storage.videosBucket, purged.storage_key!),
      ).toBeNull();
    }
    const kept = await videoRepository.findOneByOrFail({
      id: recentTransient.id,
    });
    expect(kept.storage_key).toBe(recentTransient.storage_key);
    expect(
      await storage.headObject(storage.videosBucket, kept.storage_key!),
    ).toBe(512);
  });

  it('should requeue the cleanup of a delete stalled for 31 min', async () => {
    const stalled = await seed({
      status: 'ready',
      deleted_at: ago(31 * MINUTE_MS),
    });
    const recent = await seed({
      status: 'ready',
      deleted_at: ago(29 * MINUTE_MS),
    });

    const summary = await service.run(now);

    expect(summary.cleanupsRequeued).toBe(1);
    const job = await queue.getJob(cleanupJobId(stalled.id));
    expect(job?.name).toBe(VIDEO_JOBS.CLEANUP);
    expect(job?.data).toEqual({ videoId: stalled.id });
    expect(await queue.getJob(cleanupJobId(recent.id))).toBeUndefined();
  });

  it('should keep sweeping after one video fails, then fail the run', async () => {
    const failing = await seedDraft(25 * HOUR_MS);
    const other = await seedDraft(25 * HOUR_MS);
    // A second client does the real aborts, so the spy stays fully typed.
    const realStorage = createTestStorageService();
    jest
      .spyOn(storage, 'abortMultipartUpload')
      .mockImplementation((key: string, uploadId: string) =>
        key === failing.storage_key
          ? Promise.reject(new Error('storage unavailable'))
          : realStorage.abortMultipartUpload(key, uploadId),
      );

    const run = service.run(now);

    await expect(run).rejects.toBeInstanceOf(AggregateError);
    await expect(run).rejects.toMatchObject({
      message: 'Reconciliation failed for 1 video(s)',
    });
    expect(await videoRepository.findOneBy({ id: other.id })).toBeNull();
    expect(await videoRepository.findOneBy({ id: failing.id })).not.toBeNull();
  });
});
