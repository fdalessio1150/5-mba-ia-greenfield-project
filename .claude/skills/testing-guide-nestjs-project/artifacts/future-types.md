> Part of the `testing-guide-nestjs-project` skill (see `../SKILL.md`).

# Future Types

Proactive guidance for NestJS artifact types not yet present in the project but likely to be added based on the project plan (authentication, video processing, email, queues). Queue processors have since been added (Phase 03); their section below records the pattern in use.

---

## Custom Decorators (`*.decorator.ts`)

Custom decorators in NestJS are typically parameter decorators (e.g., `@CurrentUser()`) or composition decorators (combining multiple decorators into one).

**What to test:**
- Parameter decorators that extract data from the request context
- Composition decorators that combine multiple decorators

**Layer assignment:**
- **Parameter decorators** (e.g., `@CurrentUser()`): **E2E only** — test that the extracted value is correctly passed to the handler by testing the endpoint response
- **Composition decorators** (e.g., `@Public()` combining `@SetMetadata()` + others): **Skip** — these are declarative wrappers; test the behavior they enable via E2E

**When to skip:** Most custom decorators are thin wrappers around `createParamDecorator()` or `applyDecorators()` — they have no testable logic.

---

## Event Listeners / Handlers

If the project adopts NestJS's `@nestjs/event-emitter` for internal events (e.g., "user registered" triggers channel creation):

**What to test:**
- Event handler correctly processes the event data
- Side effects (DB writes, emails, queue publishing) occur as expected

**Layer assignment:**
- **Handlers with business logic**: Unit (mock dependencies) + Integration (real DB/external systems)
- **Handlers with only side effects**: Integration (real systems)

**Setup pattern:**
```typescript
// Test the handler directly by calling its method, not by emitting the event
// Event emission is framework behavior; the handler's logic is your code
describe('UserRegisteredHandler', () => {
  it('should create a channel for the new user', async () => {
    await handler.handleUserRegistered({ userId: 'u1', email: 'test@x.com' });
    // Assert channel was created in the database
  });
});
```

---

## Queue Consumers / Processors — present since Phase 03

No longer a future type. The project has one BullMQ processor, `VideoJobsProcessor` (`src/worker/video-jobs.processor.ts`, `@Processor` on the `videos` queue, extending `WorkerHost`), loaded only by the worker entry point (`WorkerModule`). It dispatches on `job.name` (`process-video`, `cleanup-video`, `reconcile-videos`) and delegates the work to services. Jobs are added by `VideoJobsProducer` (`src/video-jobs/`). Redis/BullMQ test setup (the `test` queue prefix, cleanup order, `QueueEvents`) is in `references/external-systems.md` → Message Queue.

**What to test:**
- Dispatch — each job name reaches its service; an unknown name fails without retrying
- Failure classification — a deterministic failure marks the video failed at once and throws `UnrecoverableError` (no retry); a transient one is rethrown so BullMQ retries, and is marked failed only on the last attempt (`attemptsMade + 1 >= attempts`)
- The `@OnWorkerEvent('failed')` listener logs and never throws
- Producer contract — `jobId`, attempts and backoff, a duplicate `jobId` ignored, requeue of a terminal job
- The whole pipeline — a job taken from the queue leaves the database and storage in their final state

**Layer assignment:**
- **Processor (routing and classification)**: Unit — mock the services at the boundary and call `process(job)` with a hand-built `Job` (`src/worker/video-jobs.processor.spec.ts`)
- **Services the processor calls**: their own tests (Unit for branching, Integration with real DB, MinIO and ffmpeg) — see `artifacts/services.md`
- **Producer**: Integration against the Compose `redis` (`src/video-jobs/video-jobs.producer.integration-spec.ts`)
- **Pipeline**: Integration that boots `WorkerModule` in-process (`app.init()` starts consuming) and waits for the job outcome with `QueueEvents`, never with sleeps (`src/worker/video-pipeline.integration-spec.ts`)
- **Module**: compilation test (`src/worker/worker.module.spec.ts`)
- **Periodic jobs**: the project uses a BullMQ job scheduler (`reconcile-videos`), not `@nestjs/schedule`. Test the registration against Redis (two boots leave one scheduler, `src/video-maintenance/video-maintenance.module.integration-spec.ts`) and the sweep as a regular service

**Setup pattern (unit):**
```typescript
// Call process() directly with a minimal Job; queue delivery is BullMQ's job
function buildJob(attemptsMade = 0, attempts = 3): Job<VideoJobData> {
  return {
    name: VIDEO_JOBS.PROCESS,
    data: { videoId: 'video-1' },
    attemptsMade,
    opts: { attempts },
  } as unknown as Job<VideoJobData>;
}

it('should mark a deterministic failure at once and stop retrying', async () => {
  processing.process.mockRejectedValue(
    VideoProcessingFailure.deterministic('CORRUPT_FILE', 'bad input'),
  );

  await expect(processor.process(buildJob())).rejects.toBeInstanceOf(
    UnrecoverableError,
  );
  expect(processing.markFailed).toHaveBeenCalledWith('video-1', 'CORRUPT_FILE');
});
```

---

## Scheduled Tasks (Cron)

If the project adds `@nestjs/schedule` for periodic tasks:

**What to test:**
- The scheduled method's logic executes correctly
- Side effects (cleanup, reports, notifications) work as expected

**Layer assignment:**
- Test the method directly as a regular service method (Unit and/or Integration)
- Do NOT test that the cron schedule triggers — trust `@nestjs/schedule`

---

## Health Checks

If the project adds `@nestjs/terminus` for health endpoints:

**What to test:**
- Health endpoint returns 200 when all services are healthy
- Health endpoint returns 503 when a dependency is down

**Layer assignment:** **E2E** — test the `/health` endpoint with supertest

---

## Config Validation

If the project adds `@nestjs/config` with schema validation (e.g., Joi or class-validator):

**What to test:**
- App fails to start with missing required env vars
- App fails to start with invalid env var values

**Layer assignment:** **Unit** (module compilation) — the module should fail to compile with bad config
