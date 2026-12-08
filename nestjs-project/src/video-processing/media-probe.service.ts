import { Inject, Injectable } from '@nestjs/common';
import {
  FFMPEG_RUNNER,
  FfmpegExecutionError,
  type FfmpegBinary,
  type FfmpegRunner,
  type FfmpegRunResult,
} from './ffmpeg-runner';
import { parseProbe, type ParsedProbe } from './probe-parser';
import {
  classifyFfmpegError,
  VideoProcessingFailure,
} from './processing-failure';

/**
 * Input options for reading over a presigned HTTP URL, all available in the
 * container's ffmpeg 5.1 (`ffmpeg -h protocol=http`): reconnect on drops,
 * TCP/TLS errors and 5xx answers, giving up after 10 s between attempts.
 * The whole call is still bounded by the runner's timeout.
 */
const HTTP_INPUT_OPTIONS = [
  '-reconnect',
  '1',
  '-reconnect_on_network_error',
  '1',
  '-reconnect_on_http_error',
  '5xx',
  '-reconnect_delay_max',
  '10',
];

/** Reads the original through a presigned URL; never downloads it whole (TD-05). */
@Injectable()
export class MediaProbeService {
  constructor(@Inject(FFMPEG_RUNNER) private readonly runner: FfmpegRunner) {}

  async probe(url: string): Promise<ParsedProbe> {
    const { stdout } = await this.run('ffprobe', [
      '-v',
      'error',
      ...HTTP_INPUT_OPTIONS,
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      url,
    ]);
    let output: unknown;
    try {
      output = JSON.parse(stdout.toString('utf8'));
    } catch (error) {
      throw VideoProcessingFailure.transient(
        'UNKNOWN_PROCESSING_ERROR',
        'ffprobe printed invalid JSON',
        error,
      );
    }
    return parseProbe(output);
  }

  /** One JPEG frame at `atSeconds`, seeking on the input (fast over HTTP). */
  async extractFrame(url: string, atSeconds: number): Promise<Buffer> {
    const { stdout } = await this.run('ffmpeg', [
      '-v',
      'error',
      ...HTTP_INPUT_OPTIONS,
      '-ss',
      atSeconds.toFixed(3),
      '-i',
      url,
      '-frames:v',
      '1',
      '-an',
      '-f',
      'image2',
      '-c:v',
      'mjpeg',
      'pipe:1',
    ]);
    if (stdout.length === 0) {
      throw VideoProcessingFailure.deterministic(
        'CORRUPT_FILE',
        `No frame could be extracted at ${atSeconds}s`,
      );
    }
    return stdout;
  }

  private async run(
    binary: FfmpegBinary,
    args: string[],
  ): Promise<FfmpegRunResult> {
    try {
      return await this.runner.run(binary, args);
    } catch (error) {
      if (error instanceof FfmpegExecutionError) {
        throw classifyFfmpegError(error);
      }
      throw error;
    }
  }
}
