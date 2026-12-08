import { INestApplication } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { VIDEOS_QUEUE } from '../src/video-jobs/video-jobs.constants';
import { Video } from '../src/videos/entities/video.entity';
import {
  cleanupVideoStorage,
  createE2eApp,
  type LoggedInUser,
  registerConfirmAndLogin,
} from './support/e2e-app';

interface StatusBody {
  public_id?: string;
  status?: string;
  error_reason?: string | null;
  error?: string;
}

describe('GET /videos/:public_id/status (e2e)', () => {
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
    await cleanupVideoStorage(app, [owner.channelId, other.channelId]);
  });

  async function createVideo(): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({
        title: 'Acompanhado',
        size_bytes: 1024,
        content_type: 'video/mp4',
      })
      .expect(201);
    return (res.body as { public_id: string }).public_id;
  }

  function getStatus(publicId: string, accessToken?: string): request.Test {
    const req = request(app.getHttpServer()).get(`/videos/${publicId}/status`);
    return accessToken
      ? req.set('Authorization', `Bearer ${accessToken}`)
      : req;
  }

  function body(res: request.Response): StatusBody {
    return res.body as StatusBody;
  }

  it('rascunho-recem-criado', async () => {
    const publicId = await createVideo();

    const res = await getStatus(publicId, owner.accessToken).expect(200);

    expect(res.body).toEqual({
      public_id: publicId,
      status: 'draft',
      error_reason: null,
    });
  });

  it('erro-mostra-o-motivo', async () => {
    const publicId = await createVideo();
    await videoRepository.update(
      { public_id: publicId },
      { status: 'error', error_reason: 'UNSUPPORTED_FORMAT' },
    );

    const res = await getStatus(publicId, owner.accessToken).expect(200);

    expect(body(res)).toMatchObject({
      status: 'error',
      error_reason: 'UNSUPPORTED_FORMAT',
    });
  });

  it('acesso-negado-sem-revelar-existencia', async () => {
    const publicId = await createVideo();

    const otherChannel = await getStatus(publicId, other.accessToken).expect(
      404,
    );
    expect(body(otherChannel).error).toBe('VIDEO_NOT_FOUND');

    await videoRepository.update(
      { public_id: publicId },
      { deleted_at: new Date() },
    );
    const deleted = await getStatus(publicId, owner.accessToken).expect(404);
    expect(body(deleted).error).toBe('VIDEO_NOT_FOUND');

    await getStatus(publicId).expect(401);
  });

  it('limite-de-60-por-minuto', async () => {
    const publicId = await createVideo();

    for (let call = 1; call <= 60; call++) {
      const res = await getStatus(publicId, owner.accessToken);
      expect({ call, status: res.status }).toEqual({ call, status: 200 });
    }

    await getStatus(publicId, owner.accessToken).expect(429);
  });
});
