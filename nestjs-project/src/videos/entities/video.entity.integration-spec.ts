import { randomBytes, randomUUID } from 'crypto';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { Video } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const TEN_GIB = 10_737_418_240;

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let channel: Channel;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource.getRepository(User).save({
      email: `video_owner_${randomUUID()}@example.com`,
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: 'Owner',
      nickname: `owner_${randomUUID().slice(0, 8)}`,
      user_id: user.id,
    });
  });

  function buildVideo(overrides: Partial<Video> = {}): Video {
    return videoRepository.create({
      id: randomUUID(),
      public_id: randomBytes(8).toString('base64url'),
      channel_id: channel.id,
      title: 'My video',
      content_type: 'video/mp4',
      declared_size: 150_000_000,
      part_size: 67_108_864,
      part_count: 3,
      ...overrides,
    });
  }

  it('should default status to draft and fill status_changed_at', async () => {
    const saved = await videoRepository.save(buildVideo());

    const found = await videoRepository.findOneByOrFail({ id: saved.id });
    expect(found.status).toBe('draft');
    expect(found.status_changed_at).toBeInstanceOf(Date);
    expect(found.error_reason).toBeNull();
    expect(found.deleted_at).toBeNull();
  });

  it('should reject a status outside the lifecycle (CHECK)', async () => {
    await expect(
      videoRepository.save(buildVideo({ status: 'published' as never })),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'CHK_videos_status',
    });
  });

  it('should reject a duplicate public_id (23505)', async () => {
    await videoRepository.save(buildVideo({ public_id: 'AAAAAAAAAAA' }));

    await expect(
      videoRepository.save(buildVideo({ public_id: 'AAAAAAAAAAA' })),
    ).rejects.toMatchObject({
      code: '23505',
      constraint: 'UQ_videos_public_id',
    });
  });

  it('should reject a channel_id that does not exist (FK)', async () => {
    await expect(
      videoRepository.save(buildVideo({ channel_id: randomUUID() })),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('should read bigint and numeric columns back as numbers', async () => {
    const saved = await videoRepository.save(
      buildVideo({
        declared_size: TEN_GIB,
        size_bytes: TEN_GIB,
        duration_seconds: 12.345,
        frame_rate: 29.97,
        bitrate: 2_500_000,
      }),
    );

    const found = await videoRepository.findOneByOrFail({ id: saved.id });
    expect(found.declared_size).toBe(TEN_GIB);
    expect(found.size_bytes).toBe(TEN_GIB);
    expect(found.duration_seconds).toBe(12.345);
    expect(found.frame_rate).toBe(29.97);
    expect(found.bitrate).toBe(2_500_000);
  });

  it('should keep nullable numeric columns as null', async () => {
    const saved = await videoRepository.save(buildVideo());

    const found = await videoRepository.findOneByOrFail({ id: saved.id });
    expect(found.size_bytes).toBeNull();
    expect(found.duration_seconds).toBeNull();
  });

  it('should hide soft-deleted videos from ordinary reads', async () => {
    const saved = await videoRepository.save(buildVideo());

    await videoRepository.softDelete({ id: saved.id });

    expect(await videoRepository.findOneBy({ id: saved.id })).toBeNull();
    const withDeleted = await videoRepository.findOne({
      where: { id: saved.id },
      withDeleted: true,
    });
    expect(withDeleted?.deleted_at).toBeInstanceOf(Date);
  });
});
