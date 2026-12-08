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

describe('GET /videos/:public_id/stream (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let throttlerStorage: ThrottlerStorageService;
  let owner: LoggedInUser;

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
  });

  afterEach(async () => {
    await cleanupVideoStorage(app, [owner.channelId]);
  });

  /** Supertest does not follow redirects, so the 302 itself is inspected. */
  function stream(publicId: string): request.Test {
    return request(app.getHttpServer()).get(`/videos/${publicId}/stream`);
  }

  it('redireciona-para-url-assinada-publica', async () => {
    const video = await seedReadyVideo(app, owner);

    const res = await stream(video.publicId).expect(302);

    const location = new URL(res.headers.location);
    const publicEndpoint = new URL(
      process.env.STORAGE_PUBLIC_ENDPOINT ?? 'http://minio:9000',
    );
    expect(location.host).toBe(publicEndpoint.host);
    expect(location.pathname).toBe(
      `/videos/${owner.channelId}/${video.id}/original`,
    );
    expect(location.searchParams.get('X-Amz-Signature')).toBeTruthy();
    expect(location.searchParams.get('X-Amz-Expires')).toBe('14400');
  });

  it('storage-atende-range-com-206', async () => {
    const video = await seedReadyVideo(app, owner);
    const res = await stream(video.publicId).expect(302);

    const ranged = await fetch(res.headers.location, {
      headers: { Range: 'bytes=0-1023' },
    });

    expect(ranged.status).toBe(206);
    expect(ranged.headers.get('content-range')).toBe(
      `bytes 0-1023/${video.original.length}`,
    );
    const bytes = Buffer.from(await ranged.arrayBuffer());
    expect(bytes).toEqual(video.original.subarray(0, 1024));
  });

  it('nao-pronto-e-404', async () => {
    for (const status of ['draft', 'processing', 'error'] as const) {
      const video = await seedReadyVideo(app, owner, `Vídeo ${status}`);
      await videoRepository.update({ id: video.id }, { status });

      const res = await stream(video.publicId).expect(404);

      expect({ status, error: (res.body as { error: string }).error }).toEqual({
        status,
        error: 'VIDEO_NOT_FOUND',
      });
    }

    const unknown = await stream('AAAAAAAAAAA').expect(404);
    expect((unknown.body as { error: string }).error).toBe('VIDEO_NOT_FOUND');
  });

  it('sem-limite-de-taxa', async () => {
    const video = await seedReadyVideo(app, owner);

    for (let call = 1; call <= 15; call++) {
      const res = await stream(video.publicId);
      expect({ call, status: res.status }).toEqual({ call, status: 302 });
    }
  });
});
