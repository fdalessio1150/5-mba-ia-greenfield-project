/**
 * Object keys of a video, built only from internal UUIDs, never from
 * user-supplied text (phase-03-videos/TD-11).
 */
export function videoStoragePrefix(channelId: string, videoId: string): string {
  return `${channelId}/${videoId}/`;
}

/** The original, in the videos bucket. */
export function originalStorageKey(channelId: string, videoId: string): string {
  return `${videoStoragePrefix(channelId, videoId)}original`;
}

/** The thumbnail, in the thumbnails bucket. */
export function thumbnailStorageKey(
  channelId: string,
  videoId: string,
): string {
  return `${videoStoragePrefix(channelId, videoId)}thumbnail.jpg`;
}
