import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { execFile, type ExecFileException } from 'child_process';
import videoConfig from '../config/video.config';

export type FfmpegBinary = 'ffprobe' | 'ffmpeg';

export interface FfmpegRunResult {
  stdout: Buffer;
  stderr: string;
}

/** Runs ffprobe/ffmpeg; injectable so processing logic is testable without the binary. */
export interface FfmpegRunner {
  run(binary: FfmpegBinary, args: string[]): Promise<FfmpegRunResult>;
}

export const FFMPEG_RUNNER = Symbol('FFMPEG_RUNNER');

/**
 * ffprobe/ffmpeg echo their input URL in error messages. The query string of
 * a presigned URL is a bearer credential, so it is dropped before the text
 * reaches a log line or a failed job kept in Redis.
 */
export function redactUrlQueries(text: string): string {
  return text.replace(/(https?:\/\/[^\s?]+)\?[^\s:]*/g, '$1?<redacted>');
}

export class FfmpegExecutionError extends Error {
  /** stderr of the call, with URL query strings redacted. */
  public readonly stderr: string;

  constructor(
    public readonly binary: FfmpegBinary,
    stderr: string,
    public readonly exitCode: number | null,
    public readonly timedOut: boolean,
    options?: { cause?: unknown },
  ) {
    super(
      timedOut
        ? `${binary} timed out`
        : `${binary} exited with code ${exitCode ?? 'unknown'}`,
      options,
    );
    this.name = 'FfmpegExecutionError';
    this.stderr = redactUrlQueries(stderr);
  }
}

/** Enough for a probe JSON and a single JPEG frame. */
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
const KILL_SIGNAL = 'SIGKILL';

/**
 * `execFile`, never a shell: arguments are passed as an array, so nothing in
 * them is interpreted (phase-03-videos/TD-06). Every call is bounded by
 * `VIDEO_FFMPEG_TIMEOUT_MS`.
 */
@Injectable()
export class ExecFileFfmpegRunner implements FfmpegRunner {
  constructor(
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
  ) {}

  run(binary: FfmpegBinary, args: string[]): Promise<FfmpegRunResult> {
    return new Promise((resolve, reject) => {
      execFile(
        binary,
        args,
        {
          encoding: 'buffer',
          timeout: this.config.ffmpegTimeoutMs,
          killSignal: KILL_SIGNAL,
          maxBuffer: MAX_OUTPUT_BYTES,
          shell: false,
        },
        (error: ExecFileException | null, stdout: Buffer, stderr: Buffer) => {
          const stderrText = stderr.toString('utf8');
          if (!error) {
            resolve({ stdout, stderr: stderrText });
            return;
          }
          const timedOut =
            error.killed === true &&
            error.signal === KILL_SIGNAL &&
            error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
          const exitCode = typeof error.code === 'number' ? error.code : null;
          reject(
            new FfmpegExecutionError(binary, stderrText, exitCode, timedOut, {
              cause: error,
            }),
          );
        },
      );
    });
  }
}
