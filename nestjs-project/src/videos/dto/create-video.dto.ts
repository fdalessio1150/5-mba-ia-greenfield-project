import { IsIn, IsInt, IsString, Length, Max, Min } from 'class-validator';
import {
  VIDEO_CONTENT_TYPES,
  VIDEO_MAX_SIZE_BYTES,
  type VideoContentType,
} from '../video.constants';

export class CreateVideoDto {
  /** Video title, 1 to 100 characters. */
  @IsString()
  @Length(1, 100)
  title: string;

  /** Byte size of the file that will be uploaded, up to 10 GiB. */
  @IsInt()
  @Min(1)
  @Max(VIDEO_MAX_SIZE_BYTES)
  size_bytes: number;

  /** Container of the file: `video/mp4` or `video/webm`. */
  @IsIn(VIDEO_CONTENT_TYPES)
  content_type: VideoContentType;
}
