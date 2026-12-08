import type { ValueTransformer } from 'typeorm';

/**
 * Postgres returns `bigint` and `numeric` as strings; this maps them to
 * `number`. Safe for the values stored here (10 GiB < Number.MAX_SAFE_INTEGER).
 */
export const numericTransformer: ValueTransformer = {
  to: (value: unknown): unknown => value,
  from: (value: string | null): number | null =>
    value === null ? null : Number(value),
};
