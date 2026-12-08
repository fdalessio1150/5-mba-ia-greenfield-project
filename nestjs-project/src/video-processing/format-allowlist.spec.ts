import type { VideoContentType } from '../videos/video.constants';
import { assertAllowed } from './format-allowlist';
import type { ParsedProbe } from './probe-parser';
import { VideoProcessingFailure } from './processing-failure';

const MP4 = 'mov,mp4,m4a,3gp,3g2,mj2';
const WEBM = 'matroska,webm';

function probe(
  container_format: string,
  video_codec: string,
  audio_codec: string | null,
  majorBrand: string | null = container_format === MP4 ? 'isom' : null,
): ParsedProbe {
  return {
    metadata: {
      duration_seconds: 3,
      width: 320,
      height: 240,
      video_codec,
      audio_codec,
      container_format,
      size_bytes: 1000,
      frame_rate: 25,
      bitrate: 1000,
    },
    majorBrand,
  };
}

function rejection(
  parsed: ParsedProbe,
  contentType: VideoContentType,
): VideoProcessingFailure {
  try {
    assertAllowed(parsed, contentType);
  } catch (error) {
    if (error instanceof VideoProcessingFailure) return error;
    throw error;
  }
  throw new Error('expected the format to be refused');
}

describe('assertAllowed', () => {
  it.each([
    ['MP4 H.264 + AAC', probe(MP4, 'h264', 'aac'), 'video/mp4'],
    ['MP4 H.264 + MP3', probe(MP4, 'h264', 'mp3'), 'video/mp4'],
    ['MP4 H.264 without audio', probe(MP4, 'h264', null), 'video/mp4'],
    ['WebM VP8 + Vorbis', probe(WEBM, 'vp8', 'vorbis'), 'video/webm'],
    ['WebM VP9 + Opus', probe(WEBM, 'vp9', 'opus'), 'video/webm'],
    ['WebM VP9 without audio', probe(WEBM, 'vp9', null), 'video/webm'],
  ] as const)('should accept %s', (_label, parsed, contentType) => {
    expect(() => assertAllowed(parsed, contentType)).not.toThrow();
  });

  it.each([
    ['HEVC in MP4', probe(MP4, 'hevc', 'aac'), 'video/mp4'],
    ['AV1 in MP4', probe(MP4, 'av1', 'aac'), 'video/mp4'],
    ['AV1 in WebM', probe(WEBM, 'av1', 'opus'), 'video/webm'],
    ['MOV (QuickTime brand)', probe(MP4, 'h264', 'aac', 'qt'), 'video/mp4'],
    ['ProRes MOV', probe(MP4, 'prores', 'pcm_s16le', 'qt'), 'video/mp4'],
    ['Opus audio in MP4', probe(MP4, 'h264', 'opus'), 'video/mp4'],
    ['AAC audio in WebM', probe(WEBM, 'vp9', 'aac'), 'video/webm'],
    ['WebM declared as video/mp4', probe(WEBM, 'vp9', 'opus'), 'video/mp4'],
    ['MP4 declared as video/webm', probe(MP4, 'h264', 'aac'), 'video/webm'],
  ] as const)('should refuse %s', (_label, parsed, contentType) => {
    const failure = rejection(parsed, contentType);

    expect(failure.reason).toBe('UNSUPPORTED_FORMAT');
    expect(failure.deterministic).toBe(true);
  });
});
