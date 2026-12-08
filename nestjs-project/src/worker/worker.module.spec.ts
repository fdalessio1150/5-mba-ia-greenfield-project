import { Test } from '@nestjs/testing';
import { VideoJobsProcessor } from './video-jobs.processor';
import { WorkerModule } from './worker.module';

describe('WorkerModule', () => {
  it('should compile with the processor and its database, queue and storage wiring', async () => {
    const module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();

    expect(module.get(VideoJobsProcessor)).toBeInstanceOf(VideoJobsProcessor);
    await module.close();
  }, 30000);
});
