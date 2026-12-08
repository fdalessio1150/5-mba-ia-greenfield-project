import { ApiProperty } from '@nestjs/swagger';
import { UploadPartUrlDto } from './upload-part-url.dto';

export class CreateVideoResponseDto {
  /** Public 11-character id of the video. */
  public_id: string;

  @ApiProperty({ enum: ['draft'] })
  status: 'draft';

  /** Bytes per part; every part except the last carries exactly this many. */
  part_size: number;

  part_count: number;

  /** One presigned `UploadPart` URL per part. */
  parts: UploadPartUrlDto[];

  /** When the part URLs expire (ISO-8601). */
  url_expires_at: string;
}
