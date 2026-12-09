import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { Router } from 'express';
import { config, isSimulationAllowed } from '../config.js';
import { withTx } from '../db.js';
import { ok } from '../http/envelope.js';
import { HttpError, conflict, unauthorized } from '../http/errors.js';
import { h, requireAuth, sha256 } from '../http/middleware.js';
import { EMAIL_RE, isRecord, normEmail, str } from '../lib/validate.js';

// Hop dong Flow 01 theo API_HANDOFF_FRONTEND (Backend Team): sign-in email/social, link, restore (xoay refresh token), recovery, logout.
const DUMMY_HASH = bcrypt.hashSync('khong-phai-mat-khau-that', 10);
const validation = (msg) => new HttpError(400, 'AUTH_VALIDATION_ERROR', msg);

const accountOf = (u) => ({ id: u.id, email: u.email, account_status: u.status, first_setup_completed: u.first_setup_completed });

function signAccess(userId, sessionId) {
  return jwt.sign({ sub: userId, sid: sessionId }, config.jwtSecret, { algorithm: 'HS256', expiresIn: config.accessTtlSeconds });
}

/** Tao refresh token + phien moi (hoac xoay cho phien cu). Tra ve cap token. */
async function issueSession(c, user, { deviceId, platform, ip, ua, replaceTokenId } = {}) {
  const refresh = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + config.refreshTtlDays * 86400000);
  const tok = (
    await c.query(
      `INSERT INTO refresh_tokens (user_id, token_hash, device_id, expires_at) VALUES ($1, $2, $3, $4) RETURNING id`,
      [user.id, sha256(refresh), deviceId ?? null, expires],
    )
  ).rows[0];
  let sessionId;
  if (replaceTokenId) {
    const s = (await c.query(`UPDATE user_sessions SET refresh_token_id = $1, last_active_at = now() WHERE refresh_token_id = $2 RETURNING id`, [tok.id, replaceTokenId])).rows[0];
    sessionId = s?.id;
  }
  if (!sessionId) {
    sessionId = (
      await c.query(
        `INSERT INTO user_sessions (user_id, refresh_token_id, device_id, platform, ip_address, user_agent) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [user.id, tok.id, deviceId ?? null, platform ?? null, (ip ?? '').slice(0, 45), ua ?? null],
      )
    ).rows[0].id;
  }
  return { access_token: signAccess(user.id, sessionId), refresh_token: refresh, token_type: 'Bearer', expires_in: config.accessTtlSeconds };
}

// Gioi han dang nhap sai: toi da N lan / 60 giay cho moi email + IP (trong bo nho; chay nhieu instance can kho dung chung).
const failures = new Map();
function checkRate(key) {
  const now = Date.now();
  const list = (failures.get(key) ?? []).filter((t) => now - t < 60000);
  failures.set(key, list);
  if (list.length >= config.signInRateLimit) {
    const retryAfter = Math.max(1, Math.ceil((60000 - (now - list[0])) / 1000));
    throw new HttpError(429, 'RATE_LIMITED', 'Thu qua nhieu lan. Hay thu lai sau.', { retryAfter });
  }
}
const noteFailure = (key) => failures.set(key, [...(failures.get(key) ?? []), Date.now()]);
export const resetRateLimit = () => failures.clear();

/**
 * Danh tinh mang xa hoi. Chua co khoa Google/Facebook nen CHI chap nhan token mo phong (ngoai production):
 * "dev:<google|facebook>:<ma-nguoi-dung>:<email>". Muon xac thuc that: thay ham nay bang xac minh server-side voi nha cung cap.
 */
function verifyIdentity(provider, token) {
  if (!['google', 'facebook'].includes(provider)) throw validation('provider phai la google hoac facebook.');
  if (!isSimulationAllowed()) throw new HttpError(501, 'PROVIDER_VERIFICATION_NOT_CONFIGURED', 'Chua cau hinh xac thuc nha cung cap dang nhap.');
  const m = /^dev:(google|facebook):([^:]+):(.*)$/.exec(token ?? '');
  if (!m || m[1] !== provider) throw unauthorized('INVALID_PROVIDER_TOKEN', 'Token nha cung cap khong hop le.');
  const email = normEmail(m[3]);
  if (!email) throw new HttpError(422, 'EMAIL_MISSING', 'Khong co email tu nha cung cap.');
  return { providerUserId: m[2], email };
}

export function authRouter(pool) {
  const r = Router();
  const auth = requireAuth(pool);

  r.get('/health', (_req, res) => ok(res, { status: 'ok' }, 'AUTH_HEALTH_OK'));

  r.post(
    '/sign-in/email',
    h(async (req, res) => {
      const b = isRecord(req.body) ? req.body : {};
      const email = normEmail(b.email);
      if (!EMAIL_RE.test(email) || typeof b.password !== 'string' || !b.password) throw validation('Thieu email hoac mat khau, hoac email sai dinh dang.');
      const rateKey = `${req.ip}|${email}`;
      checkRate(rateKey);
      const u = (await pool.query('SELECT * FROM users WHERE lower(email) = $1', [email])).rows[0];
      const good = await bcrypt.compare(b.password, u?.password_hash ?? DUMMY_HASH);
      if (!u || !u.password_hash || !good || u.status === 'deleted') {
        noteFailure(rateKey);
        throw unauthorized('INVALID_CREDENTIALS', 'Unable to log in. Check your details or try again.');
      }
      if (u.status === 'disabled') throw new HttpError(403, 'ACCOUNT_DISABLED', 'Tai khoan da bi khoa. Hay lien he ho tro.');
      failures.delete(rateKey);
      const session = await withTx(pool, (c) => issueSession(c, u, { deviceId: b.device_id, platform: b.platform, ip: req.ip, ua: req.get('User-Agent') }));
      ok(res, { session, user: accountOf(u) }, 'SIGN_IN_SUCCESS');
    }),
  );

  r.post(
    '/sign-in/social',
    h(async (req, res) => {
      const b = isRecord(req.body) ? req.body : {};
      const id = verifyIdentity(str(b.provider), b.identity_token);
      const out = await withTx(pool, async (c) => {
        const linked = (
          await c.query(`SELECT u.* FROM social_accounts s JOIN users u ON u.id = s.user_id WHERE s.provider = $1 AND s.provider_user_id = $2`, [b.provider, id.providerUserId])
        ).rows[0];
        let user = linked;
        if (!user) {
          const same = (await c.query('SELECT id FROM users WHERE lower(email) = $1', [id.email])).rows[0];
          if (same) throw conflict('ACCOUNT_LINK_REQUIRED', 'This email is already used for a HealMata account. Log in to that account to continue linking.');
          user = (await c.query(`INSERT INTO users (email, status, first_setup_completed, email_verified_at) VALUES ($1, 'active', false, now()) RETURNING *`, [id.email])).rows[0];
          await c.query('INSERT INTO social_accounts (user_id, provider, provider_user_id, provider_email) VALUES ($1, $2, $3, $4)', [user.id, b.provider, id.providerUserId, id.email]);
        }
        if (user.status === 'disabled') throw new HttpError(403, 'ACCOUNT_DISABLED', 'Tai khoan da bi khoa. Hay lien he ho tro.');
        if (user.status === 'deleted') throw unauthorized('INVALID_CREDENTIALS', 'Unable to log in. Check your details or try again.');
        const session = await issueSession(c, user, { deviceId: b.device_id, platform: b.platform, ip: req.ip, ua: req.get('User-Agent') });
        return { session, user: accountOf(user) };
      });
      ok(res, out, 'SOCIAL_SIGN_IN_SUCCESS');
    }),
  );

  r.post(
    '/providers/link',
    auth,
    h(async (req, res) => {
      const b = isRecord(req.body) ? req.body : {};
      const id = verifyIdentity(str(b.provider), b.identity_token);
      const linkedAt = await withTx(pool, async (c) => {
        const ex = (await c.query('SELECT user_id, created_at FROM social_accounts WHERE provider = $1 AND provider_user_id = $2', [b.provider, id.providerUserId])).rows[0];
        if (ex && ex.user_id !== req.account.id) throw conflict('PROVIDER_ALREADY_LINKED', 'Tai khoan mang xa hoi nay da duoc lien ket voi nguoi dung khac.');
        if (ex) return ex.created_at;
        if (id.email !== normEmail(req.account.email)) throw conflict('EMAIL_CONFLICT', 'Email cua nha cung cap khong khop voi tai khoan dang dang nhap.');
        const ins = await c.query('INSERT INTO social_accounts (user_id, provider, provider_user_id, provider_email) VALUES ($1, $2, $3, $4) RETURNING created_at', [req.account.id, b.provider, id.providerUserId, id.email]);
        return ins.rows[0].created_at;
      });
      ok(res, { provider: b.provider, linked_at: new Date(linkedAt).toISOString() }, 'PROVIDER_LINKED_SUCCESS');
    }),
  );

  r.post(
    '/session/restore',
    h(async (req, res) => {
      const b = isRecord(req.body) ? req.body : {};
      if (typeof b.refresh_token !== 'string' || !b.refresh_token) throw validation('Thieu refresh_token.');
      const out = await withTx(pool, async (c) => {
        const t = (await c.query('SELECT * FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE', [sha256(b.refresh_token)])).rows[0];
        if (!t) throw unauthorized('SESSION_EXPIRED', 'Phien dang nhap het han. Hay dang nhap lai.');
        if (t.revoked_at) {
          // Phien van tro vao token nay = da dang xuat hoac bi thu hoi: chi tu choi. Phien da chuyen sang token moi
          // (token nay da xoay vong) ma token cu van duoc gui lai: nghi bi danh cap, thu hoi moi phien cua tai khoan.
          const still = (await c.query('SELECT 1 FROM user_sessions WHERE refresh_token_id = $1', [t.id])).rowCount > 0;
          if (!still) {
            await c.query('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [t.user_id]);
            await c.query('UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [t.user_id]);
          }
          return { reuse: true, theft: !still };
        }
        if (new Date(t.expires_at) <= new Date()) throw unauthorized('SESSION_EXPIRED', 'Phien dang nhap het han. Hay dang nhap lai.');
        const u = (await c.query('SELECT * FROM users WHERE id = $1', [t.user_id])).rows[0];
        if (!u || u.status === 'deleted') throw unauthorized('SESSION_REVOKED', 'Phien dang nhap da bi thu hoi.');
        if (u.status === 'disabled') throw new HttpError(403, 'ACCOUNT_DISABLED', 'Tai khoan da bi khoa.');
        await c.query('UPDATE refresh_tokens SET revoked_at = now() WHERE id = $1', [t.id]);
        const session = await issueSession(c, u, { deviceId: b.device_id ?? t.device_id, ip: req.ip, ua: req.get('User-Agent'), replaceTokenId: t.id });
        return { session, user: accountOf(u) };
      });
      if (out.reuse) throw unauthorized('SESSION_REVOKED', out.theft ? 'Phien dang nhap da bi thu hoi vi phat hien dung lai token cu.' : 'Phien dang nhap da ket thuc.');
      ok(res, out, 'SESSION_RESTORED');
    }),
  );

  // Luon tra loi giong nhau du email co ton tai hay khong (chong do quet email). Chua co dich vu gui email: ma duoc ghi ra log khi dev.
  r.post(
    '/recovery',
    h(async (req, res) => {
      const email = normEmail(req.body?.email);
      if (!EMAIL_RE.test(email)) throw validation('Email sai dinh dang.');
      const u = (await pool.query(`SELECT id FROM users WHERE lower(email) = $1 AND status = 'active'`, [email])).rows[0];
      if (u) {
        const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
        await pool.query(`INSERT INTO otp_requests (identifier, otp_hash, purpose, expires_at) VALUES ($1, $2, 'password_recovery', now() + interval '15 minutes')`, [email, sha256(code)]);
        if (isSimulationAllowed()) console.log(`[dev] ma khoi phuc mat khau cho ${email}: ${code}`);
      }
      ok(res, { delivery_channel: 'email', resend_available_in_seconds: 60 }, 'RECOVERY_INSTRUCTIONS_SENT');
    }),
  );

  r.delete(
    '/session',
    auth,
    h(async (req, res) => {
      const b = isRecord(req.body) ? req.body : {};
      await withTx(pool, async (c) => {
        if (b.all_devices === true) {
          await c.query('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [req.account.id]);
          await c.query('UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [req.account.id]);
          return;
        }
        if (req.account.sid) {
          const s = (await c.query('UPDATE user_sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2 RETURNING refresh_token_id', [req.account.sid, req.account.id])).rows[0];
          if (s) await c.query('UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, now()) WHERE id = $1', [s.refresh_token_id]);
        }
        if (typeof b.refresh_token === 'string' && b.refresh_token) {
          await c.query('UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, now()) WHERE token_hash = $1 AND user_id = $2', [sha256(b.refresh_token), req.account.id]);
        }
      });
      ok(res, { logged_out_at: new Date().toISOString() }, 'LOGOUT_SUCCESS');
    }),
  );

  return r;
}
