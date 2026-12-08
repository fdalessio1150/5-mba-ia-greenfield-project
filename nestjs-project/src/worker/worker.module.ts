import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { configModuleOptions } from '../config/config-module.options';
import databaseConfig from '../config/database.config';
import { buildTypeOrmOptions } from '../database/typeorm-options';
import { QueueModule } from '../queue/queue.module';
import { User } from '../users/entities/user.entity';
import { VideoJobsModule } from '../video-jobs/video-jobs.module';
import { VideoMaintenanceModule } from '../video-maintenance/video-maintenance.module';
import { VideoProcessingModule } from '../video-processing/video-processing.module';
import { VideoJobsProcessor } from './video-jobs.processor';

/**
 * Root module of the video worker process (`src/worker.main.ts`): no HTTP,
 * only the queue consumer and what it needs (phase-03-videos/TD-04). This is
 * the only module that declares a `@Processor`, so the API never consumes jobs.
 */
@Module({
  imports: [
    ConfigModule.forRoot(configModuleOptions),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [databaseConfig.KEY],
      useFactory: buildTypeOrmOptions,
    }),
    // `autoLoadEntities` only sees `Video` here; its relation graph
    // (Video → Channel ↔ User) must be registered for the metadata to build.
    TypeOrmModule.forFeature([Channel, User]),
    QueueModule,
    VideoJobsModule,
    VideoProcessingModule,
    VideoMaintenanceModule,
  ],
  providers: [VideoJobsProcessor],
})
export class WorkerModule {}
