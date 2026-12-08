import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import videoConfig from '../config/video.config';
import { StorageService } from '../storage/storage.service';
import { Video } from '../videos/entities/video.entity';
import { MediaProbeService } from './media-probe.service';
import type { ParsedProbe } from './probe-parser';
import { VideoProcessingFailure } from './processing-failure';
import { VideoProcessingService } from './video-processing.service';

const CHANNEL_ID = 'channel-1';
const VIDEO_ID = 'video-1';
const ORIGINAL_KEY = `${CHANNEL_ID}/${VIDEO_ID}/original`;
const THUMBNAIL_KEY = `${CHANNEL_ID}/${VIDEO_ID}/thumbnail.jpg`;

const PROBE: ParsedProbe = {
  metadata: {
    duration_seconds: 20,
    width: 320,
    height: 240,
    video_codec: 'h264',
    audio_codec: 'aac',
    container_format: 'mov,mp4,m4a,3gp,3g2,mj2',
    size_bytes: 25789,
    frame_rate: 25,
    bitrate: 68770,
  },
  majorBrand: 'isom',
};

function processingVideo(overrides: Partial<Video> = {}): Video {
  return {
    id: VIDEO_ID,
    channel_id: CHANNEL_ID,
    status: 'processing',
    content_type: 'video/mp4',
    storage_key: ORIGINAL_KEY,
    deleted_at: null,
    ...overrides,
  } as Video;
}

