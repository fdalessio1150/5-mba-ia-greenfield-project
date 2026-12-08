import { ApiProperty } from '@nestjs/swagger';
import { UploadPartUrlDto } from './upload-part-url.dto';
import { UploadedPartDto } from './uploaded-part.dto';

export class UploadStateResponseDto {
  /** Public 11-character id of the video. */
  public_id: string;

  @ApiProperty({ enum: ['draft'] })
  status: 'draft';

  part_size: number;

  part_count: number;

  /** Parts storage already holds with the planned size (read from storage). */
  uploaded_parts: UploadedPartDto[];

  /** Parts still to send — absent or with the wrong size — with fresh URLs. */
  missing_parts: UploadPartUrlDto[];

  /** When the new part URLs expire (ISO-8601). */
  url_expires_at: string;
}
