import { parseProbe } from './probe-parser';
import { VideoProcessingFailure } from './processing-failure';

function videoStream(overrides: Record<string, unknown> = {}) {
  return {
    codec_type: 'video',
    codec_name: 'h264',
    width: 320,
    height: 240,
    avg_frame_rate: '25/1',
    r_frame_rate: '25/1',
    disposition: { attached_pic: 0 },
    ...overrides,
  };
}

const AAC_STREAM = { codec_type: 'audio', codec_name: 'aac' };

function probe(streams: unknown[], format: Record<string, unknown> = {}) {
  return {
    streams,
    format: {
      format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
      duration: '3.000000',
      size: '25789',
      bit_rate: '68770',
      tags: { major_brand: 'isom' },
      ...format,
    },
  };
}

function failureOf(fn: () => unknown): VideoProcessingFailure {
  try {
    fn();
  } catch (error) {
    if (error instanceof VideoProcessingFailure) return error;
    throw error;
  }
  throw new Error('expected a VideoProcessingFailure');
}

describe('parseProbe', () => {
  it('should extract the nine columns of a landscape MP4', () => {
    const { metadata, majorBrand } = parseProbe(
      probe([videoStream(), AAC_STREAM]),
    );

    expect(metadata).toEqual({
      duration_seconds: 3,
      width: 320,
      height: 240,
      video_codec: 'h264',
      audio_codec: 'aac',
      container_format: 'mov,mp4,m4a,3gp,3g2,mj2',
      size_bytes: 25789,
      frame_rate: 25,
      bitrate: 68770,
    });
    expect(majorBrand).toBe('isom');
  });

  it('should swap width and height for a 90° display-matrix rotation', () => {
    const { metadata } = parseProbe(
      probe([videoStream({ side_data_list: [{ rotation: 90 }] })]),
    );

    expect(metadata.width).toBe(240);
    expect(metadata.height).toBe(320);
  });

  it.each([-90, 270])('should also swap for a %i° rotation', (rotation) => {
    const { metadata } = parseProbe(
      probe([videoStream({ side_data_list: [{ rotation }] })]),
    );

    expect(metadata.width).toBeLessThan(metadata.height);
  });

  it('should read the legacy rotate tag', () => {
    const { metadata } = parseProbe(
      probe([videoStream({ tags: { rotate: '270' } })]),
    );

    expect([metadata.width, metadata.height]).toEqual([240, 320]);
  });

  it('should keep dimensions for a 180° rotation', () => {
    const { metadata } = parseProbe(
      probe([videoStream({ side_data_list: [{ rotation: 180 }] })]),
    );

    expect([metadata.width, metadata.height]).toEqual([320, 240]);
  });

  it('should leave audio_codec null when there is no audio stream', () => {
    const { metadata } = parseProbe(probe([videoStream()]));

    expect(metadata.audio_codec).toBeNull();
  });

  it('should compute fractional frame rates', () => {
    const { metadata } = parseProbe(
      probe([videoStream({ avg_frame_rate: '30000/1001' })]),
    );

    expect(metadata.frame_rate).toBe(29.97);
  });

  it('should fall back to r_frame_rate when avg_frame_rate is 0/0', () => {
    const { metadata } = parseProbe(
      probe([videoStream({ avg_frame_rate: '0/0', r_frame_rate: '24/1' })]),
    );

    expect(metadata.frame_rate).toBe(24);
  });

  it('should leave optional numbers null when ffprobe omits them', () => {
    const { metadata } = parseProbe(
      probe([videoStream()], { size: undefined, bit_rate: 'N/A' }),
    );

    expect(metadata.size_bytes).toBeNull();
    expect(metadata.bitrate).toBeNull();
  });

  it('should take the duration from the video stream when the format lacks it', () => {
    const { metadata } = parseProbe(
      probe([videoStream({ duration: '4.5' })], { duration: undefined }),
    );

    expect(metadata.duration_seconds).toBe(4.5);
  });

  it('should report NO_VIDEO_STREAM for cover art only', () => {
    const failure = failureOf(() =>
      parseProbe(
        probe([
          AAC_STREAM,
          videoStream({
            codec_name: 'mjpeg',
            disposition: { attached_pic: 1 },
          }),
        ]),
      ),
    );

    expect(failure.reason).toBe('NO_VIDEO_STREAM');
    expect(failure.deterministic).toBe(true);
  });

  it('should report NO_VIDEO_STREAM for an audio-only file', () => {
    expect(failureOf(() => parseProbe(probe([AAC_STREAM]))).reason).toBe(
      'NO_VIDEO_STREAM',
    );
  });

  it.each([
    ['missing', undefined],
    ['zero', '0.000000'],
    ['N/A', 'N/A'],
  ])(
    'should report CORRUPT_FILE when the duration is %s',
    (_label, duration) => {
      const failure = failureOf(() =>
        parseProbe(probe([videoStream()], { duration })),
      );

      expect(failure.reason).toBe('CORRUPT_FILE');
      expect(failure.deterministic).toBe(true);
    },
  );
});
