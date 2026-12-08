import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { randomBytes, randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videoConfig from '../config/video.config';
import { StorageService } from '../storage/storage.service';
import { QueueModule } from '../queue/queue.module';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { cleanupTestPrefix, putPart } from '../test/storage';
import { User } from '../users/entities/user.entity';
import {
  cleanupJobId,
  VIDEO_JOBS,
  VIDEOS_QUEUE,
} from '../video-jobs/video-jobs.constants';
import { Video } from './entities/video.entity';
import { VideosModule } from './videos.module';
import { VideoNotFoundException } from './videos.errors';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const MIB = 1024 * 1024;
// The S3 minimum part size, so real multi-part uploads stay small.
const PART_SIZE = 5 * MIB;

describe('VideosService (integration, DB + MinIO)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let service: VideosService;
  let storage: StorageService;
  let queue: Queue;
  let user: User;
  let channel: Channel;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, videoConfig, queueConfig],
        }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        QueueModule,
        VideosModule,
      ],
    })
      .overrideProvider(videoConfig.KEY)
      .useValue({ ...videoConfig(), partSizeBytes: PART_SIZE })
      .compile();
    dataSource = module.get(DataSource);
    service = module.get(VideosService);
    storage = module.get(StorageService);
    queue = module.get<Queue>(getQueueToken(VIDEOS_QUEUE));
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
  });

  async function createOwner(): Promise<{ user: User; channel: Channel }> {
    const owner = await dataSource.getRepository(User).save({
      email: `uploader_${randomUUID()}@example.com`,
      password: 'hashed',
    });
    const ownedChannel = await dataSource.getRepository(Channel).save({
      name: 'Uploader',
      nickname: `up_${randomUUID().slice(0, 8)}`,
      user_id: owner.id,
    });
    return { user: owner, channel: ownedChannel };
  }

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    ({ user, channel } = await createOwner());
  });

  afterEach(async () => {
    const videos = await dataSource.getRepository(Video).find();
    for (const video of videos) {
      if (video.storage_key && video.upload_id) {
        await storage.abortMultipartUpload(video.storage_key, video.upload_id);
      }
    }
    await cleanupTestPrefix(storage, `${channel.id}/`);
  });

  it('should insert a draft row and open the multipart upload in storage', async () => {
    const result = await service.createUpload(user.id, {
      title: 'Integration video',
      size_bytes: 150_000_000,
      content_type: 'video/webm',
    });

    const row = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ public_id: result.public_id });
    expect(row).toMatchObject({
      channel_id: channel.id,
      title: 'Integration video',
      status: 'draft',
      content_type: 'video/webm',
      declared_size: 150_000_000,
      part_size: PART_SIZE,
      part_count: 29,
      storage_key: `${channel.id}/${row.id}/original`,
    });
    expect(row.upload_id).toEqual(expect.any(String));

    // ListParts only succeeds for an upload that exists in storage.
    await expect(
      storage.listParts(row.storage_key!, row.upload_id!),
    ).resolves.toEqual([]);
  });

  it('should return part URLs that storage accepts', async () => {
    const result = await service.createUpload(user.id, {
      title: 'Integration video',
      size_bytes: 1024,
      content_type: 'video/mp4',
    });

    const response = await putPart(result.parts[0].url, randomBytes(1024));

    expect(response.status).toBe(200);
    const row = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ public_id: result.public_id });
    const parts = await storage.listParts(row.storage_key!, row.upload_id!);
    expect(parts.map((p) => p.partNumber)).toEqual([1]);
  });

  describe('getUploadState', () => {
    it('should report the uploaded parts and re-sign only the missing one', async () => {
      const created = await service.createUpload(user.id, {
        title: 'Resumable',
        size_bytes: 12 * MIB,
        content_type: 'video/mp4',
      });
      expect(created.part_count).toBe(3);
      for (const part of created.parts.slice(0, 2)) {
        const response = await putPart(part.url, randomBytes(PART_SIZE));
        expect(response.status).toBe(200);
      }

      const state = await service.getUploadState(user.id, created.public_id);

      expect(state.uploaded_parts).toEqual([
        { part_number: 1, size: PART_SIZE },
        { part_number: 2, size: PART_SIZE },
      ]);
      expect(state.missing_parts.map((p) => p.part_number)).toEqual([3]);
      const resend = await putPart(
        state.missing_parts[0].url,
        randomBytes(2 * MIB),
      );
      expect(resend.status).toBe(200);
    });

    it("should not find another channel's video", async () => {
      const created = await service.createUpload(user.id, {
        title: 'Private draft',
        size_bytes: 1024,
        content_type: 'video/mp4',
      });
      const other = await createOwner();

      await expect(
        service.getUploadState(other.user.id, created.public_id),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      await expect(
        service.findOwned(other.user.id, created.public_id),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      await cleanupTestPrefix(storage, `${other.channel.id}/`);
    });
  });

  /** A row as the worker leaves it (objects in storage only when a test puts them). */
  async function saveVideo(overrides: Partial<Video> = {}): Promise<Video> {
    const id = randomUUID();
    const repository = dataSource.getRepository(Video);
    return repository.save(
      repository.create({
        id,
        public_id: randomBytes(8).toString('base64url'),
        channel_id: channel.id,
        title: 'Public video',
        status: 'ready',
        content_type: 'video/mp4',
        declared_size: 2048,
        part_size: PART_SIZE,
        part_count: 1,
        storage_key: `${channel.id}/${id}/original`,
        thumbnail_key: `${channel.id}/${id}/thumbnail.jpg`,
        duration_seconds: 12.5,
        width: 1280,
        height: 720,
        video_codec: 'h264',
        audio_codec: null,
        container_format: 'mov,mp4,m4a,3gp,3g2,mj2',
        size_bytes: 2048,
        frame_rate: 29.97,
        bitrate: 1310,
        ...overrides,
      }),
    );
  }

  describe('getPublicDetails', () => {
    it('should return the metadata, thumbnail URL and channel of a ready video', async () => {
      const video = await saveVideo();

      const details = await service.getPublicDetails(video.public_id);

      expect(details).toEqual({
        public_id: video.public_id,
        title: 'Public video',
        status: 'ready',
        duration_seconds: 12.5,
        width: 1280,
        height: 720,
        video_codec: 'h264',
        audio_codec: null,
        container_format: 'mov,mp4,m4a,3gp,3g2,mj2',
        size_bytes: 2048,
        frame_rate: 29.97,
        bitrate: 1310,
        thumbnail_url: storage.publicObjectUrl(
          storage.thumbnailsBucket,
          video.thumbnail_key!,
        ),
        channel: { nickname: channel.nickname, name: channel.name },
        created_at: video.created_at.toISOString(),
      });
    });

    it.each(['draft', 'processing', 'error'] as const)(
      'should not find a %s video',
      async (status) => {
        const video = await saveVideo({ status });

        await expect(
          service.getPublicDetails(video.public_id),
        ).rejects.toBeInstanceOf(VideoNotFoundException);
      },
    );

    it('should not find a deleted ready video', async () => {
      const video = await saveVideo();
      await dataSource.getRepository(Video).softDelete({ id: video.id });

      await expect(service.findReady(video.public_id)).rejects.toBeInstanceOf(
        VideoNotFoundException,
      );
    });
  });

  describe('getStreamUrl', () => {
    it('should sign a public URL that storage serves by Range', async () => {
      const video = await saveVideo();
      const original = randomBytes(4096);
      await storage.putObject(
        storage.videosBucket,
        video.storage_key!,
        original,
        'video/mp4',
      );

      const url = await service.getStreamUrl(video.public_id);

      expect(url).toContain('X-Amz-Expires=14400');
      const response = await fetch(url, { headers: { Range: 'bytes=0-99' } });
      expect(response.status).toBe(206);
      expect(response.headers.get('content-range')).toBe('bytes 0-99/4096');
      const bytes = Buffer.from(await response.arrayBuffer());
      expect(bytes).toEqual(original.subarray(0, 100));
    });

    it('should not sign a video that is not ready', async () => {
      const video = await saveVideo({ status: 'processing' });

      await expect(
        service.getStreamUrl(video.public_id),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });

  describe('getDownloadUrl', () => {
    it('should sign an attachment URL named after the public id and format', async () => {
      const video = await saveVideo({ content_type: 'video/webm' });
      const original = randomBytes(2048);
      await storage.putObject(
        storage.videosBucket,
        video.storage_key!,
        original,
        'video/webm',
      );

      const url = await service.getDownloadUrl(video.public_id);

      expect(url).toContain('X-Amz-Expires=900');
      const response = await fetch(url);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-disposition')).toBe(
        `attachment; filename="${video.public_id}.webm"`,
      );
      expect(Buffer.from(await response.arrayBuffer())).toEqual(original);
    });

    it('should not sign a video that is not ready', async () => {
      const video = await saveVideo({ status: 'error' });

      await expect(
        service.getDownloadUrl(video.public_id),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });

  describe('delete', () => {
    it('should soft-delete the video and enqueue its cleanup', async () => {
      const video = await saveVideo();

      await service.delete(user.id, video.public_id);

      const row = await dataSource
        .getRepository(Video)
        .findOneOrFail({ where: { id: video.id }, withDeleted: true });
      expect(row.deleted_at).toBeInstanceOf(Date);
      const job = await queue.getJob(cleanupJobId(video.id));
      expect(job?.name).toBe(VIDEO_JOBS.CLEANUP);
      expect(job?.data).toEqual({ videoId: video.id });
    });

    it("should not delete another channel's video", async () => {
      const video = await saveVideo();
      const other = await createOwner();

      await expect(
        service.delete(other.user.id, video.public_id),
      ).rejects.toBeInstanceOf(VideoNotFoundException);

      const row = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ id: video.id });
      expect(row.deleted_at).toBeNull();
      expect(await queue.getJobs()).toHaveLength(0);
      await cleanupTestPrefix(storage, `${other.channel.id}/`);
    });
  });

  describe('getStatus', () => {
    it('should report the error reason of a failed video', async () => {
      const created = await service.createUpload(user.id, {
        title: 'Failed upload',
        size_bytes: 1024,
        content_type: 'video/mp4',
      });
      await dataSource
        .getRepository(Video)
        .update(
          { public_id: created.public_id },
          { status: 'error', error_reason: 'UNSUPPORTED_FORMAT' },
        );

      await expect(
        service.getStatus(user.id, created.public_id),
      ).resolves.toEqual({
        public_id: created.public_id,
        status: 'error',
        error_reason: 'UNSUPPORTED_FORMAT',
      });
    });

    it("should not find another channel's video", async () => {
      const created = await service.createUpload(user.id, {
        title: 'Private draft',
        size_bytes: 1024,
        content_type: 'video/mp4',
      });
      const other = await createOwner();

      await expect(
        service.getStatus(other.user.id, created.public_id),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      await cleanupTestPrefix(storage, `${other.channel.id}/`);
    });

    it('should not find a deleted video', async () => {
      const created = await service.createUpload(user.id, {
        title: 'Deleted draft',
        size_bytes: 1024,
        content_type: 'video/mp4',
      });
      const row = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ public_id: created.public_id });
      // afterEach only sees live rows: close this upload before hiding it.
      await storage.abortMultipartUpload(row.storage_key!, row.upload_id!);
      await dataSource.getRepository(Video).softDelete({ id: row.id });

      await expect(
        service.getStatus(user.id, created.public_id),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });
  });

  describe('completeUpload', () => {
    it('should assemble a real 2-part upload, move to processing and enqueue', async () => {
      const declaredSize = PART_SIZE + 1000;
      const created = await service.createUpload(user.id, {
        title: 'Two parts',
        size_bytes: declaredSize,
        content_type: 'video/mp4',
      });
      expect(created.part_count).toBe(2);
      await putPart(created.parts[0].url, randomBytes(PART_SIZE));
      await putPart(created.parts[1].url, randomBytes(1000));

      const result = await service.completeUpload(user.id, created.public_id);

      expect(result).toEqual({
        public_id: created.public_id,
        status: 'processing',
      });
      const row = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ public_id: created.public_id });
      expect(row.status).toBe('processing');
      expect(row.upload_id).toBeNull();
      expect(
        await storage.headObject(storage.videosBucket, row.storage_key!),
      ).toBe(declaredSize);
      const jobs = await queue.getJobs();
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({
        id: row.id,
        name: 'process-video',
        data: { videoId: row.id },
      });
    });
  });
});
