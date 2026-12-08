import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { randomBytes, randomUUID } from 'crypto';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videoConfig from '../config/video.config';
import { QueueModule } from '../queue/queue.module';
import { isNoSuchUpload } from '../storage/storage-errors';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { cleanupTestPrefix } from '../test/storage';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import {
  originalStorageKey,
  thumbnailStorageKey,
} from '../videos/video-storage-keys';
import { VideoCleanupService } from './video-cleanup.service';
import { VideoMaintenanceModule } from './video-maintenance.module';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const PART_SIZE = 5 * 1024 * 1024;

describe('VideoCleanupService (integration, DB + MinIO)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let service: VideoCleanupService;
  let channel: Channel;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, queueConfig, videoConfig],
        }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        QueueModule,
        VideoMaintenanceModule,
      ],
    }).compile();
    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    storage = module.get(StorageService);
    service = module.get(VideoCleanupService);
  });

  afterAll(async () => {
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource.getRepository(User).save({
      email: `cleanup_${randomUUID()}@example.com`,
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: 'Cleanup',
      nickname: `cln_${randomUUID().slice(0, 8)}`,
      user_id: user.id,
    });
  });

  afterEach(async () => {
    await cleanupTestPrefix(storage, `${channel.id}/`);
  });

  /** A ready video with its original and thumbnail in storage. */
  async function seedReadyVideo(): Promise<Video> {
    const id = randomUUID();
    const storageKey = originalStorageKey(channel.id, id);
    const thumbnailKey = thumbnailStorageKey(channel.id, id);
    await storage.putObject(
      storage.videosBucket,
      storageKey,
      randomBytes(1024),
      'video/mp4',
    );
    await storage.putObject(
      storage.thumbnailsBucket,
      thumbnailKey,
      randomBytes(256),
      'image/jpeg',
    );
    return videoRepository.save(
      videoRepository.create({
        id,
        public_id: randomBytes(8).toString('base64url'),
        channel_id: channel.id,
        title: 'To clean',
        status: 'ready',
        content_type: 'video/mp4',
        declared_size: 1024,
        part_size: PART_SIZE,
        part_count: 1,
        storage_key: storageKey,
        thumbnail_key: thumbnailKey,
      }),
    );
  }

  async function objectsLeft(video: Video): Promise<(number | null)[]> {
    return Promise.all([
      storage.headObject(
        storage.videosBucket,
        originalStorageKey(channel.id, video.id),
      ),
      storage.headObject(
        storage.thumbnailsBucket,
        thumbnailStorageKey(channel.id, video.id),
      ),
    ]);
  }

  it('should remove the objects of a deleted ready video, then the row', async () => {
    const deleted = await seedReadyVideo();
    const kept = await seedReadyVideo();
    await videoRepository.softDelete({ id: deleted.id });

    await service.cleanup(deleted.id);

    expect(await objectsLeft(deleted)).toEqual([null, null]);
    expect(
      await videoRepository.findOne({
        where: { id: deleted.id },
        withDeleted: true,
      }),
    ).toBeNull();
    // Another video of the same channel is untouched.
    expect(await objectsLeft(kept)).toEqual([1024, 256]);
    expect(await videoRepository.findOneBy({ id: kept.id })).not.toBeNull();
  });

  it('should abort the open multipart upload of a deleted draft', async () => {
    const id = randomUUID();
    const storageKey = originalStorageKey(channel.id, id);
    const uploadId = await storage.createMultipartUpload(
      storageKey,
      'video/mp4',
    );
    await videoRepository.save(
      videoRepository.create({
        id,
        public_id: randomBytes(8).toString('base64url'),
        channel_id: channel.id,
        title: 'Abandoned draft',
        status: 'draft',
        content_type: 'video/mp4',
        declared_size: PART_SIZE,
        part_size: PART_SIZE,
        part_count: 1,
        upload_id: uploadId,
        storage_key: storageKey,
        deleted_at: new Date(),
      }),
    );

    await service.cleanup(id);

    const listing = await storage.listParts(storageKey, uploadId).then(
      () => 'still open',
      (error: unknown) => (isNoSuchUpload(error) ? 'aborted' : error),
    );
    expect(listing).toBe('aborted');
    expect(
      await videoRepository.findOne({ where: { id }, withDeleted: true }),
    ).toBeNull();
  });

  it('should finish without error when run twice for the same video', async () => {
    const video = await seedReadyVideo();
    await videoRepository.softDelete({ id: video.id });

    await service.cleanup(video.id);
    await expect(service.cleanup(video.id)).resolves.toBeUndefined();
  });

  it('should leave a video that is not deleted untouched', async () => {
    const video = await seedReadyVideo();

    await service.cleanup(video.id);

    expect(await objectsLeft(video)).toEqual([1024, 256]);
    expect(await videoRepository.findOneBy({ id: video.id })).not.toBeNull();
  });
});
