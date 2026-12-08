import { INestApplication } from '@nestjs/common';
import { randomBytes, randomUUID } from 'crypto';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { StorageService } from '../../src/storage/storage.service';
import {
  generateSampleJpeg,
  generateSampleMp4,
} from '../../src/test/media-fixtures';
import { Video } from '../../src/videos/entities/video.entity';
import {
  originalStorageKey,
  thumbnailStorageKey,
} from '../../src/videos/video-storage-keys';
import type { LoggedInUser } from './e2e-app';

/** Metadata of the seeded ready video, matching the generated sample MP4. */
export const READY_VIDEO_METADATA = {
  duration_seconds: 3,
  width: 320,
  height: 240,
  video_codec: 'h264',
  audio_codec: 'aac',
  container_format: 'mov,mp4,m4a,3gp,3g2,mj2',
  frame_rate: 25,
  bitrate: 96000,
} as const;

export interface SeededVideo {
  id: string;
  publicId: string;
  original: Buffer;
  storageKey: string;
  thumbnailKey: string;
}

let media: Promise<{ mp4: Buffer; jpeg: Buffer }> | undefined;

/** Generated once per test file: ffmpeg runs are the slow part. */
function sampleMedia(): Promise<{ mp4: Buffer; jpeg: Buffer }> {
  media ??= Promise.all([generateSampleMp4(), generateSampleJpeg()]).then(
    ([mp4, jpeg]) => ({ mp4, jpeg }),
  );
  return media;
}

/**
 * A video as the worker leaves it: original and thumbnail in storage, row
 * `ready` with the 9 metadata. Skips upload and processing, so route specs
 * that only read a ready video stay fast.
 */
export async function seedReadyVideo(
  app: INestApplication<App>,
  owner: LoggedInUser,
  title = 'Vídeo pronto',
): Promise<SeededVideo> {
  const { mp4, jpeg } = await sampleMedia();
  const storage = app.get(StorageService);
  const id = randomUUID();
  const storageKey = originalStorageKey(owner.channelId, id);
  const thumbnailKey = thumbnailStorageKey(owner.channelId, id);
  await storage.putObject(storage.videosBucket, storageKey, mp4, 'video/mp4');
  await storage.putObject(
    storage.thumbnailsBucket,
    thumbnailKey,
    jpeg,
    'image/jpeg',
  );

  const repository = app.get(DataSource).getRepository(Video);
  const publicId = randomBytes(8).toString('base64url');
  await repository.insert({
    id,
    public_id: publicId,
    channel_id: owner.channelId,
    title,
    status: 'ready',
    content_type: 'video/mp4',
    declared_size: mp4.length,
    part_size: 5 * 1024 * 1024,
    part_count: 1,
    storage_key: storageKey,
    thumbnail_key: thumbnailKey,
    size_bytes: mp4.length,
    ...READY_VIDEO_METADATA,
  });
  return { id, publicId, original: mp4, storageKey, thumbnailKey };
}
