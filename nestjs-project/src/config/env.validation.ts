import * as Joi from 'joi';

export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  PORT: Joi.number().port().default(3000),
  DB_HOST: Joi.string().default('localhost'),
  DB_PORT: Joi.number().default(5432),
  DB_USERNAME: Joi.string().required(),
  DB_PASSWORD: Joi.string().required(),
  DB_NAME: Joi.string().required(),
  JWT_SECRET: Joi.string().required(),
  JWT_REFRESH_SECRET: Joi.string().required(),
  JWT_ACCESS_EXPIRATION: Joi.string().default('15m'),
  JWT_REFRESH_EXPIRATION: Joi.string().default('7d'),
  CONFIRMATION_TOKEN_EXPIRATION_HOURS: Joi.number().default(1),
  PASSWORD_RESET_TOKEN_EXPIRATION_HOURS: Joi.number().default(1),
  APP_URL: Joi.string().uri().default('http://localhost:3000'),
  MAIL_HOST: Joi.string().default('mailpit'),
  MAIL_PORT: Joi.number().default(1025),
  MAIL_FROM: Joi.string().default('"StreamTube" <noreply@streamtube.com>'),
  SWAGGER_ENABLED: Joi.string().valid('true', 'false').default('false'),

  // Object storage (phase-03-videos/TD-12)
  STORAGE_ENDPOINT: Joi.string().uri().default('http://minio:9000'),
  STORAGE_PUBLIC_ENDPOINT: Joi.string().uri().default('http://minio:9000'),
  STORAGE_REGION: Joi.string().default('us-east-1'),
  STORAGE_ACCESS_KEY: Joi.string().required(),
  STORAGE_SECRET_KEY: Joi.string().required(),
  STORAGE_VIDEOS_BUCKET: Joi.string().default('videos'),
  STORAGE_THUMBNAILS_BUCKET: Joi.string().default('thumbnails'),

  // Queue (phase-03-videos/TD-01)
  QUEUE_HOST: Joi.string().default('redis'),
  QUEUE_PORT: Joi.number().port().default(6379),
  QUEUE_PREFIX: Joi.string().default('bull'),

  // Video upload, delivery, processing and retention (phase-03-videos)
  VIDEO_MAX_SIZE_BYTES: Joi.number().integer().min(1).default(10737418240),
  // 5 MiB is the S3 minimum size for every part except the last one.
  VIDEO_PART_SIZE_BYTES: Joi.number().integer().min(5242880).default(67108864),
  VIDEO_UPLOAD_URL_TTL_SECONDS: Joi.number().integer().min(1).default(3600),
  VIDEO_STREAM_URL_TTL_SECONDS: Joi.number().integer().min(1).default(14400),
  VIDEO_DOWNLOAD_URL_TTL_SECONDS: Joi.number().integer().min(1).default(900),
  VIDEO_WORKER_URL_TTL_SECONDS: Joi.number().integer().min(1).default(900),
  VIDEO_JOB_ATTEMPTS: Joi.number().integer().min(1).default(3),
  VIDEO_JOB_BACKOFF_MS: Joi.number().integer().min(0).default(5000),
  VIDEO_WORKER_CONCURRENCY: Joi.number().integer().min(1).default(2),
  VIDEO_FFMPEG_TIMEOUT_MS: Joi.number().integer().min(1).default(120000),
  VIDEO_SWEEP_INTERVAL_MS: Joi.number().integer().min(1000).default(900000),
  VIDEO_ORPHAN_DRAFT_HOURS: Joi.number().integer().min(1).default(24),
  VIDEO_STUCK_PROCESSING_MINUTES: Joi.number().integer().min(1).default(30),
  VIDEO_STUCK_CLEANUP_MINUTES: Joi.number().integer().min(1).default(30),
  VIDEO_FAILED_ORIGINAL_RETENTION_DAYS: Joi.number()
    .integer()
    .min(1)
    .default(7),
});
