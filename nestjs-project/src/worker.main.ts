import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker/worker.module';

/**
 * Entry point of the video worker (phase-03-videos/TD-04): same image and
 * code as the API, but an application context without HTTP that only
 * consumes the `videos` queue. Shutdown hooks let SIGTERM close the BullMQ
 * worker, which waits for the jobs in flight.
 */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();
  new Logger('Worker').log('Video worker consuming the videos queue');
}
void bootstrap();
