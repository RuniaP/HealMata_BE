import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { createPool } from '../src/db.js';
import { seedDoctors } from '../scripts/seed-doctors.js';

// Test tich hop chay tren database THAT (DATABASE_URL, mac dinh healmata_local da co schema). Chi dung database local.
// Moi test tu tao tai khoan moi (email @backend.test) nen khong dung nhau; du lieu test khong bi xoa.
export const RUN = Date.now().toString(36);
let n = 0;

export async function start() {
  const pool = createPool();
  await seedDoctors(pool);
  const app = createApp(pool);
  const server = await new Promise((r) => {
    const s = app.listen(0, '127.0.0.1', () => r(s));
  });
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const call = async (method, path, { token, body, key, headers } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(key ? { 'Idempotency-Key': key } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
  };
  const api = {
    pool, base, call,
    get: (p, token) => call('GET', p, { token }),
    post: (p, body, token, key = crypto.randomUUID()) => call('POST', p, { token, body, key }),
    patch: (p, body, token, key = crypto.randomUUID()) => call('PATCH', p, { token, body, key }),
    del: (p, token, key = crypto.randomUUID()) => call('DELETE', p, { token, key }),
    close: async () => {
      await new Promise((r) => server.close(r));
      await pool.end();
    },
  };
  return api;
}

/** Tai khoan moi qua dang nhap mang xa hoi mo phong, kem ho so. */
export async function newUser(api, tag = 'u') {
  const email = `${tag}${++n}.${RUN}@backend.test`;
  const identity = `dev:google:${tag}${n}-${RUN}:${email}`;
  const s = await api.call('POST', '/auth/sign-in/social', { body: { provider: 'google', identity_token: identity } });
  if (s.status !== 200) throw new Error(`khong tao duoc user: ${JSON.stringify(s.body)}`);
  const token = s.body.data.session.access_token;
  const p = await api.call('POST', '/profiles', { token, body: { display_name: `Ho so ${tag}${n}`, timezone: 'Asia/Ho_Chi_Minh' } });
  return { email, identity, token, refresh: s.body.data.session.refresh_token, accountId: s.body.data.user.id, profileId: p.body.data.profile_id };
}

/** Tai khoan co mat khau (de thu dang nhap email). */
export async function passwordUser(api, password = 'Mat-khau-1!', status = 'active') {
  const email = `pw${++n}.${RUN}@backend.test`;
  const hash = await bcrypt.hash(password, 4);
  const r = await api.pool.query(`INSERT INTO users (email, password_hash, status, first_setup_completed) VALUES ($1, $2, $3, TRUE) RETURNING id`, [email, hash, status]);
  return { email, password, id: r.rows[0].id };
}

export const vnDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(d);
export const addDays = (date, k) => {
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + k);
  return t.toISOString().slice(0, 10);
};
export const ALL = { schedule: true, medicine: true, health: true, write: true, edit: true };

/** Cap quyen chia se tu owner cho grantee (moi -> nhan -> xac nhan). Tra ve grant. */
export async function share(api, owner, grantee, scopes = ALL) {
  const inv = await api.post(`/profiles/${owner.profileId}/invitations`, { recipient_name: 'Nguoi nhan', recipient_email: grantee.email, scopes }, owner.token);
  if (inv.status !== 201) throw new Error(`khong moi duoc: ${JSON.stringify(inv.body)}`);
  await api.post(`/invitations/${inv.body.data.invitation_id}/accept`, undefined, grantee.token);
  const g = await api.post(`/invitations/${inv.body.data.invitation_id}/confirm`, undefined, owner.token);
  if (g.status !== 200) throw new Error(`khong xac nhan duoc: ${JSON.stringify(g.body)}`);
  return g.body.data;
}

export const scheduleBody = (over = {}) => ({
  medication_name: 'Thuoc thu', instructions: '', timezone: 'Asia/Ho_Chi_Minh',
  recurrence: { type: 'DAILY', local_times: ['08:00'], start_date: vnDate(), ...(over.recurrence ?? {}) },
  ...Object.fromEntries(Object.entries(over).filter(([k]) => k !== 'recurrence')),
});
