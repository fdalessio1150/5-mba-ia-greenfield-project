import * as Joi from 'joi';
import { envValidationSchema } from './env.validation';

const requiredEnv = {
  DB_USERNAME: 'user',
  DB_PASSWORD: 'pass',
  DB_NAME: 'db',
  JWT_SECRET: 'secret',
  JWT_REFRESH_SECRET: 'refresh-secret',
  STORAGE_ACCESS_KEY: 'access',
  STORAGE_SECRET_KEY: 'secret',
};

const validate = (
  env: Record<string, string>,
): Joi.ValidationResult<Record<string, string>> =>
  envValidationSchema.validate(
    { ...requiredEnv, ...env },
    { allowUnknown: true, abortEarly: false },
  );

describe('envValidationSchema — SWAGGER_ENABLED', () => {
  it('should reject SWAGGER_ENABLED with an invalid value', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'invalid' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('SWAGGER_ENABLED');
  });

  it('should accept SWAGGER_ENABLED=true', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'true' });
    expect(error).toBeUndefined();
  });

  it('should accept SWAGGER_ENABLED=false', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'false' });
    expect(error).toBeUndefined();
  });

  it('should apply default false when SWAGGER_ENABLED is not set', () => {
    const result = validate({});
    expect(result.error).toBeUndefined();
    // ValidationResult is a discriminated union: `value` is only typed on the
    // error-free branch. Narrow instead of casting, so a future regression
    // fails loudly here rather than silently reading from `any`.
    if (result.error) throw result.error;
    expect(result.value.SWAGGER_ENABLED).toBe('false');
  });
});

describe('envValidationSchema — phase-03 storage, queue and video variables', () => {
  it('should apply the documented defaults when the variables are not set', () => {
    const result = validate({});
    if (result.error) throw result.error;
    expect(result.value).toMatchObject({
      STORAGE_ENDPOINT: 'http://minio:9000',
      STORAGE_PUBLIC_ENDPOINT: 'http://minio:9000',
      STORAGE_REGION: 'us-east-1',
      STORAGE_VIDEOS_BUCKET: 'videos',
      STORAGE_THUMBNAILS_BUCKET: 'thumbnails',
      QUEUE_HOST: 'redis',
      QUEUE_PORT: 6379,
      QUEUE_PREFIX: 'bull',
      VIDEO_MAX_SIZE_BYTES: 10737418240,
      VIDEO_PART_SIZE_BYTES: 67108864,
      VIDEO_UPLOAD_URL_TTL_SECONDS: 3600,
      VIDEO_STREAM_URL_TTL_SECONDS: 14400,
      VIDEO_DOWNLOAD_URL_TTL_SECONDS: 900,
      VIDEO_WORKER_URL_TTL_SECONDS: 900,
      VIDEO_JOB_ATTEMPTS: 3,
      VIDEO_JOB_BACKOFF_MS: 5000,
      VIDEO_WORKER_CONCURRENCY: 2,
      VIDEO_FFMPEG_TIMEOUT_MS: 120000,
      VIDEO_SWEEP_INTERVAL_MS: 900000,
      VIDEO_ORPHAN_DRAFT_HOURS: 24,
      VIDEO_STUCK_PROCESSING_MINUTES: 30,
      VIDEO_STUCK_CLEANUP_MINUTES: 30,
      VIDEO_FAILED_ORIGINAL_RETENTION_DAYS: 7,
    });
  });

  it('should reject VIDEO_PART_SIZE_BYTES below the 5 MiB S3 minimum', () => {
    const { error } = validate({ VIDEO_PART_SIZE_BYTES: '5242879' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('VIDEO_PART_SIZE_BYTES');
  });

  it('should accept VIDEO_PART_SIZE_BYTES at exactly 5 MiB', () => {
    const { error } = validate({ VIDEO_PART_SIZE_BYTES: '5242880' });
    expect(error).toBeUndefined();
  });

  it('should require the storage credentials', () => {
    const { error } = envValidationSchema.validate(
      {
        ...requiredEnv,
        STORAGE_ACCESS_KEY: undefined,
        STORAGE_SECRET_KEY: undefined,
      },
      { allowUnknown: true, abortEarly: false },
    );
    expect(error).toBeDefined();
    expect(error!.message).toContain('STORAGE_ACCESS_KEY');
    expect(error!.message).toContain('STORAGE_SECRET_KEY');
  });
});
