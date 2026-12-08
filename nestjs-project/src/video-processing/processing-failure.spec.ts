import { FfmpegExecutionError } from './ffmpeg-runner';
import { classifyFfmpegError } from './processing-failure';

function failed(stderr: string, timedOut = false): FfmpegExecutionError {
  return new FfmpegExecutionError(
    'ffprobe',
    stderr,
    timedOut ? null : 1,
    timedOut,
  );
}

describe('classifyFfmpegError', () => {
  it.each([
    ['random bytes', 'input: Invalid data found when processing input\n'],
    [
      'an MP4 without its index',
      '[mov,mp4 @ 0x1] moov atom not found\nx.mp4: Invalid data found when processing input\n',
    ],
  ])('should classify %s as a deterministic CORRUPT_FILE', (_label, stderr) => {
    const failure = classifyFfmpegError(failed(stderr));

    expect(failure.reason).toBe('CORRUPT_FILE');
    expect(failure.deterministic).toBe(true);
  });

  it.each([
    [
      'an HTTP 5xx',
      'http://minio:9000/v: Server returned 5XX Server Error reply\n',
    ],
    [
      'an HTTP 503',
      'http://minio:9000/v: Server returned 503 Service Unavailable\n',
    ],
    [
      'an expired URL (403)',
      'http://minio:9000/v: Server returned 403 Forbidden (access denied)\n',
    ],
    [
      'a refused connection',
      '[tcp @ 0x1] Connection to tcp://minio:9000 failed: Connection refused\n',
    ],
    [
      'a DNS failure',
      '[tcp @ 0x1] Failed to resolve hostname minio: Name or service not known\n',
    ],
    [
      'a 5xx followed by an invalid-data line',
      'Server returned 5XX Server Error reply\nInvalid data found when processing input\n',
    ],
  ])(
    'should classify %s as a transient PROCESSING_FAILED',
    (_label, stderr) => {
      const failure = classifyFfmpegError(failed(stderr));

      expect(failure.reason).toBe('PROCESSING_FAILED');
      expect(failure.deterministic).toBe(false);
    },
  );

  it('should classify a timeout as a transient PROCESSING_FAILED', () => {
    const failure = classifyFfmpegError(failed('', true));

    expect(failure.reason).toBe('PROCESSING_FAILED');
    expect(failure.deterministic).toBe(false);
  });

  it('should classify unknown stderr as a transient UNKNOWN_PROCESSING_ERROR', () => {
    const error = failed('Something nobody anticipated\n');

    const failure = classifyFfmpegError(error);

    expect(failure.reason).toBe('UNKNOWN_PROCESSING_ERROR');
    expect(failure.deterministic).toBe(false);
    expect(failure.stderr).toBe('Something nobody anticipated\n');
    expect(failure.cause).toBe(error);
  });
});

describe('FfmpegExecutionError', () => {
  it('should drop the presigned query string ffprobe echoes in stderr', () => {
    const url =
      'http://minio:9000/videos/c/v/original?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=streamtube%2F20261208%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Signature=86bb442f&x-id=GetObject';

    const error = new FfmpegExecutionError(
      'ffprobe',
      `${url}: Invalid data found when processing input`,
      1,
      false,
    );

    expect(error.stderr).toBe(
      'http://minio:9000/videos/c/v/original?<redacted>: Invalid data found when processing input',
    );
    const failure = classifyFfmpegError(error);
    expect(failure.reason).toBe('CORRUPT_FILE');
    expect(failure.message).not.toContain('X-Amz-Signature');
  });
});
