import { INestApplication } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video } from '../src/videos/entities/video.entity';
import {
  cleanupVideoStorage,
  createE2eApp,
  type LoggedInUser,
  registerConfirmAndLogin,
} from './support/e2e-app';
import { seedReadyVideo } from './support/videos';

describe('GET /videos/:public_id/download (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let throttlerStorage: ThrottlerStorageService;
  let owner: LoggedInUser;
  let other: LoggedInUser;

  beforeAll(async () => {
    app = await createE2eApp();
    dataSource = app.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    throttlerStorage = app.get<ThrottlerStorageService>(ThrottlerStorage);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
    owner = await registerConfirmAndLogin(app, 'owner@example.com');
    other = await registerConfirmAndLogin(app, 'other@example.com');
  });

  afterEach(async () => {
    await cleanupVideoStorage(app, [owner.channelId, other.channelId]);
  });

  /** Supertest does not follow redirects, so the 302 itself is inspected. */
  function download(publicId: string, accessToken?: string): request.Test {
    const req = request(app.getHttpServer()).get(
      `/videos/${publicId}/download`,
    );
    return accessToken
      ? req.set('Authorization', `Bearer ${accessToken}`)
      : req;
  }

  it('usuario-logado-recebe-url-de-download', async () => {
    const video = await seedReadyVideo(app, owner);

    const res = await download(video.publicId, other.accessToken).expect(302);

    const location = new URL(res.headers.location);
    expect(location.searchParams.get('X-Amz-Expires')).toBe('900');
    const file = await fetch(location);
    expect(file.status).toBe(200);
    expect(file.headers.get('content-disposition')).toBe(
      `attachment; filename="${video.publicId}.mp4"`,
    );
    expect(Buffer.from(await file.arrayBuffer())).toEqual(video.original);
  });

  it('exige-autenticacao', async () => {
    const video = await seedReadyVideo(app, owner);

    await download(video.publicId).expect(401);
  });

  it('nao-pronto-e-404', async () => {
    const created = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({
        title: 'Processando',
        size_bytes: 1024,
        content_type: 'video/mp4',
      })
      .expect(201);
    const publicId = (created.body as { public_id: string }).public_id;
    await videoRepository.update(
      { public_id: publicId },
      { status: 'processing' },
    );

    const res = await download(publicId, owner.accessToken).expect(404);

    expect((res.body as { error: string }).error).toBe('VIDEO_NOT_FOUND');
  });
});
