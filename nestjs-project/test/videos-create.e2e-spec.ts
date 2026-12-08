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

interface CreateVideoBody {
  public_id: string;
  status: string;
  part_size: number;
  part_count: number;
  parts: { part_number: number; url: string }[];
  url_expires_at: string;
  error?: string;
  message?: string | string[];
}

function body(res: request.Response): CreateVideoBody {
  return res.body as CreateVideoBody;
}

const VALID_BODY = {
  title: 'Meu vídeo',
  size_bytes: 150_000_000,
  content_type: 'video/mp4',
};

describe('POST /videos (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let throttlerStorage: ThrottlerStorageService;
  let queue: Queue;
  let owner: LoggedInUser;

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
    owner = await registerConfirmAndLogin(app, 'uploader@example.com');
  });

  afterEach(async () => {
    await cleanupVideoStorage(app, [owner.channelId]);
  });

  function createVideo(payload: object, token?: string) {
    const req = request(app.getHttpServer()).post('/videos');
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send(payload);
  }

  it('cria-rascunho-e-devolve-urls-das-partes', async () => {
    const requestedAt = Date.now();

    const res = await createVideo(VALID_BODY, owner.accessToken).expect(201);

    const created = body(res);
    expect(created.public_id).toMatch(/^[A-Za-z0-9_-]{11}$/);
    expect(created.status).toBe('draft');
    expect(created.part_size).toBe(67_108_864);
    expect(created.part_count).toBe(3);
    expect(created.parts.map((p) => p.part_number)).toEqual([1, 2, 3]);
    const publicHost = new URL(process.env.STORAGE_PUBLIC_ENDPOINT!).host;
    for (const part of created.parts) {
      expect(new URL(part.url).host).toBe(publicHost);
    }
    const expiresIn = Date.parse(created.url_expires_at) - requestedAt;
    expect(expiresIn).toBeGreaterThanOrEqual(55 * 60 * 1000);
    expect(expiresIn).toBeLessThanOrEqual(65 * 60 * 1000);

    const row = await videoRepository.findOneByOrFail({
      public_id: created.public_id,
    });
    expect(row).toMatchObject({
      status: 'draft',
      title: 'Meu vídeo',
      declared_size: 150_000_000,
      channel_id: owner.channelId,
      storage_key: `${owner.channelId}/${row.id}/original`,
    });
    expect(row.upload_id).not.toBeNull();
  });

  it('rejeita-body-invalido', async () => {
    const tooBig = await createVideo(
      { ...VALID_BODY, size_bytes: 10_737_418_241 },
      owner.accessToken,
    ).expect(400);
    expect(body(tooBig).error).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(body(tooBig).message)).toContain('size_bytes');

    const badType = await createVideo(
      { ...VALID_BODY, content_type: 'video/quicktime' },
      owner.accessToken,
    ).expect(400);
    expect(body(badType).error).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(body(badType).message)).toContain('content_type');

    expect(await videoRepository.count()).toBe(0);
  });

  it('exige-autenticacao', async () => {
    await createVideo(VALID_BODY).expect(401);

    expect(await videoRepository.count()).toBe(0);
  });

  it('public-ids-unicos-e-sem-ids-internos', async () => {
    const first = await createVideo(VALID_BODY, owner.accessToken).expect(201);
    const second = await createVideo(VALID_BODY, owner.accessToken).expect(201);

    const ids = [body(first).public_id, body(second).public_id];
    for (const id of ids) {
      expect(id).toMatch(/^[A-Za-z0-9_-]{11}$/);
    }
    expect(ids[0]).not.toBe(ids[1]);

    const keys = Object.keys(first.body as object);
    for (const internal of ['id', 'upload_id', 'storage_key', 'channel_id']) {
      expect(keys).not.toContain(internal);
    }
  });
});
