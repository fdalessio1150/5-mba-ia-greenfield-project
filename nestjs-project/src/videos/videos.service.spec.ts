import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import videoConfig from '../config/video.config';
import { StorageService } from '../storage/storage.service';
import { VideoJobsProducer } from '../video-jobs/video-jobs.producer';
import { Video } from './entities/video.entity';
import {
  UploadIncompleteException,
  UploadNotInProgressException,
  UploadSizeMismatchException,
  VideoNotFoundException,
} from './videos.errors';
import { VideosService } from './videos.service';

const MIB = 1024 * 1024;
const PART_SIZE = 64 * MIB;
const CHANNEL_ID = '11111111-1111-4111-8111-111111111111';

function pgUniqueViolation(column: string): QueryFailedError {
  return new QueryFailedError(
    'INSERT INTO "videos"',
    [],
    Object.assign(new Error('duplicate key'), {
      code: '23505',
      detail: `Key (${column})=(x) already exists.`,
    }),
  );
}

describe('VideosService', () => {
  let service: VideosService;
  let repository: {
    create: jest.Mock;
    insert: jest.Mock;
    findOne: jest.Mock;
    findOneBy: jest.Mock;
    update: jest.Mock;
  };
  let storage: {
    videosBucket: string;
    createMultipartUpload: jest.Mock;
    presignUploadPart: jest.Mock;
    abortMultipartUpload: jest.Mock;
    listParts: jest.Mock;
    completeMultipartUpload: jest.Mock;
    headObject: jest.Mock;
    deleteObject: jest.Mock;
  };
  let producer: { enqueueProcess: jest.Mock };

  beforeEach(async () => {
    repository = {
      create: jest.fn((fields: Partial<Video>) => ({ ...fields })),
      insert: jest.fn().mockResolvedValue(undefined),
      findOne: jest.fn().mockResolvedValue(null),
      findOneBy: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    storage = {
      videosBucket: 'videos',
      createMultipartUpload: jest.fn().mockResolvedValue('upload-1'),
      presignUploadPart: jest.fn(
        (_key: string, _uploadId: string, partNumber: number) =>
          Promise.resolve(`https://storage.test/part/${partNumber}`),
      ),
      abortMultipartUpload: jest.fn().mockResolvedValue(undefined),
      listParts: jest.fn().mockResolvedValue([]),
      completeMultipartUpload: jest.fn().mockResolvedValue(undefined),
      headObject: jest.fn().mockResolvedValue(null),
      deleteObject: jest.fn().mockResolvedValue(undefined),
    };
    producer = { enqueueProcess: jest.fn().mockResolvedValue(undefined) };

    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: repository },
        {
          provide: ChannelsService,
          useValue: {
            findByUserId: jest.fn().mockResolvedValue({ id: CHANNEL_ID }),
          },
        },
        { provide: StorageService, useValue: storage },
        { provide: VideoJobsProducer, useValue: producer },
        {
          provide: videoConfig.KEY,
          useValue: { partSizeBytes: PART_SIZE, uploadUrlTtlSeconds: 3600 },
        },
      ],
    }).compile();

    service = module.get(VideosService);
  });

  describe('createUpload', () => {
    function create(sizeBytes: number) {
      return service.createUpload('user-1', {
        title: 'My video',
        size_bytes: sizeBytes,
        content_type: 'video/mp4',
      });
    }

    describe('part count', () => {
      it.each([
        {
          label: 'an exact multiple of the part size',
          size: 2 * PART_SIZE,
          expected: 2,
        },
        { label: 'a size with a remainder', size: 150_000_000, expected: 3 },
        { label: 'a single byte', size: 1, expected: 1 },
        { label: '10 GiB', size: 10_737_418_240, expected: 160 },
      ])(
        'should split $label into $expected parts',
        async ({ size, expected }) => {
          const result = await create(size);

          expect(result.part_count).toBe(expected);
          expect(result.parts).toHaveLength(expected);
          expect(result.parts.map((p) => p.part_number)).toEqual(
            Array.from({ length: expected }, (_, i) => i + 1),
          );
          expect(result.part_size).toBe(PART_SIZE);
        },
      );
    });

    it('should open the multipart upload at <channel-id>/<video-id>/original', async () => {
      await create(1000);

      const [key, contentType] = storage.createMultipartUpload.mock
        .calls[0] as [string, string];
      expect(key).toMatch(new RegExp(`^${CHANNEL_ID}/[0-9a-f-]{36}/original$`));
      expect(contentType).toBe('video/mp4');
      const [inserted] = repository.insert.mock.calls[0] as [Video];
      expect(inserted.storage_key).toBe(key);
      expect(inserted.upload_id).toBe('upload-1');
      expect(key).toContain(inserted.id);
    });

    it('should retry with a new public_id when the public_id collides', async () => {
      repository.insert
        .mockRejectedValueOnce(pgUniqueViolation('public_id'))
        .mockResolvedValueOnce(undefined);

      const result = await create(1000);

      expect(repository.insert).toHaveBeenCalledTimes(2);
      const [first, second] = repository.insert.mock.calls.map(
        ([video]) => (video as Video).public_id,
      );
      expect(first).not.toBe(second);
      expect(result.public_id).toBe(second);
      expect(storage.abortMultipartUpload).not.toHaveBeenCalled();
    });

    it('should give up and abort the upload after repeated public_id collisions', async () => {
      repository.insert.mockRejectedValue(pgUniqueViolation('public_id'));

      await expect(create(1000)).rejects.toBeInstanceOf(QueryFailedError);

      expect(repository.insert).toHaveBeenCalledTimes(5);
      expect(storage.abortMultipartUpload).toHaveBeenCalledTimes(1);
    });

    it('should abort the multipart upload and rethrow when the insert fails otherwise', async () => {
      const failure = new Error('connection lost');
      repository.insert.mockRejectedValue(failure);

      await expect(create(1000)).rejects.toBe(failure);

      expect(repository.insert).toHaveBeenCalledTimes(1);
      const [key] = storage.createMultipartUpload.mock.calls[0] as [string];
      expect(storage.abortMultipartUpload).toHaveBeenCalledWith(
        key,
        'upload-1',
      );
      expect(storage.presignUploadPart).not.toHaveBeenCalled();
    });

    it('should report url_expires_at one TTL ahead', async () => {
      const before = Date.now();

      const result = await create(1000);

      const expiresAt = Date.parse(result.url_expires_at);
      expect(expiresAt).toBeGreaterThanOrEqual(before + 3600 * 1000);
      expect(expiresAt).toBeLessThanOrEqual(Date.now() + 3600 * 1000);
      expect(storage.presignUploadPart).toHaveBeenCalledWith(
        expect.any(String),
        'upload-1',
        1,
        3600,
      );
    });
  });

  describe('getUploadState', () => {
    const MIB_PART = 5 * MIB;
    // 12 MiB in 5 MiB parts: 5 MiB, 5 MiB and a 2 MiB last part.
    const draft = {
      id: 'video-1',
      public_id: 'AbCdEfGhIjK',
      status: 'draft',
      declared_size: 12 * MIB,
      part_size: MIB_PART,
      part_count: 3,
      upload_id: 'upload-1',
      storage_key: `${CHANNEL_ID}/video-1/original`,
    } as Video;

    function stored(partNumber: number, size: number) {
      return { partNumber, size, etag: `"etag-${partNumber}"` };
    }

    it('should list well-sized parts as uploaded and re-sign the rest', async () => {
      repository.findOne.mockResolvedValue(draft);
      storage.listParts.mockResolvedValue([
        stored(1, MIB_PART),
        stored(3, 2 * MIB),
      ]);

      const result = await service.getUploadState('user-1', draft.public_id);

      expect(result.uploaded_parts).toEqual([
        { part_number: 1, size: MIB_PART },
        { part_number: 3, size: 2 * MIB },
      ]);
      expect(result.missing_parts).toEqual([
        { part_number: 2, url: 'https://storage.test/part/2' },
      ]);
      expect(result).toMatchObject({
        public_id: draft.public_id,
        status: 'draft',
        part_size: MIB_PART,
        part_count: 3,
      });
      expect(storage.listParts).toHaveBeenCalledWith(
        draft.storage_key,
        'upload-1',
      );
    });

    it('should treat a part with the wrong size as missing', async () => {
      repository.findOne.mockResolvedValue(draft);
      storage.listParts.mockResolvedValue([
        stored(1, MIB),
        stored(2, MIB_PART),
        stored(3, MIB_PART),
      ]);

      const result = await service.getUploadState('user-1', draft.public_id);

      expect(result.uploaded_parts.map((p) => p.part_number)).toEqual([2]);
      expect(result.missing_parts.map((p) => p.part_number)).toEqual([1, 3]);
    });

    it('should filter the lookup by the caller as channel owner', async () => {
      repository.findOne.mockResolvedValue(draft);

      await service.getUploadState('user-1', draft.public_id);

      expect(repository.findOne).toHaveBeenCalledWith({
        where: { public_id: draft.public_id, channel: { user_id: 'user-1' } },
      });
    });

    it('should throw VIDEO_NOT_FOUND when the caller owns no such video', async () => {
      repository.findOne.mockResolvedValue(null);

      await expect(
        service.getUploadState('user-1', 'missing0000'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it.each(['processing', 'ready', 'error'])(
      'should throw UPLOAD_NOT_IN_PROGRESS when the video is %s',
      async (status) => {
        repository.findOne.mockResolvedValue({ ...draft, status });

        await expect(
          service.getUploadState('user-1', draft.public_id),
        ).rejects.toBeInstanceOf(UploadNotInProgressException);
        expect(storage.listParts).not.toHaveBeenCalled();
      },
    );
  });

  describe('completeUpload', () => {
    // 12 MiB in 5 MiB parts: 5 MiB, 5 MiB and a 2 MiB last part.
    const draft = {
      id: 'video-1',
      public_id: 'AbCdEfGhIjK',
      status: 'draft',
      declared_size: 12 * MIB,
      part_size: 5 * MIB,
      part_count: 3,
      upload_id: 'upload-1',
      storage_key: `${CHANNEL_ID}/video-1/original`,
    } as Video;
    const allParts = [
      { partNumber: 1, size: 5 * MIB, etag: '"e1"' },
      { partNumber: 2, size: 5 * MIB, etag: '"e2"' },
      { partNumber: 3, size: 2 * MIB, etag: '"e3"' },
    ];

    function noSuchUpload(): Error {
      return Object.assign(new Error('The specified upload does not exist'), {
        name: 'NoSuchUpload',
      });
    }

    beforeEach(() => {
      repository.findOne.mockResolvedValue(draft);
      storage.listParts.mockResolvedValue(allParts);
      storage.headObject.mockResolvedValue(12 * MIB);
    });

    it('should assemble with the stored ETags, move to processing and enqueue', async () => {
      const result = await service.completeUpload('user-1', draft.public_id);

      expect(result).toEqual({
        public_id: draft.public_id,
        status: 'processing',
      });
      expect(storage.completeMultipartUpload).toHaveBeenCalledWith(
        draft.storage_key,
        'upload-1',
        [
          { partNumber: 1, etag: '"e1"' },
          { partNumber: 2, etag: '"e2"' },
          { partNumber: 3, etag: '"e3"' },
        ],
      );
      expect(repository.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: draft.id, status: 'draft' }),
        expect.objectContaining({ status: 'processing', upload_id: null }),
      );
      expect(producer.enqueueProcess).toHaveBeenCalledWith(draft.id);
    });

    it('should re-enqueue and touch nothing else when already processing', async () => {
      repository.findOne.mockResolvedValue({ ...draft, status: 'processing' });

      const result = await service.completeUpload('user-1', draft.public_id);

      expect(result.status).toBe('processing');
      expect(producer.enqueueProcess).toHaveBeenCalledWith(draft.id);
      expect(storage.listParts).not.toHaveBeenCalled();
      expect(repository.update).not.toHaveBeenCalled();
    });

    it('should return ready with no side effects', async () => {
      repository.findOne.mockResolvedValue({ ...draft, status: 'ready' });

      const result = await service.completeUpload('user-1', draft.public_id);

      expect(result.status).toBe('ready');
      expect(producer.enqueueProcess).not.toHaveBeenCalled();
      expect(storage.listParts).not.toHaveBeenCalled();
    });

    it('should refuse a video in error', async () => {
      repository.findOne.mockResolvedValue({ ...draft, status: 'error' });

      await expect(
        service.completeUpload('user-1', draft.public_id),
      ).rejects.toBeInstanceOf(UploadNotInProgressException);
    });

    it('should name the missing parts and not assemble', async () => {
      storage.listParts.mockResolvedValue([allParts[0], allParts[2]]);

      const failure = service.completeUpload('user-1', draft.public_id);

      await expect(failure).rejects.toBeInstanceOf(UploadIncompleteException);
      await expect(failure).rejects.toThrow('missing or invalid parts: 2');
      expect(storage.completeMultipartUpload).not.toHaveBeenCalled();
      expect(repository.update).not.toHaveBeenCalled();
      expect(producer.enqueueProcess).not.toHaveBeenCalled();
    });

    it('should move to error and delete the original when the size differs', async () => {
      storage.headObject.mockResolvedValue(12 * MIB - 1);

      await expect(
        service.completeUpload('user-1', draft.public_id),
      ).rejects.toBeInstanceOf(UploadSizeMismatchException);

      expect(repository.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: draft.id, status: 'draft' }),
        expect.objectContaining({
          status: 'error',
          error_reason: 'UPLOAD_SIZE_MISMATCH',
        }),
      );
      expect(storage.deleteObject).toHaveBeenCalledWith(
        'videos',
        draft.storage_key,
      );
      expect(repository.update).toHaveBeenLastCalledWith(
        { id: draft.id },
        { storage_key: null },
      );
      expect(producer.enqueueProcess).not.toHaveBeenCalled();
    });

    it('should not enqueue when a concurrent call already won the transition', async () => {
      repository.update.mockResolvedValue({ affected: 0 });
      repository.findOneBy.mockResolvedValue({
        ...draft,
        status: 'processing',
      });

      const result = await service.completeUpload('user-1', draft.public_id);

      expect(result.status).toBe('processing');
      expect(producer.enqueueProcess).not.toHaveBeenCalled();
    });

    it('should carry on when a concurrent call already assembled the object', async () => {
      storage.completeMultipartUpload.mockRejectedValue(noSuchUpload());

      const result = await service.completeUpload('user-1', draft.public_id);

      expect(result.status).toBe('processing');
      expect(producer.enqueueProcess).toHaveBeenCalledWith(draft.id);
    });

    it('should propagate NoSuchUpload when the object was never assembled', async () => {
      storage.listParts.mockRejectedValue(noSuchUpload());
      storage.headObject.mockResolvedValue(null);

      await expect(
        service.completeUpload('user-1', draft.public_id),
      ).rejects.toMatchObject({ name: 'NoSuchUpload' });
      expect(repository.update).not.toHaveBeenCalled();
    });
  });
});