describe('VideoProcessingService', () => {
  let service: VideoProcessingService;
  let repository: {
    findOne: jest.Mock;
    findOneBy: jest.Mock;
    update: jest.Mock;
  };
  let storage: {
    videosBucket: string;
    thumbnailsBucket: string;
    presignGetObject: jest.Mock;
    putObject: jest.Mock;
    deleteObject: jest.Mock;
  };
  let mediaProbe: { probe: jest.Mock; extractFrame: jest.Mock };

  beforeEach(async () => {
    repository = {
      findOne: jest.fn().mockResolvedValue(processingVideo()),
      findOneBy: jest.fn().mockResolvedValue(processingVideo()),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    storage = {
      videosBucket: 'videos',
      thumbnailsBucket: 'thumbnails',
      presignGetObject: jest.fn().mockResolvedValue('http://minio:9000/signed'),
      putObject: jest.fn().mockResolvedValue(undefined),
      deleteObject: jest.fn().mockResolvedValue(undefined),
    };
    mediaProbe = {
      probe: jest.fn().mockResolvedValue(PROBE),
      extractFrame: jest.fn().mockResolvedValue(Buffer.from([0xff, 0xd8])),
    };

    const module = await Test.createTestingModule({
      providers: [
        VideoProcessingService,
        { provide: getRepositoryToken(Video), useValue: repository },
        { provide: StorageService, useValue: storage },
        { provide: MediaProbeService, useValue: mediaProbe },
        { provide: videoConfig.KEY, useValue: { workerUrlTtlSeconds: 900 } },
      ],
    }).compile();
    service = module.get(VideoProcessingService);
  });

  describe('process', () => {
    it('should probe through an internal URL, store the thumbnail and mark ready', async () => {
      await service.process(VIDEO_ID);

      expect(repository.findOne).toHaveBeenCalledWith({
        where: { id: VIDEO_ID },
        withDeleted: true,
      });
      expect(storage.presignGetObject).toHaveBeenCalledWith(
        'videos',
        ORIGINAL_KEY,
        900,
        { signer: 'internal' },
      );
      expect(mediaProbe.extractFrame).toHaveBeenCalledWith(
        'http://minio:9000/signed',
        2,
      );
      expect(storage.putObject).toHaveBeenCalledWith(
        'thumbnails',
        THUMBNAIL_KEY,
        Buffer.from([0xff, 0xd8]),
        'image/jpeg',
      );
      expect(repository.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: VIDEO_ID, status: 'processing' }),
        expect.objectContaining({
          ...PROBE.metadata,
          status: 'ready',
          thumbnail_key: THUMBNAIL_KEY,
        }),
      );
      expect(storage.deleteObject).not.toHaveBeenCalled();
    });

    it.each([
      ['missing', null],
      ['ready', processingVideo({ status: 'ready' })],
      ['draft', processingVideo({ status: 'draft' })],
      ['error', processingVideo({ status: 'error' })],
      ['deleted', processingVideo({ deleted_at: new Date() })],
    ])('should do nothing when the video is %s', async (_label, video) => {
      repository.findOne.mockResolvedValue(video);

      await service.process(VIDEO_ID);

      expect(mediaProbe.probe).not.toHaveBeenCalled();
      expect(storage.putObject).not.toHaveBeenCalled();
      expect(repository.update).not.toHaveBeenCalled();
    });

    it('should delete the new thumbnail when the final update matches no row', async () => {
      repository.update.mockResolvedValue({ affected: 0 });

      await service.process(VIDEO_ID);

      expect(storage.deleteObject).toHaveBeenCalledWith(
        'thumbnails',
        THUMBNAIL_KEY,
      );
    });

    it('should reject a disallowed format before writing anything', async () => {
      mediaProbe.probe.mockResolvedValue({
        ...PROBE,
        metadata: { ...PROBE.metadata, video_codec: 'hevc' },
      });

      await expect(service.process(VIDEO_ID)).rejects.toMatchObject({
        reason: 'UNSUPPORTED_FORMAT',
      });
      expect(mediaProbe.extractFrame).not.toHaveBeenCalled();
      expect(storage.putObject).not.toHaveBeenCalled();
      expect(repository.update).not.toHaveBeenCalled();
    });

    it('should propagate probe failures', async () => {
      const failure = VideoProcessingFailure.deterministic(
        'CORRUPT_FILE',
        'bad input',
      );
      mediaProbe.probe.mockRejectedValue(failure);

      await expect(service.process(VIDEO_ID)).rejects.toBe(failure);
      expect(repository.update).not.toHaveBeenCalled();
    });
  });

  describe('markFailed', () => {
    it.each(['UNSUPPORTED_FORMAT', 'NO_VIDEO_STREAM', 'CORRUPT_FILE'] as const)(
      'should move to error and delete the original for %s',
      async (reason) => {
        await service.markFailed(VIDEO_ID, reason);

        expect(repository.update).toHaveBeenNthCalledWith(
          1,
          expect.objectContaining({ id: VIDEO_ID, status: 'processing' }),
          expect.objectContaining({ status: 'error', error_reason: reason }),
        );
        expect(storage.deleteObject).toHaveBeenCalledWith(
          'videos',
          ORIGINAL_KEY,
        );
        expect(repository.update).toHaveBeenLastCalledWith(
          { id: VIDEO_ID },
          { storage_key: null },
        );
      },
    );

    it.each(['PROCESSING_FAILED', 'UNKNOWN_PROCESSING_ERROR'] as const)(
      'should move to error and keep the original for %s',
      async (reason) => {
        await service.markFailed(VIDEO_ID, reason);

        expect(repository.update).toHaveBeenCalledTimes(1);
        expect(repository.update).toHaveBeenCalledWith(
          expect.objectContaining({ status: 'processing' }),
          expect.objectContaining({ status: 'error', error_reason: reason }),
        );
        expect(storage.deleteObject).not.toHaveBeenCalled();
      },
    );

    it('should change nothing else when the video is no longer processing', async () => {
      repository.update.mockResolvedValue({ affected: 0 });

      await service.markFailed(VIDEO_ID, 'CORRUPT_FILE');

      expect(storage.deleteObject).not.toHaveBeenCalled();
      expect(repository.update).toHaveBeenCalledTimes(1);
    });

    it('should log, not throw, when deleting the original fails', async () => {
      const logError = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      storage.deleteObject.mockRejectedValue(new Error('storage down'));

      await expect(
        service.markFailed(VIDEO_ID, 'CORRUPT_FILE'),
      ).resolves.toBeUndefined();

      expect(logError).toHaveBeenCalledWith(
        expect.stringContaining(VIDEO_ID),
        expect.any(String),
      );
      expect(repository.update).toHaveBeenCalledTimes(1);
      logError.mockRestore();
    });
  });
});
