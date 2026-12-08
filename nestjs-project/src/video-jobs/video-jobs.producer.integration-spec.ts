import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { Job, Queue, UnrecoverableError, Worker } from 'bullmq';
import { randomUUID } from 'crypto';
import queueConfig from '../config/queue.config';
import videoConfig from '../config/video.config';
import { QueueModule } from '../queue/queue.module';
import { VIDEO_JOBS, VIDEOS_QUEUE } from './video-jobs.constants';
import { VideoJobsModule } from './video-jobs.module';
import { VideoJobsProducer } from './video-jobs.producer';

describe('VideoJobsProducer (integration, Compose Redis)', () => {
  let module: TestingModule;
  let producer: VideoJobsProducer;
  let queue: Queue;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [queueConfig, videoConfig],
        }),
        QueueModule,
        VideoJobsModule,
      ],
    }).compile();
    producer = module.get(VideoJobsProducer);
    queue = module.get<Queue>(getQueueToken(VIDEOS_QUEUE));
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
  });

  /** Lets a throwaway worker take the job and fail it for good. */
  async function failJob(jobId: string): Promise<void> {
    const { host, port, prefix } = queueConfig();
    const worker = new Worker(
      VIDEOS_QUEUE,
      () => Promise.reject(new UnrecoverableError('test failure')),
      { connection: { host, port }, prefix, autorun: false },
    );
    const failed = new Promise<void>((resolve) => {
      worker.on('failed', (job?: Job) => {
        if (job?.id === jobId) resolve();
      });
    });
    void worker.run();
    await failed;
    await worker.close();
  }

  it('should enqueue process-video with the video id as job id and the retry policy', async () => {
    const videoId = randomUUID();

    await producer.enqueueProcess(videoId);

    const jobs = await queue.getJobs();
    expect(jobs).toHaveLength(1);
    const [job] = jobs;
    expect(job.id).toBe(videoId);
    expect(job.name).toBe(VIDEO_JOBS.PROCESS);
    expect(job.data).toEqual({ videoId });
    expect(job.opts).toMatchObject({
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: true,
      removeOnFail: 1000,
    });
  });

  it('should keep a single job when the same video is enqueued twice', async () => {
    const videoId = randomUUID();

    await producer.enqueueProcess(videoId);
    await producer.enqueueProcess(videoId);

    expect(await queue.getJobs()).toHaveLength(1);
  });

  it('should enqueue cleanup-video with a cleanup-<id> job id', async () => {
    const videoId = randomUUID();

    await producer.enqueueCleanup(videoId);

    const job = await queue.getJob(`cleanup-${videoId}`);
    expect(job?.name).toBe(VIDEO_JOBS.CLEANUP);
    expect(job?.data).toEqual({ videoId });
  });

  it('should replace a failed job with a new waiting one under the same id', async () => {
    const videoId = randomUUID();
    await producer.enqueueProcess(videoId);
    await failJob(videoId);
    expect(await (await queue.getJob(videoId))?.getState()).toBe('failed');

    const added = await producer.requeue(VIDEO_JOBS.PROCESS, videoId, {
      videoId,
    });

    expect(added).toBe(true);
    const job = await queue.getJob(videoId);
    expect(await job?.getState()).toBe('waiting');
    expect(job?.attemptsMade).toBe(0);
    expect(await queue.getJobCounts('failed', 'waiting')).toEqual({
      failed: 0,
      waiting: 1,
    });
  });

  it('should leave a pending job untouched and return false', async () => {
    const videoId = randomUUID();
    await producer.enqueueProcess(videoId);
    const before = await queue.getJob(videoId);

    const added = await producer.requeue(VIDEO_JOBS.PROCESS, videoId, {
      videoId,
    });

    expect(added).toBe(false);
    const after = await queue.getJob(videoId);
    expect(after?.timestamp).toBe(before?.timestamp);
    expect(await queue.getJobs()).toHaveLength(1);
  });

  it('should add the job when none exists under that id', async () => {
    const videoId = randomUUID();

    const added = await producer.requeue(
      VIDEO_JOBS.CLEANUP,
      `cleanup-${videoId}`,
      { videoId },
    );

    expect(added).toBe(true);
    expect(await queue.getJob(`cleanup-${videoId}`)).toBeDefined();
  });
});
