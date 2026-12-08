import { ApiProperty } from '@nestjs/swagger';
import { VIDEO_STATUSES, type VideoStatus } from '../video.constants';

export class CompleteUploadResponseDto {
  /** Public 11-character id of the video. */
  public_id: string;

  /** `processing`, or the current status on an idempotent retry. */
  @ApiProperty({ enum: VIDEO_STATUSES })
  status: VideoStatus;
}
