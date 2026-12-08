import type { VideoContentType } from '../videos/video.constants';
import type { ParsedProbe } from './probe-parser';
import { VideoProcessingFailure } from './processing-failure';

interface ContainerRule {
  /** Name that must appear in ffprobe's comma-separated `format_name`. */
  formatName: string;
  videoCodecs: readonly string[];
  /** Audio is optional; when present it must be one of these. */
  audioCodecs: readonly string[];
}

/** Accepted combinations (phase-03-videos/TD-15). */
const RULES: Record<VideoContentType, ContainerRule> = {
  'video/mp4': {
    formatName: 'mp4',
    videoCodecs: ['h264'],
    audioCodecs: ['aac', 'mp3'],
  },
  'video/webm': {
    formatName: 'webm',
    videoCodecs: ['vp8', 'vp9'],
    audioCodecs: ['opus', 'vorbis'],
  },
};

/** QuickTime's brand: ffprobe reports MOV with the same `format_name` as MP4. */
const QUICKTIME_BRAND = 'qt';

/**
 * Throws UNSUPPORTED_FORMAT unless the probed container and codecs are on the
 * allowlist and the container matches the declared `content_type`.
 */
export function assertAllowed(
  probe: ParsedProbe,
  contentType: VideoContentType,
): void {
  const rule = RULES[contentType];
  const { container_format, video_codec, audio_codec } = probe.metadata;
  const formats = container_format.split(',');
  const problems: string[] = [];

  if (!formats.includes(rule.formatName)) {
    problems.push(`container ${container_format} is not ${contentType}`);
  }
  if (contentType === 'video/mp4' && probe.majorBrand === QUICKTIME_BRAND) {
    problems.push('QuickTime (MOV) container');
  }
  if (!rule.videoCodecs.includes(video_codec)) {
    problems.push(`video codec ${video_codec}`);
  }
  if (audio_codec !== null && !rule.audioCodecs.includes(audio_codec)) {
    problems.push(`audio codec ${audio_codec}`);
  }

  if (problems.length > 0) {
    throw VideoProcessingFailure.deterministic(
      'UNSUPPORTED_FORMAT',
      `Unsupported format: ${problems.join('; ')}`,
    );
  }
}
