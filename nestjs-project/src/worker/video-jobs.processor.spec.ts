import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { type Job, UnrecoverableError } from 'bullmq';
import videoConfig from '../config/video.config';
import {
  VIDEO_JOBS,
  type VideoJobData,
} from '../video-jobs/video-jobs.constants';
import { VideoCleanupService } from '../video-maintenance/video-cleanup.service';
import { VideoReconciliationService } from '../video-maintenance/video-reconciliation.service';
import { FfmpegExecutionError } from '../video-processing/ffmpeg-runner';
import { VideoProcessingFailure } from '../video-processing/processing-failure';
import { VideoProcessingService } from '../video-processing/video-processing.service';
import { VideoJobsProcessor } from './video-jobs.processor';

const VIDEO_ID = 'video-1';

function buildJob(
  overrides: { name?: string; attemptsMade?: number; attempts?: number } = {},
): Job<VideoJobData> {
  return {
    name: overrides.name ?? VIDEO_JOBS.PROCESS,
    data: { videoId: VIDEO_ID },
    attemptsMade: overrides.attemptsMade ?? 0,
    opts: { attempts: overrides.attempts ?? 3 },
  } as unknown as Job<VideoJobData>;
}

describe('VideoJobsProcessor', () => {
  let processor: VideoJobsProcessor;
  let processing: { process: jest.Mock; markFailed: jest.Mock };
  let cleanup: { cleanup: jest.Mock };
  let reconciliation: { run: jest.Mock };
  let logError: jest.SpyInstance;

  beforeEach(async () => {
    processing = {
      process: jest.fn().mockResolvedValue(undefined),
      markFailed: jest.fn().mockResolvedValue(undefined),
    };
    cleanup = { cleanup: jest.fn().mockResolvedValue(undefined) };
    reconciliation = { run: jest.fn().mockResolvedValue(undefined) };
    const module = await Test.createTestingModule({
      providers: [
        VideoJobsProcessor,
        { provide: VideoProcessingService, useValue: processing },
        { provide: VideoCleanupService, useValue: cleanup },
        { provide: VideoReconciliationService, useValue: reconciliation },
        { provide: videoConfig.KEY, useValue: { workerConcurrency: 2 } },
      ],
    }).compile();
    processor = module.get(VideoJobsProcessor);
    logError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    logError.mockRestore();
  });

  it('should apply the configured concurrency to the worker on bootstrap', () => {
    const worker = { concurrency: 1 };
    Object.defineProperty(processor, 'worker', { value: worker });

    processor.onApplicationBootstrap();

    expect(worker.concurrency).toBe(2);
  });

  describe('process-video', () => {
    it('should process the video and leave it alone on success', async () => {
      await processor.process(buildJob());

      expect(processing.process).toHaveBeenCalledWith(VIDEO_ID);
      expect(processing.markFailed).not.toHaveBeenCalled();
    });

    it('should mark a deterministic failure at once and stop retrying', async () => {
      const failure = VideoProcessingFailure.deterministic(
        'CORRUPT_FILE',
        'bad input',
      );
      processing.process.mockRejectedValue(failure);

      const outcome = processor.process(buildJob({ attemptsMade: 0 }));

      await expect(outcome).rejects.toBeInstanceOf(UnrecoverableError);
      await expect(outcome).rejects.toMatchObject({ cause: failure });
      expect(processing.markFailed).toHaveBeenCalledWith(
        VIDEO_ID,
        'CORRUPT_FILE',
      );
    });

    it('should rethrow a transient failure before the last attempt without marking it', async () => {
      const failure = VideoProcessingFailure.transient(
        'PROCESSING_FAILED',
        'connection refused',
      );
      processing.process.mockRejectedValue(failure);

      await expect(
        processor.process(buildJob({ attemptsMade: 1, attempts: 3 })),
      ).rejects.toBe(failure);
      expect(processing.markFailed).not.toHaveBeenCalled();
    });

    it.each(['PROCESSING_FAILED', 'UNKNOWN_PROCESSING_ERROR'] as const)(
      'should mark %s on the last attempt and rethrow',
      async (reason) => {
        const failure = VideoProcessingFailure.transient(reason, 'failed');
        processing.process.mockRejectedValue(failure);

        await expect(
          processor.process(buildJob({ attemptsMade: 2, attempts: 3 })),
        ).rejects.toBe(failure);
        expect(processing.markFailed).toHaveBeenCalledWith(VIDEO_ID, reason);
      },
    );

    it('should treat an unclassified error as PROCESSING_FAILED', async () => {
      const storageDown = new Error('storage unavailable');
      processing.process.mockRejectedValue(storageDown);

      const outcome = processor.process(
        buildJob({ attemptsMade: 2, attempts: 3 }),
      );

      await expect(outcome).rejects.toMatchObject({
        reason: 'PROCESSING_FAILED',
        deterministic: false,
        cause: storageDown,
      });
      expect(processing.markFailed).toHaveBeenCalledWith(
        VIDEO_ID,
        'PROCESSING_FAILED',
      );
    });
  });

  describe('cleanup-video', () => {
    it('should delegate to the cleanup service', async () => {
      await processor.process(buildJob({ name: VIDEO_JOBS.CLEANUP }));

      expect(cleanup.cleanup).toHaveBeenCalledWith(VIDEO_ID);
      expect(processing.process).not.toHaveBeenCalled();
    });

    it('should rethrow a cleanup failure so BullMQ retries it', async () => {
      const storageDown = new Error('storage unavailable');
      cleanup.cleanup.mockRejectedValue(storageDown);

      await expect(
        processor.process(buildJob({ name: VIDEO_JOBS.CLEANUP })),
      ).rejects.toBe(storageDown);
      expect(processing.markFailed).not.toHaveBeenCalled();
    });
  });

  it('should run the reconciliation sweep for reconcile-videos', async () => {
    await processor.process(buildJob({ name: VIDEO_JOBS.RECONCILE }));

    expect(reconciliation.run).toHaveBeenCalledWith(expect.any(Date));
    expect(processing.process).not.toHaveBeenCalled();
  });

  it('should fail an unknown job name without retrying', async () => {
    await expect(
      processor.process(buildJob({ name: 'unknown-job' })),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(processing.process).not.toHaveBeenCalled();
  });

  describe('failed listener', () => {
    it('should log the video id, the reason, the attempt and the ffmpeg stderr', () => {
      const failure = VideoProcessingFailure.transient(
        'UNKNOWN_PROCESSING_ERROR',
        'ffprobe failed',
        new FfmpegExecutionError('ffprobe', 'weird ffprobe output', 1, false),
      );

      processor.onFailed(buildJob({ attemptsMade: 3, attempts: 3 }), failure);

      const [line] = logError.mock.calls[0] as [string];
      expect(line).toContain(`video=${VIDEO_ID}`);
      expect(line).toContain('reason=UNKNOWN_PROCESSING_ERROR');
      expect(line).toContain('attempt=3/3');
      expect(line).toContain('final');
      expect(line).toContain('weird ffprobe output');
    });

    it('should report the reason carried by an UnrecoverableError', () => {
      const unrecoverable = new UnrecoverableError('NO_VIDEO_STREAM');
      unrecoverable.cause = VideoProcessingFailure.deterministic(
        'NO_VIDEO_STREAM',
        'no video',
      );

      processor.onFailed(buildJob({ attemptsMade: 1 }), unrecoverable);

      const [line] = logError.mock.calls[0] as [string];
      expect(line).toContain('reason=NO_VIDEO_STREAM');
      expect(line).toContain('(final)');
    });

    it('should not throw without a job or a classified failure', () => {
      expect(() =>
        processor.onFailed(undefined, new Error('lost job')),
      ).not.toThrow();
      expect(logError).toHaveBeenCalledTimes(1);
    });
  });
});
