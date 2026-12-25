import { describe, expect, test } from 'vitest';
import { createDb } from '../src/db/client';

describe('createDb', () => {
  test('bounds the pool and fails a wait for a connection instead of hanging', async () => {
    const { pool } = createDb('postgres://nobody@localhost:1/none');
    try {
      expect(pool.options.max).toBe(10);
      expect(pool.options.connectionTimeoutMillis).toBe(10_000);
    } finally {
      await pool.end();
    }
  });

  test('takes a pool size and wait limit', async () => {
    const { pool } = createDb('postgres://nobody@localhost:1/none', {
      max: 3,
      connectionTimeoutMillis: 500,
    });
    try {
      expect(pool.options).toMatchObject({ max: 3, connectionTimeoutMillis: 500 });
    } finally {
      await pool.end();
    }
  });
});
