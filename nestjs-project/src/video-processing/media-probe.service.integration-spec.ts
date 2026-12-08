import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { execFile } from 'child_process';
import { randomBytes } from 'crypto';
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import videoConfig from '../config/video.config';
import type { StorageService } from '../storage/storage.service';
import {
  cleanupTestPrefix,
  createTestStorageService,
  uniqueTestPrefix,
} from '../test/storage';
import { ExecFileFfmpegRunner, FFMPEG_RUNNER } from './ffmpeg-runner';
import { assertAllowed } from './format-allowlist';
import { MediaProbeService } from './media-probe.service';
import { VideoProcessingFailure } from './processing-failure';

const run = promisify(execFile);

/** Short synthetic clips, generated once with ffmpeg's lavfi sources. */
const CLIPS = {
  'landscape.mp4': [
    ['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25:duration=3'],
    ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3'],
    ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'],
  ].flat(),
  'vp9-silent.webm': [
    ['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25:duration=3'],
    ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-an'],
  ].flat(),
  'vp9-opus.webm': [
    ['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25:duration=3'],
    ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3'],
    ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8'],
    ['-c:a', 'libopus', '-shortest'],
  ].flat(),
  'hevc.mp4': [
    ['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25:duration=3'],
    ['-c:v', 'libx265', '-preset', 'ultrafast', '-tag:v', 'hvc1'],
    ['-x265-params', 'log-level=error', '-pix_fmt', 'yuv420p'],
  ].flat(),
} as const;
type ClipName = keyof typeof CLIPS | 'portrait.mp4' | 'random.bin';

describe('MediaProbeService (integration, ffmpeg + MinIO)', () => {
  let service: MediaProbeService;
  let storage: StorageService;
  let workDir: string;
  let prefix: string;
  const urls = new Map<ClipName, string>();

  async function upload(name: ClipName, bytes: Buffer): Promise<void> {
    const key = `${prefix}${name}`;
    await storage.putObject(storage.videosBucket, key, bytes, 'video/mp4');
    urls.set(
      name,
      await storage.presignGetObject(storage.videosBucket, key, 300, {
        signer: 'internal',
      }),
    );
  }

  function url(name: ClipName): string {
    const value = urls.get(name);
    if (!value) throw new Error(`clip ${name} was not uploaded`);
    return value;
  }

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, load: [videoConfig] })],
      providers: [
        MediaProbeService,
        { provide: FFMPEG_RUNNER, useClass: ExecFileFfmpegRunner },
      ],
    }).compile();
    service = module.get(MediaProbeService);
    storage = createTestStorageService();
    prefix = uniqueTestPrefix();
    workDir = await mkdtemp(join(tmpdir(), 'media-probe-'));

    for (const [name, args] of Object.entries(CLIPS)) {
      const path = join(workDir, name);
      await run('ffmpeg', ['-v', 'error', '-y', ...args, path]);
      await upload(name as ClipName, await readFile(path));
    }
    // Portrait recording: same pixels, 90° display-matrix rotation.
    const portrait = join(workDir, 'portrait.mp4');
    await run('ffmpeg', [
      ...['-v', 'error', '-y', '-i', join(workDir, 'landscape.mp4')],
      ...['-c', 'copy', '-metadata:s:v:0', 'rotate=90', portrait],
    ]);
    await upload('portrait.mp4', await readFile(portrait));
    await upload('random.bin', randomBytes(64 * 1024));
  }, 120_000);

  afterAll(async () => {
    await cleanupTestPrefix(storage, prefix);
    storage.onModuleDestroy();
    await rm(workDir, { recursive: true, force: true });
  });

  it('should read the metadata of an MP4 H.264/AAC through a presigned URL', async () => {
    const probe = await service.probe(url('landscape.mp4'));

    const { metadata } = probe;
    expect(metadata.duration_seconds).toBeCloseTo(3, 1);
    expect(metadata).toMatchObject({
      width: 320,
      height: 240,
      video_codec: 'h264',
      audio_codec: 'aac',
    });
    expect(metadata.container_format.split(',')).toContain('mp4');
    expect(metadata.frame_rate).toBe(25);
    expect(metadata.bitrate).toBeGreaterThan(0);
    expect(metadata.size_bytes).toBeGreaterThan(0);
    expect(() => assertAllowed(probe, 'video/mp4')).not.toThrow();
  });

  it('should report a portrait recording as taller than wide', async () => {
    const { metadata } = await service.probe(url('portrait.mp4'));

    expect(metadata.width).toBeLessThan(metadata.height);
    expect([metadata.width, metadata.height]).toEqual([240, 320]);
  });

  it('should accept a WebM VP9 without audio', async () => {
    const probe = await service.probe(url('vp9-silent.webm'));

    expect(probe.metadata.video_codec).toBe('vp9');
    expect(probe.metadata.audio_codec).toBeNull();
    expect(() => assertAllowed(probe, 'video/webm')).not.toThrow();
  });

  it('should accept a WebM VP9/Opus', async () => {
    const probe = await service.probe(url('vp9-opus.webm'));

    expect(probe.metadata.audio_codec).toBe('opus');
    expect(() => assertAllowed(probe, 'video/webm')).not.toThrow();
  });

  it('should refuse an MP4 HEVC as UNSUPPORTED_FORMAT', async () => {
    const probe = await service.probe(url('hevc.mp4'));

    expect(probe.metadata.video_codec).toBe('hevc');
    expect(() => assertAllowed(probe, 'video/mp4')).toThrow(
      expect.objectContaining({
        reason: 'UNSUPPORTED_FORMAT',
        deterministic: true,
      }) as Error,
    );
  });

  it('should classify random bytes as a deterministic CORRUPT_FILE', async () => {
    const failure = await service
      .probe(url('random.bin'))
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(VideoProcessingFailure);
    expect(failure).toMatchObject({
      reason: 'CORRUPT_FILE',
      deterministic: true,
    });
    expect((failure as VideoProcessingFailure).stderr).toContain(
      'Invalid data found when processing input',
    );
  });

  it('should extract a single JPEG frame at 10% of the duration', async () => {
    const { metadata } = await service.probe(url('landscape.mp4'));

    const jpeg = await service.extractFrame(
      url('landscape.mp4'),
      metadata.duration_seconds * 0.1,
    );

    expect(jpeg.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(jpeg.subarray(-2)).toEqual(Buffer.from([0xff, 0xd9]));
    // A second start-of-image marker would mean more than one frame.
    expect(jpeg.indexOf(Buffer.from([0xff, 0xd8]), 2)).toBe(-1);
  });
});
