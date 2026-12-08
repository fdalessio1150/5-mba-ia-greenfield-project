import { INestApplication } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { cleanAllTables } from '../src/test/create-test-data-source';
import {
  cleanupJobId,
  VIDEO_JOBS,
  VIDEOS_QUEUE,
} from '../src/video-jobs/video-jobs.constants';
import { Video } from '../src/videos/entities/video.entity';
import {
  cleanupVideoStorage,
  createE2eApp,
  type LoggedInUser,
  registerConfirmAndLogin,
} from './support/e2e-app';
import { seedReadyVideo } from './support/videos';

describe('DELETE /videos/:public_id (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let throttlerStorage: ThrottlerStorageService;
  let queue: Queue;
  let owner: LoggedInUser;
  let other: LoggedInUser;

  beforeAll(async () => {
    app = await createE2eApp();
    dataSource = app.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    throttlerStorage = app.get<ThrottlerStorageService>(ThrottlerStorage);
    queue = app.get<Queue>(getQueueToken(VIDEOS_QUEUE));
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
    await queue.obliterate({ force: true });
    owner = await registerConfirmAndLogin(app, 'owner@example.com');
    other = await registerConfirmAndLogin(app, 'other@example.com');
  });

  afterEach(async () => {
    // The worker does not run in this process: storage is cleaned here.
    await cleanupVideoStorage(app, [owner.channelId, other.channelId]);
  });

  function deleteVideo(publicId: string, accessToken?: string): request.Test {
    const req = request(app.getHttpServer()).delete(`/videos/${publicId}`);
    return accessToken
      ? req.set('Authorization', `Bearer ${accessToken}`)
      : req;
  }

  function errorOf(res: request.Response): string {
    return (res.body as { error: string }).error;
  }

  it('exclui-e-enfileira-limpeza', async () => {
    const video = await seedReadyVideo(app, owner);

    const res = await deleteVideo(video.publicId, owner.accessToken).expect(
      204,
    );

    expect(res.text).toBe('');
    const row = await videoRepository.findOneOrFail({
      where: { id: video.id },
      withDeleted: true,
    });
    expect(row.deleted_at).toBeInstanceOf(Date);
    const job = await queue.getJob(cleanupJobId(video.id));
    expect(job?.name).toBe(VIDEO_JOBS.CLEANUP);
    expect(job?.data).toEqual({ videoId: video.id });
  });

  it('video-some-de-todas-as-rotas', async () => {
    const video = await seedReadyVideo(app, owner);
    await deleteVideo(video.publicId, owner.accessToken).expect(204);
    const server = app.getHttpServer();
    const auth = `Bearer ${owner.accessToken}`;

    const responses = {
      details: await request(server).get(`/videos/${video.publicId}`),
      stream: await request(server).get(`/videos/${video.publicId}/stream`),
      download: await request(server)
        .get(`/videos/${video.publicId}/download`)
        .set('Authorization', auth),
      status: await request(server)
        .get(`/videos/${video.publicId}/status`)
        .set('Authorization', auth),
      deleteAgain: await deleteVideo(video.publicId, owner.accessToken),
    };

    for (const [route, res] of Object.entries(responses)) {
      expect({ route, status: res.status, error: errorOf(res) }).toEqual({
        route,
        status: 404,
        error: 'VIDEO_NOT_FOUND',
      });
    }
  });

  it('outro-canal-nao-exclui', async () => {
    const video = await seedReadyVideo(app, owner);

    const res = await deleteVideo(video.publicId, other.accessToken).expect(
      404,
    );

    expect(errorOf(res)).toBe('VIDEO_NOT_FOUND');
    const row = await videoRepository.findOneByOrFail({ id: video.id });
    expect(row.deleted_at).toBeNull();
    expect(await queue.getJob(cleanupJobId(video.id))).toBeUndefined();
    await request(app.getHttpServer())
      .get(`/videos/${video.publicId}`)
      .expect(200);
    await deleteVideo(video.publicId).expect(401);
  });
});
