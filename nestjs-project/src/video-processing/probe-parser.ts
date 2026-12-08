import { VideoProcessingFailure } from './processing-failure';

/** The nine metadata columns written when a video becomes `ready` (TD-06). */
export interface VideoMetadata {
  duration_seconds: number;
  width: number;
  height: number;
  video_codec: string;
  audio_codec: string | null;
  container_format: string;
  size_bytes: number | null;
  frame_rate: number | null;
  bitrate: number | null;
}

export interface ParsedProbe {
  metadata: VideoMetadata;
  /** `format.tags.major_brand` (`isom`, `mp42`, `qt  `…), to tell MP4 from MOV. */
  majorBrand: string | null;
}

interface ProbeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  duration?: string;
  disposition?: { attached_pic?: number };
  tags?: { rotate?: string };
  side_data_list?: { rotation?: number }[];
}

interface ProbeOutput {
  streams?: ProbeStream[];
  format?: {
    format_name?: string;
    duration?: string;
    size?: string;
    bit_rate?: string;
    tags?: { major_brand?: string };
  };
}

/**
 * Turns `ffprobe -print_format json -show_format -show_streams` output into
 * the metadata columns. Pure: no I/O, so it is unit-tested with fixtures.
 */
export function parseProbe(output: unknown): ParsedProbe {
  const probe = (output ?? {}) as ProbeOutput;
  const streams = probe.streams ?? [];
  const video = streams.find(
    (stream) =>
      stream.codec_type === 'video' && stream.disposition?.attached_pic !== 1,
  );
  if (!video?.codec_name || !video.width || !video.height) {
    throw VideoProcessingFailure.deterministic(
      'NO_VIDEO_STREAM',
      'No video stream found',
    );
  }
  const audio = streams.find((stream) => stream.codec_type === 'audio');

  const duration = toNumber(probe.format?.duration ?? video.duration);
  if (duration === null || duration <= 0) {
    throw VideoProcessingFailure.deterministic(
      'CORRUPT_FILE',
      'Missing or non-positive duration',
    );
  }

  const quarterTurn = Math.abs(rotationOf(video)) % 180 === 90;
  return {
    metadata: {
      duration_seconds: round3(duration),
      width: quarterTurn ? video.height : video.width,
      height: quarterTurn ? video.width : video.height,
      video_codec: video.codec_name,
      audio_codec: audio?.codec_name ?? null,
      container_format: probe.format?.format_name ?? '',
      size_bytes: toInteger(probe.format?.size),
      frame_rate:
        parseRate(video.avg_frame_rate) ?? parseRate(video.r_frame_rate),
      bitrate: toInteger(probe.format?.bit_rate),
    },
    majorBrand: probe.format?.tags?.major_brand?.trim() || null,
  };
}

/** Display-matrix side data (ffmpeg ≥ 5) or the legacy `rotate` tag. */
function rotationOf(stream: ProbeStream): number {
  const fromSideData = stream.side_data_list?.find(
    (data) => typeof data.rotation === 'number',
  )?.rotation;
  if (fromSideData !== undefined) return fromSideData;
  return toNumber(stream.tags?.rotate) ?? 0;
}

/** `"30000/1001"` → 29.97; `"0/0"` or missing → null. */
function parseRate(rate: string | undefined): number | null {
  if (!rate) return null;
  const [numerator, denominator] = rate.split('/').map(Number);
  if (!numerator || !denominator) return null;
  return round3(numerator / denominator);
}

function toNumber(value: string | undefined): number | null {
  if (value === undefined || value === '' || value === 'N/A') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toInteger(value: string | undefined): number | null {
  const parsed = toNumber(value);
  return parsed === null ? null : Math.round(parsed);
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
