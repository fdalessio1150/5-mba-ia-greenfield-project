import { ApiProperty } from '@nestjs/swagger';
import {
  VIDEO_ERROR_REASONS,
  VIDEO_STATUSES,
  type VideoErrorReason,
  type VideoStatus,
} from '../video.constants';

export class VideoStatusResponseDto {
  /** Public 11-character id of the video. */
  public_id: string;

  @ApiProperty({ enum: VIDEO_STATUSES })
  status: VideoStatus;

  /** Why processing failed; `null` unless `status` is `error`. */
  @ApiProperty({ enum: VIDEO_ERROR_REASONS, nullable: true, type: String })
  error_reason: VideoErrorReason | null;
}
