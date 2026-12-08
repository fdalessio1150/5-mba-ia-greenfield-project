import { DataSource } from 'typeorm';
import { User } from '../users/entities/user.entity';
import { Channel } from '../channels/entities/channel.entity';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { CreateUsersAndChannels1775687773260 } from './migrations/1775687773260-CreateUsersAndChannels';
import { CreateAuthTokens1777579850478 } from './migrations/1777579850478-CreateAuthTokens';
import { CreateVideos1796597604181 } from './migrations/1796597604181-CreateVideos';
import { Video } from '../videos/entities/video.entity';
import { createTestDataSource } from '../test/create-test-data-source';

const MANAGED_TABLES = [
  'users',
  'channels',
  'refresh_tokens',
  'verification_tokens',
  'videos',
];

// Enum types created by the migrations. Dropping the tables does not drop these,
// and the migrations issue bare `CREATE TYPE` (no IF NOT EXISTS) — so a leftover
// type makes `runMigrations()` fail with "type already exists" whenever this
// suite runs against an already-migrated database.
const MANAGED_TYPES = ['verification_tokens_type_enum'];

describe('Database migrations (integration)', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = createTestDataSource(
      [User, Channel, RefreshToken, VerificationToken, Video],
      {
        synchronize: false,
        migrations: [
          CreateUsersAndChannels1775687773260,
          CreateAuthTokens1777579850478,
          CreateVideos1796597604181,
        ],
      },
    );

    await dataSource.initialize();

    // Sequential, not Promise.all: concurrent `DROP TABLE ... CASCADE` on
    // FK-linked tables takes ACCESS EXCLUSIVE locks in nondeterministic order
    // and deadlocks.
    for (const table of [...MANAGED_TABLES, 'migrations']) {
      await dataSource.query(`DROP TABLE IF EXISTS "${table}" CASCADE`);
    }
    for (const type of MANAGED_TYPES) {
      await dataSource.query(`DROP TYPE IF EXISTS "${type}" CASCADE`);
    }
  });

  afterAll(async () => {
    // The last test undoes the last migration, leaving the videos table missing.
    // Re-apply so the shared DB is fully migrated when subsequent suites run.
    // `finally` is load-bearing: if the re-apply throws, an undestroyed
    // DataSource keeps a pg handle open and Jest never exits — the whole run
    // hangs with no output instead of reporting the failure.
    try {
      await dataSource.runMigrations();
    } finally {
      await dataSource.destroy();
    }
  });

  it('should apply all migrations and create all managed tables', async () => {
    const ranMigrations = await dataSource.runMigrations();

    expect(ranMigrations).toHaveLength(3);

    const result = await dataSource.query<{ table_name: string }[]>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])
       ORDER BY table_name`,
      [MANAGED_TABLES],
    );
    const tableNames = result.map((r) => r.table_name);
    expect(tableNames).toEqual([
      'channels',
      'refresh_tokens',
      'users',
      'verification_tokens',
      'videos',
    ]);
  });

  it('should create the videos constraints and indexes', async () => {
    const constraints = await dataSource.query<
      { conname: string; contype: string }[]
    >(
      `SELECT conname, contype FROM pg_constraint
       WHERE conrelid = 'videos'::regclass
       ORDER BY conname`,
    );
    expect(constraints).toEqual(
      expect.arrayContaining([
        { conname: 'CHK_videos_status', contype: 'c' },
        { conname: 'UQ_videos_public_id', contype: 'u' },
        expect.objectContaining({ contype: 'f' }),
        expect.objectContaining({ contype: 'p' }),
      ]),
    );

    const indexes = await dataSource.query<{ indexdef: string }[]>(
      `SELECT indexdef FROM pg_indexes WHERE tablename = 'videos'`,
    );
    const definitions = indexes.map((i) => i.indexdef);
    expect(definitions).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          '"IDX_videos_channel_id" ON public.videos USING btree (channel_id)',
        ),
        expect.stringContaining(
          '"IDX_videos_status_status_changed_at" ON public.videos USING btree (status, status_changed_at)',
        ),
      ]),
    );
  });

  it('should revert the last migration and remove the videos table', async () => {
    await dataSource.undoLastMigration();

    const result = await dataSource.query<{ table_name: string }[]>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])
       ORDER BY table_name`,
      [MANAGED_TABLES],
    );
    expect(result.map((r) => r.table_name)).toEqual([
      'channels',
      'refresh_tokens',
      'users',
      'verification_tokens',
    ]);
  });
});
