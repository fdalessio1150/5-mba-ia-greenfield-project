import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateVideos1796597604181 implements MigrationInterface {
  name = 'CreateVideos1796597604181';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "videos" ("id" uuid NOT NULL, "public_id" character varying(11) NOT NULL, "channel_id" uuid NOT NULL, "title" character varying(100) NOT NULL, "status" character varying(20) NOT NULL DEFAULT 'draft', "error_reason" character varying(50), "content_type" character varying(50) NOT NULL, "declared_size" bigint NOT NULL, "part_size" integer NOT NULL, "part_count" integer NOT NULL, "upload_id" character varying(255), "storage_key" character varying(255), "thumbnail_key" character varying(255), "duration_seconds" numeric(12,3), "width" integer, "height" integer, "video_codec" character varying(20), "audio_codec" character varying(20), "container_format" character varying(50), "size_bytes" bigint, "frame_rate" numeric(8,3), "bitrate" bigint, "status_changed_at" TIMESTAMP NOT NULL DEFAULT now(), "deleted_at" TIMESTAMP, "created_at" TIMESTAMP NOT NULL DEFAULT now(), "updated_at" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "UQ_videos_public_id" UNIQUE ("public_id"), CONSTRAINT "CHK_videos_status" CHECK ("status" IN ('draft', 'processing', 'ready', 'error')), CONSTRAINT "PK_e4c86c0cf95aff16e9fb8220f6b" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_videos_status_status_changed_at" ON "videos" ("status", "status_changed_at") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_videos_channel_id" ON "videos" ("channel_id") `,
    );
    await queryRunner.query(
      `ALTER TABLE "videos" ADD CONSTRAINT "FK_023a8e4f3f1a34ff3d8ca04a4cc" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "videos" DROP CONSTRAINT "FK_023a8e4f3f1a34ff3d8ca04a4cc"`,
    );
    await queryRunner.query(`DROP INDEX "public"."IDX_videos_channel_id"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_videos_status_status_changed_at"`,
    );
    await queryRunner.query(`DROP TABLE "videos"`);
  }
}
