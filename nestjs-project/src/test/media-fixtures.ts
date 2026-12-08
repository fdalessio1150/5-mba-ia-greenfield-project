import { execFile } from 'child_process';
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';

const run = promisify(execFile);

/** ffmpeg arguments of a 3 s, 320×240, 25 fps MP4 with H.264 video and AAC audio. */
export const SAMPLE_MP4_ARGS = [
  ...['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25:duration=3'],
  ...['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3'],
  ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'],
];

/** Generates a clip with the container's ffmpeg and returns its bytes. */
export async function generateClip(
  args: readonly string[],
  extension: string,
): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), 'clip-'));
  try {
    const path = join(dir, `clip.${extension}`);
    await run('ffmpeg', ['-v', 'error', '-y', ...args, path]);
    return await readFile(path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A valid MP4 H.264/AAC, as an uploaded original would be. */
export function generateSampleMp4(): Promise<Buffer> {
  return generateClip(SAMPLE_MP4_ARGS, 'mp4');
}

/** A single 320×240 JPEG frame, as the worker stores for a thumbnail. */
export function generateSampleJpeg(): Promise<Buffer> {
  return generateClip(
    ['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=1', '-frames:v', '1'],
    'jpg',
  );
}
