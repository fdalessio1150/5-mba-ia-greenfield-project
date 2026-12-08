import { ApiProperty } from '@nestjs/swagger';

export class VideoChannelDto {
  /** Public handle of the channel. */
  nickname: string;

  name: string;
}

export class VideoDetailsResponseDto {
  /** Public 11-character id of the video. */
  public_id: string;

  title: string;

  @ApiProperty({ enum: ['ready'] })
  status: 'ready';

  /** Duration in seconds, millisecond precision. */
  duration_seconds: number;

  /** Display width in pixels, already oriented (rotation applied). */
  width: number;

  /** Display height in pixels, already oriented (rotation applied). */
  height: number;

  /** e.g. `h264`, `vp9`. */
  video_codec: string;

  /** e.g. `aac`, `opus`; `null` for a video without audio. */
  @ApiProperty({ nullable: true, type: String })
  audio_codec: string | null;

  /** Container as reported by ffprobe, e.g. `mov,mp4,m4a,3gp,3g2,mj2`. */
  container_format: string;

  /** Size of the stored original in bytes. */
  size_bytes: number;

  /** Frames per second. */
  frame_rate: number;

  /** Overall bitrate in bits per second. */
  bitrate: number;

  /** Unsigned URL of the thumbnail in the public `thumbnails` bucket. */
  thumbnail_url: string;

  channel: VideoChannelDto;

  /** Creation time (ISO-8601). */
  created_at: string;
}
