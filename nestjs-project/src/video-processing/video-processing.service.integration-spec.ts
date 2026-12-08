import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { randomBytes, randomUUID } from 'crypto';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import videoConfig from '../config/video.config';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { generateSampleMp4 } from '../test/media-fixtures';
import { cleanupTestPrefix } from '../test/storage';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import {
  originalStorageKey,
  thumbnailStorageKey,
} from '../videos/video-storage-keys';
import { VideoProcessingModule } from './video-processing.module';
import { VideoProcessingService } from './video-processing.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideoProcessingService (integration, DB + MinIO + ffmpeg)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let service: VideoProcessingService;
  let sampleMp4: Buffer;
  let channel: Channel;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, videoConfig],
        }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        VideoProcessingModule,
      ],
    }).compile();
    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    storage = module.get(StorageService);
    service = module.get(VideoProcessingService);
    sampleMp4 = await generateSampleMp4();
  }, 60_000);

  afterAll(async () => {
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource.getRepository(User).save({
      email: `processor_${randomUUID()}@example.com`,
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: 'Processor',
      nickname: `proc_${randomUUID().slice(0, 8)}`,
      user_id: user.id,
    });
  });

  afterEach(async () => {
    await cleanupTestPrefix(storage, `${channel.id}/`);
  });

  /** A `processing` row whose original is already assembled in storage. */
  async function seedProcessingVideo(original: Buffer): Promise<Video> {
    const id = randomUUID();
    const storageKey = originalStorageKey(channel.id, id);
    await storage.putObject(
      storage.videosBucket,
      storageKey,
      original,
      'video/mp4',
    );
    return videoRepository.save(
      videoRepository.create({
        id,
        public_id: randomBytes(8).toString('base64url'),
        channel_id: channel.id,
        title: 'To process',
        status: 'processing',
        content_type: 'video/mp4',
        declared_size: original.length,
        part_size: 5 * 1024 * 1024,
        part_count: 1,
        storage_key: storageKey,
      }),
    );
  }

  it('should make a valid MP4 ready with its metadata and a public thumbnail', async () => {
    const video = await seedProcessingVideo(sampleMp4);

    await service.process(video.id);

    const row = await videoRepository.findOneByOrFail({ id: video.id });
    const thumbnailKey = thumbnailStorageKey(channel.id, video.id);
    expect(row.status).toBe('ready');
    expect(row.thumbnail_key).toBe(thumbnailKey);
    expect(row.duration_seconds).toBeCloseTo(3, 1);
    expect(row).toMatchObject({
      width: 320,
      height: 240,
      video_codec: 'h264',
      audio_codec: 'aac',
      frame_rate: 25,
    });
    expect(row.container_format).toContain('mp4');
    expect(row.size_bytes).toBe(sampleMp4.length);
    expect(row.bitrate).toBeGreaterThan(0);
    expect(row.status_changed_at.getTime()).toBeGreaterThanOrEqual(
      video.status_changed_at.getTime(),
    );

    const response = await fetch(
      storage.publicObjectUrl(storage.thumbnailsBucket, thumbnailKey),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    const jpeg = Buffer.from(await response.arrayBuffer());
    expect(jpeg.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  });

  it('should leave a video that is already ready untouched', async () => {
    const video = await seedProcessingVideo(sampleMp4);
    await service.process(video.id);
    const before = await videoRepository.findOneByOrFail({ id: video.id });
    const thumbnailKey = thumbnailStorageKey(channel.id, video.id);
    await storage.deleteObject(storage.thumbnailsBucket, thumbnailKey);

    await service.process(video.id);

    expect(await videoRepository.findOneByOrFail({ id: video.id })).toEqual(
      before,
    );
    expect(
      await storage.headObject(storage.thumbnailsBucket, thumbnailKey),
    ).toBeNull();
  });

  it('should not leave a thumbnail when the video is deleted mid-processing', async () => {
    const video = await seedProcessingVideo(sampleMp4);
    const putObject = jest.spyOn(storage, 'putObject');
    putObject.mockImplementationOnce(async (...args) => {
      // Restore first so the call below reaches the real upload.
      putObject.mockRestore();
      await storage.putObject(...args);
      // DELETE /videos/:public_id lands between the upload and the update.
      await videoRepository.softDelete({ id: video.id });
    });

    await service.process(video.id);

    const row = await videoRepository.findOneOrFail({
      where: { id: video.id },
      withDeleted: true,
    });
    expect(row.status).toBe('processing');
    expect(
      await storage.headObject(
        storage.thumbnailsBucket,
        thumbnailStorageKey(channel.id, video.id),
      ),
    ).toBeNull();
  });

  it('should delete the original on a deterministic failure', async () => {
    const video = await seedProcessingVideo(sampleMp4);

    await service.markFailed(video.id, 'UNSUPPORTED_FORMAT');

    const row = await videoRepository.findOneByOrFail({ id: video.id });
    expect(row).toMatchObject({
      status: 'error',
      error_reason: 'UNSUPPORTED_FORMAT',
      storage_key: null,
    });
    expect(
      await storage.headObject(
        storage.videosBucket,
        originalStorageKey(channel.id, video.id),
      ),
    ).toBeNull();
  });

  it.each(['PROCESSING_FAILED', 'UNKNOWN_PROCESSING_ERROR'] as const)(
    'should keep the original on a transient %s',
    async (reason) => {
      const video = await seedProcessingVideo(sampleMp4);

      await service.markFailed(video.id, reason);

      const row = await videoRepository.findOneByOrFail({ id: video.id });
      expect(row).toMatchObject({
        status: 'error',
        error_reason: reason,
        storage_key: video.storage_key,
      });
      expect(
        await storage.headObject(storage.videosBucket, video.storage_key!),
      ).toBe(sampleMp4.length);
    },
  );
});
