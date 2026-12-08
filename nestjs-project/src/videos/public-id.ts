import { randomBytes } from 'crypto';

/** 8 random bytes in base64url: always 11 characters of `[A-Za-z0-9_-]`. */
export function generatePublicId(): string {
  return randomBytes(8).toString('base64url');
}
