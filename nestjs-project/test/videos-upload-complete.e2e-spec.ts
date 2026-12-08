import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import type { Queue } from 'bullmq';
import { randomBytes } from 'crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { putPart } from '../src/test/storage';
import { VIDEOS_QUEUE } from '../src/video-jobs/video-jobs.constants';
import { Video } from '../src/videos/entities/video.entity';
import {
  cleanupVideoStorage,
  createE2eApp,
  type LoggedInUser,
  registerConfirmAndLogin,
} from './support/e2e-app';

const MIB = 1024 * 1024;
const PART_SIZE = 5 * MIB;
// 12 MiB → 3 parts: 5 MiB, 5 MiB, 2 MiB.
const VIDEO_SIZE = 12 * MIB;
const PART_BYTES = [PART_SIZE, PART_SIZE, 2 * MIB];

interface CompleteBody {
  public_id: string;
  status: string;
  error?: string;
  message?: string;
}

interface CreatedVideo {
  public_id: string;
  parts: { part_number: number; url: string }[];
}

describe('POST /videos/:public_id/upload/complete (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let throttlerStorage: ThrottlerStorageService;
  let queue: Queue;
  let storage: StorageService;
  let owner: LoggedInUser;
  let other: LoggedInUser;
  const previousPartSize = process.env.VIDEO_PART_SIZE_BYTES;

  beforeAll(async () => {
    process.env.VIDEO_PART_SIZE_BYTES = String(PART_SIZE);
    app = await createE2eApp();
    dataSource = app.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    throttlerStorage = app.get<ThrottlerStorageService>(ThrottlerStorage);
    queue = app.get<Queue>(getQueueToken(VIDEOS_QUEUE));
    storage = app.get(StorageService);
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await app.close();
    process.env.VIDEO_PART_SIZE_BYTES = previousPartSize;
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
    await queue.obliterate({ force: true });
    owner = await registerConfirmAndLogin(app, 'owner@example.com');
    other = await registerConfirmAndLogin(app, 'other@example.com');
  });

  afterEach(async () => {
    await cleanupVideoStorage(app, [owner.channelId, other.channelId]);
  });

  async function createVideo(): Promise<CreatedVideo> {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({
        title: 'Completo',
        size_bytes: VIDEO_SIZE,
        content_type: 'video/mp4',
      })
      .expect(201);
    return res.body as CreatedVideo;
  }

  async function uploadParts(
    video: CreatedVideo,
    partNumbers: number[],
  ): Promise<void> {
    for (const partNumber of partNumbers) {
      const res = await putPart(
        video.parts[partNumber - 1].url,
        randomBytes(PART_BYTES[partNumber - 1]),
      );
      expect(res.status).toBe(200);
    }
  }

  function complete(publicId: string, token?: string) {
    const req = request(app.getHttpServer()).post(
      `/videos/${publicId}/upload/complete`,
    );
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req;
  }

  function body(res: request.Response): CompleteBody {
    return res.body as CompleteBody;
  }

  async function row(publicId: string): Promise<Video> {
    return videoRepository.findOneByOrFail({ public_id: publicId });
  }

  it('completa-upload-e-enfileira-processamento', async () => {
    const video = await createVideo();
    await uploadParts(video, [1, 2, 3]);
    const before = await row(video.public_id);

    const res = await complete(video.public_id, owner.accessToken).expect(202);

    expect(body(res)).toEqual({
      public_id: video.public_id,
      status: 'processing',
    });
    const after = await row(video.public_id);
    expect(after.status).toBe('processing');
    expect(after.upload_id).toBeNull();
    expect(after.status_changed_at.getTime()).toBeGreaterThan(
      before.status_changed_at.getTime(),
    );
    expect(
      await storage.headObject(
        storage.videosBucket,
        `${owner.channelId}/${after.id}/original`,
      ),
    ).toBe(VIDEO_SIZE);
    const jobs = await queue.getJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      id: after.id,
      name: 'process-video',
      data: { videoId: after.id },
    });
  });

  it('parte-faltante-retorna-409-e-permite-retomar', async () => {
    const video = await createVideo();
    await uploadParts(video, [1, 3]);

    const res = await complete(video.public_id, owner.accessToken).expect(409);

    expect(body(res).error).toBe('UPLOAD_INCOMPLETE');
    expect(body(res).message).toContain('2');
    const stillDraft = await row(video.public_id);
    expect(stillDraft.status).toBe('draft');
    expect(stillDraft.upload_id).not.toBeNull();
    expect(await queue.getJobs()).toHaveLength(0);

    const state = await request(app.getHttpServer())
      .get(`/videos/${video.public_id}/upload`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    const [missing] = (
      state.body as { missing_parts: { part_number: number; url: string }[] }
    ).missing_parts;
    expect(missing.part_number).toBe(2);
    expect((await putPart(missing.url, randomBytes(PART_SIZE))).status).toBe(
      200,
    );

    const retry = await complete(video.public_id, owner.accessToken).expect(
      202,
    );
    expect(body(retry).status).toBe('processing');
  });

  it('repeticao-e-idempotente', async () => {
    const video = await createVideo();
    await uploadParts(video, [1, 2, 3]);
    await complete(video.public_id, owner.accessToken).expect(202);
    const { id } = await row(video.public_id);

    const again = await complete(video.public_id, owner.accessToken).expect(
      202,
    );
    expect(body(again).status).toBe('processing');
    expect((await queue.getJobs()).map((job) => job.id)).toEqual([id]);

    await (await queue.getJob(id))?.remove();
    await complete(video.public_id, owner.accessToken).expect(202);
    const restored = await queue.getJobs();
    expect(restored).toHaveLength(1);
    expect(restored[0]).toMatchObject({ id, name: 'process-video' });

    await videoRepository.update({ id }, { status: 'ready' });
    await queue.obliterate({ force: true });
    const ready = await complete(video.public_id, owner.accessToken).expect(
      202,
    );
    expect(body(ready).status).toBe('ready');
    expect(await queue.getJobs()).toHaveLength(0);
  });

  it('video-em-error-retorna-409', async () => {
    const video = await createVideo();
    await videoRepository.update(
      { public_id: video.public_id },
      { status: 'error', error_reason: 'UNSUPPORTED_FORMAT' },
    );

    const res = await complete(video.public_id, owner.accessToken).expect(409);

    expect(body(res).error).toBe('UPLOAD_NOT_IN_PROGRESS');
  });

  it('outro-canal-retorna-404', async () => {
    const video = await createVideo();
    await uploadParts(video, [1, 2, 3]);

    const res = await complete(video.public_id, other.accessToken).expect(404);

    expect(body(res).error).toBe('VIDEO_NOT_FOUND');
    expect((await row(video.public_id)).status).toBe('draft');
    expect(await queue.getJobs()).toHaveLength(0);
    await complete(video.public_id).expect(401);
  });

  it('chamadas-simultaneas-geram-um-job', async () => {
    const video = await createVideo();
    await uploadParts(video, [1, 2, 3]);

    const responses = await Promise.all([
      complete(video.public_id, owner.accessToken),
      complete(video.public_id, owner.accessToken),
    ]);

    expect(responses.map((res) => res.status)).toEqual([202, 202]);
    const final = await row(video.public_id);
    expect(final.status).toBe('processing');
    const jobs = await queue.getJobs();
    expect(jobs.map((job) => job.id)).toEqual([final.id]);
  });
});
