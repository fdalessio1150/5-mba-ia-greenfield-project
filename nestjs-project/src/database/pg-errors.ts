import { QueryFailedError } from 'typeorm';

export const PG_UNIQUE_VIOLATION = '23505';

/** True when `err` is a Postgres unique violation whose key includes `column`. */
export function isPgUniqueViolationOnColumn(
  err: unknown,
  column: string,
): boolean {
  if (!(err instanceof QueryFailedError)) return false;
  // TypeORM copies the driver error's own properties onto QueryFailedError
  // (see ObjectUtils.assign in its constructor), so `code` and `detail` are
  // readable here — they just are not declared on the class.
  const e = err as QueryFailedError & { code?: string; detail?: string };
  return (
    e.code === PG_UNIQUE_VIOLATION &&
    typeof e.detail === 'string' &&
    e.detail.includes(column)
  );
}
