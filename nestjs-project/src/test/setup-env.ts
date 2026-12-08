/**
 * Jest setup, run after `dotenv/config` in every suite (unit, integration
 * and e2e). The tests share Redis with the Compose `nestjs-worker`; a queue
 * prefix of their own keeps that worker from taking the jobs they enqueue
 * and inspect. `@nestjs/config` never overrides a variable already set.
 */
process.env.QUEUE_PREFIX = 'test';
