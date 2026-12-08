import { generatePublicId } from './public-id';

describe('generatePublicId', () => {
  it('should produce 11 characters of the base64url alphabet', () => {
    for (let i = 0; i < 200; i++) {
      expect(generatePublicId()).toMatch(/^[A-Za-z0-9_-]{11}$/);
    }
  });

  it('should produce different ids on successive calls', () => {
    const ids = new Set(Array.from({ length: 200 }, generatePublicId));
    expect(ids.size).toBe(200);
  });
});
