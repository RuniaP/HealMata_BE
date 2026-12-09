import pg from 'pg';
import { config } from './config.js';

// NUMERIC va BIGINT tra ve dang chuoi theo mac dinh cua pg; cac cot so cua HealMata nho nen doc thanh so.
pg.types.setTypeParser(1700, (v) => Number(v));
pg.types.setTypeParser(20, (v) => Number(v));
// DATE giu nguyen chuoi YYYY-MM-DD (mac dinh pg doi thanh Date theo mui gio may, de sai ngay).
pg.types.setTypeParser(1082, (v) => v);

export function createPool(connectionString = config.databaseUrl) {
  return new pg.Pool({ connectionString, max: 10 });
}

/** Chay fn trong mot giao dich; loi thi ROLLBACK. */
export async function withTx(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* bo qua loi rollback */
    }
    throw err;
  } finally {
    client.release();
  }
}
