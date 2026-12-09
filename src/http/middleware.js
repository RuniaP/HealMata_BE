import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { withTx } from '../db.js';
import { HttpError, unauthorized, conflict, badRequest } from './errors.js';
import { fail } from './envelope.js';

/** Gan X-Correlation-ID (nhan tu client hoac tu sinh) de truy vet loi. */
export function correlationId(req, res, next) {
  const id = req.get('X-Correlation-ID') || crypto.randomUUID();
  req.correlationId = id;
  res.setHeader('X-Correlation-ID', id);
  next();
}

/** Boc handler async de loi roi vao error handler. */
export const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** Xac thuc Bearer access token; nap req.account = { id, sid }. Phien da bi thu hoi hoac tai khoan bi khoa thi tu choi. */
export function requireAuth(pool) {
  return h(async (req, _res, next) => {
    const header = req.get('Authorization') ?? '';
    const m = /^Bearer (.+)$/.exec(header);
    if (!m) throw unauthorized('AUTH_UNAUTHORIZED', 'Thieu hoac sai header Authorization.');
    let payload;
    try {
      payload = jwt.verify(m[1], config.jwtSecret, { algorithms: ['HS256'] });
    } catch (e) {
      // Ma loi khop backend chinh (Go): token het han -> SESSION_EXPIRED (app ca hai deu xu ly theo HTTP 401).
      if (e?.name === 'TokenExpiredError') throw unauthorized('SESSION_EXPIRED', 'Access token het han.');
      throw unauthorized('AUTH_UNAUTHORIZED', 'Access token khong hop le.');
    }
    const r = await pool.query(
      `SELECT u.id, u.email, u.full_name, u.status, s.revoked_at
         FROM users u LEFT JOIN user_sessions s ON s.id = $2
        WHERE u.id = $1`,
      [payload.sub, payload.sid ?? null],
    );
    const row = r.rows[0];
    if (!row) throw unauthorized('AUTH_UNAUTHORIZED', 'Tai khoan khong ton tai.');
    if (row.status === 'deleted') throw unauthorized('SESSION_REVOKED', 'Tai khoan da bi xoa; phien dang nhap da bi thu hoi.');
    if (row.status === 'disabled') throw new HttpError(403, 'ACCOUNT_DISABLED', 'Tai khoan da bi khoa.');
    if (payload.sid && row.revoked_at) throw unauthorized('SESSION_REVOKED', 'Phien dang nhap da bi thu hoi.');
    req.account = { id: row.id, email: row.email, name: row.full_name, sid: payload.sid ?? null };
    next();
  });
}

/**
 * Lenh ghi co Idempotency-Key (cung la operation_id trong bang operations).
 * Cung key + cung noi dung: tra lai ket qua da luu, khong thuc hien lai. Cung key + noi dung khac: 409 OPERATION_KEY_REUSED.
 * Chi luu khi thanh cong; loi thi giao dich bi huy nen khong de lai dau vet.
 * fn(client, { operationId }) tra { status, data, message }.
 */
export async function runIdempotent(pool, req, res, { scope, command }, fn) {
  const key = req.get('Idempotency-Key');
  if (!key) throw badRequest('IDEMPOTENCY_KEY_REQUIRED', 'Thieu header Idempotency-Key.');
  if (key.length > 64) throw badRequest('IDEMPOTENCY_KEY_INVALID', 'Idempotency-Key toi da 64 ky tu.');
  const payloadHash = sha256(JSON.stringify({ m: req.method, p: req.baseUrl + req.path, b: req.body ?? null }));
  const accountId = req.account.id;
  const out = await withTx(pool, async (c) => {
    const ins = await c.query(
      `INSERT INTO operations (id, actor_account_id, resource_scope, command_type, payload_hash, status, response_payload)
       VALUES ($1, $2, $3, $4, $5, 'PROCESSING', '{}'::jsonb)
       ON CONFLICT (actor_account_id, id) DO NOTHING RETURNING id`,
      [key, accountId, scope, command, payloadHash],
    );
    if (ins.rowCount === 0) {
      const ex = (await c.query('SELECT payload_hash, status, response_payload FROM operations WHERE actor_account_id = $1 AND id = $2', [accountId, key])).rows[0];
      if (ex.payload_hash !== payloadHash) throw conflict('OPERATION_KEY_REUSED', 'Idempotency-Key nay da dung cho noi dung khac.');
      if (ex.status !== 'SUCCEEDED') throw conflict('OPERATION_IN_PROGRESS', 'Thao tac dang duoc xu ly. Hay thu lai sau giay lat.');
      return ex.response_payload;
    }
    const result = await fn(c, { operationId: key });
    await c.query('UPDATE operations SET status = $3, response_payload = $4::jsonb WHERE actor_account_id = $1 AND id = $2', [accountId, key, 'SUCCEEDED', JSON.stringify(result)]);
    return result;
  });
  res.status(out.status ?? 200).json({ success: true, data: out.data, message: out.message ?? 'OK' });
}

/** Nhu runIdempotent nhung KHONG bat buoc co Idempotency-Key (khong co key thi chay trong giao dich, khong luu so thao tac). */
export async function runMaybeIdempotent(pool, req, res, meta, fn) {
  if (req.get('Idempotency-Key')) return runIdempotent(pool, req, res, meta, fn);
  const out = await withTx(pool, (c) => fn(c, { operationId: null }));
  res.status(out.status ?? 200).json({ success: true, data: out.data, message: out.message ?? 'OK' });
}

export function notFoundHandler(_req, res) {
  fail(res, 404, 'RESOURCE_NOT_FOUND', 'Duong dan khong ton tai.');
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, _next) {
  if (err instanceof HttpError) {
    if (err.extra?.retryAfter) res.setHeader('Retry-After', String(err.extra.retryAfter));
    return fail(res, err.status, err.code, err.message, err.extra);
  }
  if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) return fail(res, 400, 'AUTH_BAD_REQUEST', 'Sai cu phap JSON.');
  if (err?.type === 'entity.too.large') return fail(res, 413, 'PAYLOAD_TOO_LARGE', 'Noi dung gui len qua lon.');
  console.error(`[${req.correlationId}]`, err);
  return fail(res, 500, 'INTERNAL_ERROR', 'He thong gian doan. Vui long thu lai sau giay lat.');
}
