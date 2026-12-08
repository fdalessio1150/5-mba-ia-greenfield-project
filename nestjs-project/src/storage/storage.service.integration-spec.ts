import { randomBytes } from 'crypto';
import {
  cleanupTestPrefix,
  contentMd5,
  createTestStorageService,
  putPart,
  uniqueTestPrefix,
} from '../test/storage';
import { StorageService } from './storage.service';

const FIVE_MIB = 5 * 1024 * 1024;
const TTL_SECONDS = 300;

describe('StorageService (integration, Compose MinIO)', () => {
  let storage: StorageService;
  let prefix: string;

  beforeAll(() => {
    storage = createTestStorageService();
  });

  afterAll(() => {
    storage.onModuleDestroy();
  });

  beforeEach(() => {
    prefix = uniqueTestPrefix();
  });

  afterEach(async () => {
    await cleanupTestPrefix(storage, prefix);
  });

  describe('presigned part upload with Content-MD5', () => {
    it('should accept a part whose Content-MD5 matches the bytes', async () => {
      const key = `${prefix}original`;
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      const url = await storage.presignUploadPart(
        key,
        uploadId,
        1,
        TTL_SECONDS,
      );

      const response = await putPart(url, randomBytes(1024));

      expect(response.status).toBe(200);
      await storage.abortMultipartUpload(key, uploadId);
    });

    it('should reject a part whose Content-MD5 does not match (BadDigest)', async () => {
      const key = `${prefix}original`;
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      const url = await storage.presignUploadPart(
        key,
        uploadId,
        1,
        TTL_SECONDS,
      );
      const bytes = randomBytes(1024);
      const wrongMd5 = contentMd5(randomBytes(1024));

      const response = await putPart(url, bytes, wrongMd5);

      expect(response.status).toBe(400);
      expect(await response.text()).toContain('BadDigest');
      expect(await storage.listParts(key, uploadId)).toEqual([]);
      await storage.abortMultipartUpload(key, uploadId);
    });
  });

  describe('multipart lifecycle', () => {
    it('should list uploaded parts and assemble them on complete', async () => {
      const key = `${prefix}original`;
      const first = randomBytes(FIVE_MIB);
      const last = randomBytes(1000);
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      for (const [index, bytes] of [first, last].entries()) {
        const url = await storage.presignUploadPart(
          key,
          uploadId,
          index + 1,
          TTL_SECONDS,
        );
        expect((await putPart(url, bytes)).status).toBe(200);
      }

      const parts = await storage.listParts(key, uploadId);
      expect(
        parts.map(({ partNumber, size }) => ({ partNumber, size })),
      ).toEqual([
        { partNumber: 1, size: FIVE_MIB },
        { partNumber: 2, size: 1000 },
      ]);

      await storage.completeMultipartUpload(key, uploadId, parts);

      expect(await storage.headObject(storage.videosBucket, key)).toBe(
        FIVE_MIB + 1000,
      );
    });

    it('should not fail when aborting an upload that was already aborted', async () => {
      const key = `${prefix}original`;
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');

      await storage.abortMultipartUpload(key, uploadId);

      await expect(
        storage.abortMultipartUpload(key, uploadId),
      ).resolves.toBeUndefined();
    });
  });

  describe('object operations', () => {
    it('should return null from headObject for a missing key', async () => {
      expect(
        await storage.headObject(storage.videosBucket, `${prefix}missing`),
      ).toBeNull();
    });

    it('should sign a GET that forces download with the given filename', async () => {
      const key = `${prefix}original`;
      const body = randomBytes(256);
      await storage.putObject(storage.videosBucket, key, body, 'video/mp4');

      const url = await storage.presignGetObject(
        storage.videosBucket,
        key,
        TTL_SECONDS,
        { attachmentFilename: 'abc123.mp4', signer: 'public' },
      );
      const response = await fetch(url);

      expect(response.status).toBe(200);
      expect(response.headers.get('content-disposition')).toBe(
        'attachment; filename="abc123.mp4"',
      );
      expect(Buffer.from(await response.arrayBuffer())).toEqual(body);
    });

    it('should delete every object under a prefix and nothing outside it', async () => {
      const inside = `${prefix}a/`;
      const outsideKey = `${prefix}b/keep.jpg`;
      for (const name of ['one', 'two', 'three']) {
        await storage.putObject(
          storage.thumbnailsBucket,
          `${inside}${name}`,
          randomBytes(16),
          'image/jpeg',
        );
      }
      await storage.putObject(
        storage.thumbnailsBucket,
        outsideKey,
        randomBytes(16),
        'image/jpeg',
      );

      const deleted = await storage.deletePrefix(
        storage.thumbnailsBucket,
        inside,
      );

      expect(deleted).toBe(3);
      expect(
        await storage.headObject(storage.thumbnailsBucket, `${inside}one`),
      ).toBeNull();
      expect(
        await storage.headObject(storage.thumbnailsBucket, outsideKey),
      ).toBe(16);
    });

    it('should serve a thumbnail anonymously through its public URL', async () => {
      const key = `${prefix}thumbnail.jpg`;
      await storage.putObject(
        storage.thumbnailsBucket,
        key,
        Buffer.from([0xff, 0xd8, 0xff]),
        'image/jpeg',
      );

      const response = await fetch(
        storage.publicObjectUrl(storage.thumbnailsBucket, key),
      );

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('image/jpeg');
    });
  });

  describe('endpoint split (TD-12)', () => {
    it('should sign URLs with the public endpoint and call storage through the internal one', async () => {
      const split = createTestStorageService({
        publicEndpoint: 'http://public.example.test:9000',
      });
      const key = `${prefix}original`;

      // The internal endpoint is the only one reachable: this call proves it is used.
      const uploadId = await split.createMultipartUpload(key, 'video/mp4');
      const partUrl = await split.presignUploadPart(
        key,
        uploadId,
        1,
        TTL_SECONDS,
      );
      const getUrl = await split.presignGetObject(
        split.videosBucket,
        key,
        TTL_SECONDS,
        { signer: 'public' },
      );
      const internalUrl = await split.presignGetObject(
        split.videosBucket,
        key,
        TTL_SECONDS,
        { signer: 'internal' },
      );

      expect(new URL(partUrl).host).toBe('public.example.test:9000');
      expect(new URL(getUrl).host).toBe('public.example.test:9000');
      expect(new URL(internalUrl).host).toBe(
        new URL(storage['config'].endpoint).host,
      );
      expect(split.publicObjectUrl('thumbnails', 'a/b.jpg')).toBe(
        'http://public.example.test:9000/thumbnails/a/b.jpg',
      );

      await split.abortMultipartUpload(key, uploadId);
      split.onModuleDestroy();
    });
  });
});
