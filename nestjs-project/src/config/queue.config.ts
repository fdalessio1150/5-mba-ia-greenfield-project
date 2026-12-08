import { registerAs } from '@nestjs/config';

/** Redis connection used by BullMQ (phase-03-videos/TD-01). */
export default registerAs('queue', () => ({
  host: process.env.QUEUE_HOST || 'redis',
  port: parseInt(process.env.QUEUE_PORT || '6379', 10),
  // Key prefix of every queue. The test suites run under their own prefix
  // (src/test/setup-env.ts), so the Compose worker never takes their jobs.
  prefix: process.env.QUEUE_PREFIX || 'bull',
}));
