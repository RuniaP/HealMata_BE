import { Router } from 'express';
import { ok } from '../http/envelope.js';
import { invalid } from '../http/errors.js';
import { h, runMaybeIdempotent } from '../http/middleware.js';
import { isValidTimezone } from '../lib/time.js';
import { isRecord, str } from '../lib/validate.js';

const dto = (p) => ({ profile_id: p.id, display_name: p.display_name, timezone: p.timezone });

// GET/POST /profiles (app dung: ProfileDto { profile_id, display_name, timezone }). Ho so cua CHINH tai khoan; ho so duoc chia se di qua /access-grants/received.
export function profilesRouter(pool) {
  const r = Router();

  r.get(
    '/',
    h(async (req, res) => {
      const rows = (await pool.query('SELECT id, display_name, timezone FROM profiles WHERE owner_account_id = $1 ORDER BY created_at, id', [req.account.id])).rows;
      ok(res, { items: rows.map(dto) }, 'PROFILES_FOUND');
    }),
  );

  r.post(
    '/',
    h(async (req, res) =>
      runMaybeIdempotent(pool, req, res, { scope: 'PROFILE', command: 'CREATE_PROFILE' }, async (c) => {
        const b = isRecord(req.body) ? req.body : {};
        const name = str(b.display_name);
        const tz = b.timezone === undefined ? 'Asia/Ho_Chi_Minh' : b.timezone;
        if (!name || name.length > 255) throw invalid('Ten hien thi can 1-255 ky tu.');
        if (!isValidTimezone(tz)) throw invalid('Mui gio khong hop le.');
        const p = (await c.query('INSERT INTO profiles (owner_account_id, display_name, timezone) VALUES ($1, $2, $3) RETURNING id, display_name, timezone', [req.account.id, name, tz])).rows[0];
        await c.query('UPDATE users SET first_setup_completed = TRUE, updated_at = now() WHERE id = $1', [req.account.id]);
        return { status: 201, data: dto(p), message: 'PROFILE_CREATED' };
      }),
    ),
  );
  return r;
}
