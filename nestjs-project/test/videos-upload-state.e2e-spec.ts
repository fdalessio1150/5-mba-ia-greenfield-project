import { INestApplication } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import type { Queue } from 'bullmq';
import { randomBytes } from 'crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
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

interface UploadStateBody {
  public_id: string;
  status: string;
  part_size: number;
  part_count: number;
  uploaded_parts: { part_number: number; size: number }[];
  missing_parts: { part_number: number; url: string }[];
  url_expires_at: string;
  statusCode?: number;
  error?: string;
  message?: string;
}

interface CreatedVideo {
  public_id: string;
  parts: { part_number: number; url: string }[];
}

describe('GET /videos/:public_id/upload (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let throttlerStorage: ThrottlerStorageService;
  let queue: Queue;
  let owner: LoggedInUser;
  let other: LoggedInUser;
  const previousPartSize = process.env.VIDEO_PART_SIZE_BYTES;

  beforeAll(async () => {
    // 5 MiB parts (the S3 minimum) so real uploads stay small.
    process.env.VIDEO_PART_SIZE_BYTES = String(PART_SIZE);
    app = await createE2eApp();
    dataSource = app.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    throttlerStorage = app.get<ThrottlerStorageService>(ThrottlerStorage);
    queue = app.get<Queue>(getQueueToken(VIDEOS_QUEUE));
  });

  afterAll(async () => {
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
        title: 'Retomável',
        size_bytes: VIDEO_SIZE,
        content_type: 'video/mp4',
      })
      .expect(201);
    return res.body as CreatedVideo;
  }

  function getUploadState(publicId: string, token?: string) {
    const req = request(app.getHttpServer()).get(`/videos/${publicId}/upload`);
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req;
  }

  function body(res: request.Response): UploadStateBody {
    return res.body as UploadStateBody;
  }

  it('lista-enviadas-e-reemite-faltantes', async () => {
    const video = await createVideo();
    for (const part of video.parts.slice(0, 2)) {
      expect((await putPart(part.url, randomBytes(PART_SIZE))).status).toBe(
        200,
      );
    }

    const res = await getUploadState(video.public_id, owner.accessToken).expect(
      200,
    );

    expect(body(res)).toMatchObject({
      status: 'draft',
      part_size: PART_SIZE,
      part_count: 3,
      uploaded_parts: [
        { part_number: 1, size: PART_SIZE },
        { part_number: 2, size: PART_SIZE },
      ],
    });
    expect(body(res).missing_parts).toHaveLength(1);
    const [missing] = body(res).missing_parts;
    expect(missing.part_number).toBe(3);

    expect((await putPart(missing.url, randomBytes(2 * MIB))).status).toBe(200);

    const after = await getUploadState(
      video.public_id,
      owner.accessToken,
    ).expect(200);
    expect(body(after).uploaded_parts.map((p) => p.part_number)).toEqual([
      1, 2, 3,
    ]);
    expect(body(after).missing_parts).toEqual([]);
  });

  it('parte-com-tamanho-errado-conta-como-faltante', async () => {
    const video = await createVideo();
    expect(
      (await putPart(video.parts[0].url, randomBytes(1 * MIB))).status,
    ).toBe(200);

    const res = await getUploadState(video.public_id, owner.accessToken).expect(
      200,
    );

    expect(body(res).uploaded_parts).toEqual([]);
    expect(body(res).missing_parts.map((p) => p.part_number)).toEqual([
      1, 2, 3,
    ]);
  });

  it('outro-canal-e-inexistente-respondem-igual', async () => {
    const video = await createVideo();

    const foreign = await getUploadState(
      video.public_id,
      other.accessToken,
    ).expect(404);
    const unknown = await getUploadState(
      'AAAAAAAAAAA',
      owner.accessToken,
    ).expect(404);

    expect(body(foreign)).toEqual({
      statusCode: 404,
      error: 'VIDEO_NOT_FOUND',
      message: 'Video not found',
    });
    expect(body(unknown)).toEqual(body(foreign));

    await getUploadState(video.public_id).expect(401);
  });

  it('fora-de-draft-retorna-409', async () => {
    const video = await createVideo();
    await videoRepository.update(
      { public_id: video.public_id },
      { status: 'processing' },
    );

    const res = await getUploadState(video.public_id, owner.accessToken).expect(
      409,
    );

    expect(body(res).error).toBe('UPLOAD_NOT_IN_PROGRESS');
  });

  it('limite-de-60-por-minuto', async () => {
    const video = await createVideo();

    for (let call = 1; call <= 60; call++) {
      const res = await getUploadState(video.public_id, owner.accessToken);
      expect({ call, status: res.status }).toEqual({ call, status: 200 });
    }

    await getUploadState(video.public_id, owner.accessToken).expect(429);
  });
});
