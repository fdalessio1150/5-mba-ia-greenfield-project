import { getQueueToken } from '@nestjs/bullmq';
import { Test, TestingModule } from '@nestjs/testing';
import { Queue, QueueEvents } from 'bullmq';
import { randomBytes, randomUUID } from 'crypto';
import { DataSource, Repository } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import { StorageService } from '../storage/storage.service';
import { cleanAllTables } from '../test/create-test-data-source';
import { generateSampleMp4 } from '../test/media-fixtures';
import { cleanupTestPrefix } from '../test/storage';
import { User } from '../users/entities/user.entity';
import { VIDEOS_QUEUE } from '../video-jobs/video-jobs.constants';
import { VideoJobsProducer } from '../video-jobs/video-jobs.producer';
import { Video } from '../videos/entities/video.entity';
import { originalStorageKey } from '../videos/video-storage-keys';
import { WorkerModule } from './worker.module';

type JobOutcome = 'completed' | 'failed';

describe('Video worker pipeline (integration, DB + MinIO + Redis + ffmpeg)', () => {
  let app: TestingModule;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let producer: VideoJobsProducer;
  let queue: Queue;
  let queueEvents: QueueEvents;
  let channel: Channel;

  beforeAll(async () => {
    app = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    queue = app.get<Queue>(getQueueToken(VIDEOS_QUEUE));
    await queue.obliterate({ force: true });
    // `init` runs the lifecycle hooks: the BullMQ worker starts consuming.
    await app.init();
    dataSource = app.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    storage = app.get(StorageService);
    producer = app.get(VideoJobsProducer);
    const { host, port, prefix } = queueConfig();
    queueEvents = new QueueEvents(VIDEOS_QUEUE, {
      connection: { host, port },
      prefix,
    });
    await queueEvents.waitUntilReady();
  }, 60_000);

  afterAll(async () => {
    await queueEvents.close();
    await queue.obliterate({ force: true });
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource.getRepository(User).save({
      email: `worker_${randomUUID()}@example.com`,
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: 'Worker',
      nickname: `wrk_${randomUUID().slice(0, 8)}`,
      user_id: user.id,
    });
  });

  afterEach(async () => {
    await cleanupTestPrefix(storage, `${channel.id}/`);
  });

  /** A `processing` row whose original is already assembled in storage. */
  async function seedProcessingVideo(original: Buffer): Promise<Video> {
    const id = randomUUID();
    const storageKey = originalStorageKey(channel.id, id);
    await storage.putObject(
      storage.videosBucket,
      storageKey,
      original,
      'video/mp4',
    );
    return videoRepository.save(
      videoRepository.create({
        id,
        public_id: randomBytes(8).toString('base64url'),
        channel_id: channel.id,
        title: 'Worker pipeline',
        status: 'processing',
        content_type: 'video/mp4',
        declared_size: original.length,
        part_size: 5 * 1024 * 1024,
        part_count: 1,
        storage_key: storageKey,
      }),
    );
  }

  /** Enqueues `process-video` and resolves when BullMQ settles the job for good. */
  function enqueueAndSettle(videoId: string): Promise<JobOutcome> {
    const settled = new Promise<JobOutcome>((resolve) => {
      const onCompleted = ({ jobId }: { jobId: string }): void => {
        if (jobId !== videoId) return;
        stop();
        resolve('completed');
      };
      const onFailed = ({ jobId }: { jobId: string }): void => {
        if (jobId !== videoId) return;
        void queue.getJob(jobId).then((job) => {
          // A failed attempt that will be retried is not the end yet.
          if (job && (job.finishedOn === undefined || job.finishedOn === null))
            return;
          stop();
          resolve('failed');
        });
      };
      const stop = (): void => {
        queueEvents.off('completed', onCompleted);
        queueEvents.off('failed', onFailed);
      };
      queueEvents.on('completed', onCompleted);
      queueEvents.on('failed', onFailed);
    });
    return producer.enqueueProcess(videoId).then(() => settled);
  }

  it('should take a valid MP4 from the queue to ready', async () => {
    const video = await seedProcessingVideo(await generateSampleMp4());

    await expect(enqueueAndSettle(video.id)).resolves.toBe('completed');

    const row = await videoRepository.findOneByOrFail({ id: video.id });
    expect(row.status).toBe('ready');
    expect(row.width).toBe(320);
    expect(row.thumbnail_key).not.toBeNull();
  }, 60_000);

  it('should fail random bytes as CORRUPT_FILE after a single attempt', async () => {
    const video = await seedProcessingVideo(randomBytes(64 * 1024));

    await expect(enqueueAndSettle(video.id)).resolves.toBe('failed');

    const row = await videoRepository.findOneByOrFail({ id: video.id });
    expect(row).toMatchObject({
      status: 'error',
      error_reason: 'CORRUPT_FILE',
      storage_key: null,
    });
    const job = await queue.getJob(video.id);
    expect(job?.attemptsMade).toBe(1);
    expect(await job?.getState()).toBe('failed');
  }, 60_000);
});
