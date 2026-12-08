import { registerAs } from '@nestjs/config';

/**
 * Object storage (S3 API). Two endpoints per phase-03-videos/TD-12:
 * `endpoint` is used for server-side calls (Compose service name);
 * `publicEndpoint` is used only to sign URLs fetched by clients.
 */
export default registerAs('storage', () => ({
  endpoint: process.env.STORAGE_ENDPOINT || 'http://minio:9000',
  publicEndpoint: process.env.STORAGE_PUBLIC_ENDPOINT || 'http://minio:9000',
  region: process.env.STORAGE_REGION || 'us-east-1',
  accessKey: process.env.STORAGE_ACCESS_KEY ?? '',
  secretKey: process.env.STORAGE_SECRET_KEY ?? '',
  videosBucket: process.env.STORAGE_VIDEOS_BUCKET || 'videos',
  thumbnailsBucket: process.env.STORAGE_THUMBNAILS_BUCKET || 'thumbnails',
}));
