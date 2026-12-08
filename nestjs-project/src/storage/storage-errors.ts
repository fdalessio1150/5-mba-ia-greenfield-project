/** True when an AWS SDK / storage error carries one of the given names or codes. */
export function hasStorageErrorName(
  error: unknown,
  ...names: string[]
): boolean {
  return (
    error instanceof Error &&
    (names.includes(error.name) ||
      names.includes((error as { Code?: string }).Code ?? ''))
  );
}

/** The multipart upload no longer exists: completed or aborted. */
export function isNoSuchUpload(error: unknown): boolean {
  return hasStorageErrorName(error, 'NoSuchUpload');
}
