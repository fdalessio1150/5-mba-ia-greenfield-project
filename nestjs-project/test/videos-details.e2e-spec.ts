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
import { READY_VIDEO_METADATA, seedReadyVideo } from './support/videos';

interface DetailsBody {
  thumbnail_url: string;
  channel: { nickname: string; name: string };
  created_at: string;
  error?: string;
  [key: string]: unknown;
}

describe('GET /videos/:public_id (e2e)', () => {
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

  function getDetails(publicId: string, accessToken?: string): request.Test {
    const req = request(app.getHttpServer()).get(`/videos/${publicId}`);
    return accessToken
      ? req.set('Authorization', `Bearer ${accessToken}`)
      : req;
  }

  function body(res: request.Response): DetailsBody {
    return res.body as DetailsBody;
  }

  it('video-pronto-e-publico', async () => {
    const video = await seedReadyVideo(app, owner, 'Meu vídeo');
    const [channel] = await dataSource.query<
      { nickname: string; name: string }[]
    >('SELECT nickname, name FROM channels WHERE id = $1', [owner.channelId]);

    const res = await getDetails(video.publicId).expect(200);

    expect(body(res)).toMatchObject({
      public_id: video.publicId,
      title: 'Meu vídeo',
      status: 'ready',
      ...READY_VIDEO_METADATA,
      size_bytes: video.original.length,
      channel: { nickname: channel.nickname, name: channel.name },
    });
    expect(body(res).thumbnail_url).toMatch(
      new RegExp(`/thumbnails/${video.thumbnailKey}$`),
    );
    expect(new Date(body(res).created_at).toISOString()).toBe(
      body(res).created_at,
    );
    for (const internal of [
      'id',
      'storage_key',
      'thumbnail_key',
      'upload_id',
      'channel_id',
    ]) {
      expect(body(res)).not.toHaveProperty(internal);
    }
  });

  it('thumbnail-acessivel-sem-autenticacao', async () => {
    const video = await seedReadyVideo(app, owner);
    const details = await getDetails(video.publicId).expect(200);

    const thumbnail = await fetch(body(details).thumbnail_url);

    expect(thumbnail.status).toBe(200);
    expect(thumbnail.headers.get('content-type')).toBe('image/jpeg');
    const bytes = Buffer.from(await thumbnail.arrayBuffer());
    expect(bytes.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  });

  it('nao-pronto-e-404-ate-para-o-dono', async () => {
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

    const anonymous = await getDetails(publicId).expect(404);
    expect(body(anonymous).error).toBe('VIDEO_NOT_FOUND');
    const asOwner = await getDetails(publicId, owner.accessToken).expect(404);
    expect(body(asOwner).error).toBe('VIDEO_NOT_FOUND');

    const deleted = await seedReadyVideo(app, owner);
    await videoRepository.softDelete({ id: deleted.id });
    const res = await getDetails(deleted.publicId).expect(404);
    expect(body(res).error).toBe('VIDEO_NOT_FOUND');
  });
});
