import { createHash, randomUUID } from 'crypto';
import storageConfig from '../config/storage.config';
import { StorageService } from '../storage/storage.service';

/**
 * Integration-test helpers for the Compose MinIO (phase-03-videos/TD-13 —
 * no local-filesystem driver). Each test works under its own unique prefix
 * and removes it afterwards, so suites never collide on keys.
 */
export function createTestStorageService(
  overrides: Partial<ReturnType<typeof storageConfig>> = {},
): StorageService {
  return new StorageService({ ...storageConfig(), ...overrides });
}

export function uniqueTestPrefix(): string {
  return `test-${randomUUID()}/`;
}

export async function cleanupTestPrefix(
  storage: StorageService,
  prefix: string,
): Promise<void> {
  await storage.deletePrefix(storage.videosBucket, prefix);
  await storage.deletePrefix(storage.thumbnailsBucket, prefix);
}

export function contentMd5(bytes: Buffer): string {
  return createHash('md5').update(bytes).digest('base64');
}

/** `PUT` of one part to its presigned URL, as the client does (TD-02). */
export async function putPart(
  url: string,
  bytes: Buffer,
  md5: string = contentMd5(bytes),
): Promise<Response> {
  return fetch(url, {
    method: 'PUT',
    body: new Uint8Array(bytes),
    headers: { 'Content-MD5': md5 },
  });
}
