import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../../src/app.module';
import { DomainExceptionFilter } from '../../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../../src/common/filters/validation-exception.filter';
import { MailService } from '../../src/mail/mail.service';
import { StorageService } from '../../src/storage/storage.service';
import { Video } from '../../src/videos/entities/video.entity';

/** Boots AppModule with the global pipe and filters that `main.ts` installs. */
export async function createE2eApp(): Promise<INestApplication<App>> {
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleFixture.createNestApplication<INestApplication<App>>();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(
    new DomainExceptionFilter(),
    new ValidationExceptionFilter(),
  );
  await app.init();
  return app;
}

export interface LoggedInUser {
  accessToken: string;
  userId: string;
  channelId: string;
}

/** Registers, confirms and logs in a user; also resolves the user's channel. */
export async function registerConfirmAndLogin(
  app: INestApplication<App>,
  email: string,
  password = 'password123',
): Promise<LoggedInUser> {
  let confirmationToken = '';
  jest
    .spyOn(app.get(MailService), 'sendConfirmationEmail')
    .mockImplementationOnce((_email: string, _name: string, token: string) => {
      confirmationToken = token;
      return Promise.resolve();
    });

  const server = app.getHttpServer();
  await request(server).post('/auth/register').send({ email, password });
  await request(server)
    .get('/auth/confirm-email')
    .query({ token: confirmationToken });
  const login = await request(server)
    .post('/auth/login')
    .send({ email, password });
  const accessToken = (login.body as { access_token?: string }).access_token;
  if (!accessToken) {
    throw new Error(
      `registerConfirmAndLogin: login failed for ${email} (status ${login.status})`,
    );
  }

  const [row] = await app
    .get(DataSource)
    .query<{ user_id: string; channel_id: string }[]>(
      `SELECT u.id AS user_id, c.id AS channel_id
       FROM users u JOIN channels c ON c.user_id = u.id
       WHERE u.email = $1`,
      [email],
    );
  return { accessToken, userId: row.user_id, channelId: row.channel_id };
}

/**
 * Aborts every open multipart upload and deletes the given channels' objects
 * from both buckets, so suites leave nothing behind in storage.
 */
export async function cleanupVideoStorage(
  app: INestApplication<App>,
  channelIds: string[],
): Promise<void> {
  const storage = app.get(StorageService);
  const videos = await app
    .get(DataSource)
    .getRepository(Video)
    .find({ withDeleted: true });
  for (const video of videos) {
    if (video.storage_key && video.upload_id) {
      await storage.abortMultipartUpload(video.storage_key, video.upload_id);
    }
  }
  for (const channelId of channelIds) {
    await storage.deletePrefix(storage.videosBucket, `${channelId}/`);
    await storage.deletePrefix(storage.thumbnailsBucket, `${channelId}/`);
  }
}
