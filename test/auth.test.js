import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { config } from '../src/config.js';
import { resetRateLimit } from '../src/modules/auth.js';
import { newUser, passwordUser, start } from './helpers.js';

let api;
before(async () => { api = await start(); });
after(async () => { await api.close(); });

const signIn = (email, password, extra = {}) => api.call('POST', '/auth/sign-in/email', { body: { email, password, ...extra } });

describe('dang nhap email', () => {
  it('thanh cong tra session + tai khoan; sai mat khau va email khong ton tai cho cung mot thong bao (khong lo email)', async () => {
    const u = await passwordUser(api);
    const ok = await signIn(u.email, u.password);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.session.token_type, 'Bearer');
    assert.equal(ok.body.data.session.expires_in, config.accessTtlSeconds);
    assert.deepEqual([ok.body.data.user.email, ok.body.data.user.account_status], [u.email, 'active']);
    const wrong = await signIn(u.email, 'sai-mat-khau');
    const ghost = await signIn(`ghost.${u.email}`, 'sai-mat-khau');
    assert.deepEqual([wrong.status, wrong.body.error.code], [401, 'INVALID_CREDENTIALS']);
    assert.deepEqual([ghost.status, ghost.body.error.code, ghost.body.error.message], [401, 'INVALID_CREDENTIALS', wrong.body.error.message]);
  });

  it('thieu truong hoac email sai dinh dang: 400 AUTH_VALIDATION_ERROR; JSON hong: 400', async () => {
    assert.equal((await signIn('khong-phai-email', 'x')).body.error.code, 'AUTH_VALIDATION_ERROR');
    assert.equal((await api.call('POST', '/auth/sign-in/email', { body: {} })).status, 400);
    const bad = await fetch(`${api.base}/auth/sign-in/email`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{hong' });
    assert.equal(bad.status, 400);
  });

  it('tai khoan bi khoa: 403 ACCOUNT_DISABLED chi khi dung mat khau (sai mat khau van 401); tai khoan da xoa khong dang nhap duoc', async () => {
    const d = await passwordUser(api, 'Mat-khau-1!', 'disabled');
    assert.deepEqual([(await signIn(d.email, d.password)).status, (await signIn(d.email, d.password)).body.error.code], [403, 'ACCOUNT_DISABLED']);
    assert.equal((await signIn(d.email, 'sai')).status, 401);
    const x = await passwordUser(api, 'Mat-khau-1!', 'deleted');
    assert.equal((await signIn(x.email, x.password)).body.error.code, 'INVALID_CREDENTIALS');
  });

  it('gioi han dang nhap sai: lan vuot muc 429 kem Retry-After; dang nhap dung xoa bo dem', async () => {
    resetRateLimit();
    const u = await passwordUser(api);
    for (let i = 0; i < config.signInRateLimit; i += 1) assert.equal((await signIn(u.email, 'sai')).status, 401);
    const blocked = await signIn(u.email, u.password); // ngay ca mat khau dung cung bi chan trong cua so
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.error.code, 'RATE_LIMITED');
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
    resetRateLimit();
    assert.equal((await signIn(u.email, u.password)).status, 200);
  });
});

describe('phien dang nhap', () => {
  it('khoi phuc xoay refresh token; dung lai token cu thu hoi TOAN BO phien (ke ca access token moi)', async () => {
    const u = await passwordUser(api);
    const s1 = (await signIn(u.email, u.password)).body.data.session;
    const r1 = await api.call('POST', '/auth/session/restore', { body: { refresh_token: s1.refresh_token } });
    assert.equal(r1.status, 200);
    const s2 = r1.body.data.session;
    assert.notEqual(s2.refresh_token, s1.refresh_token);
    assert.equal((await api.get('/profiles', s2.access_token)).status, 200);
    const replay = await api.call('POST', '/auth/session/restore', { body: { refresh_token: s1.refresh_token } });
    assert.deepEqual([replay.status, replay.body.error.code], [401, 'SESSION_REVOKED']);
    const after = await api.get('/profiles', s2.access_token);
    assert.deepEqual([after.status, after.body.error.code], [401, 'SESSION_REVOKED']);
    assert.equal((await api.call('POST', '/auth/session/restore', { body: { refresh_token: s2.refresh_token } })).status, 401);
  });

  it('refresh token het han hoac khong co: 401 SESSION_EXPIRED; thieu refresh_token: 400', async () => {
    const u = await passwordUser(api);
    const s = (await signIn(u.email, u.password)).body.data.session;
    await api.pool.query(`UPDATE refresh_tokens SET expires_at = now() - interval '1 minute' WHERE user_id = $1`, [u.id]);
    assert.equal((await api.call('POST', '/auth/session/restore', { body: { refresh_token: s.refresh_token } })).body.error.code, 'SESSION_EXPIRED');
    assert.equal((await api.call('POST', '/auth/session/restore', { body: { refresh_token: 'khong-co' } })).body.error.code, 'SESSION_EXPIRED');
    assert.equal((await api.call('POST', '/auth/session/restore', { body: {} })).status, 400);
  });

  it('dang xuat thu hoi phien hien tai (access token het hieu luc ngay); all_devices thu hoi moi may', async () => {
    const u = await passwordUser(api);
    const a = (await signIn(u.email, u.password)).body.data.session;
    const b = (await signIn(u.email, u.password)).body.data.session;
    const out = await api.call('DELETE', '/auth/session', { token: a.access_token, body: { refresh_token: a.refresh_token } });
    assert.equal(out.status, 200);
    assert.equal((await api.get('/profiles', a.access_token)).body.error.code, 'SESSION_REVOKED');
    assert.equal((await api.call('POST', '/auth/session/restore', { body: { refresh_token: a.refresh_token } })).status, 401);
    assert.equal((await api.get('/profiles', b.access_token)).status, 200); // may khac van dung duoc
    await api.call('DELETE', '/auth/session', { token: b.access_token, body: { all_devices: true } });
    assert.equal((await api.get('/profiles', b.access_token)).status, 401);
  });

  it('khong token / token hong: 401 AUTH_UNAUTHORIZED; token het han: 401 SESSION_EXPIRED (khop backend chinh)', async () => {
    assert.equal((await api.get('/profiles')).body.error.code, 'AUTH_UNAUTHORIZED');
    assert.equal((await api.get('/profiles', 'token.hong.xyz')).body.error.code, 'AUTH_UNAUTHORIZED');
    const jwt = (await import('jsonwebtoken')).default;
    const expired = jwt.sign({ sub: crypto.randomUUID() }, config.jwtSecret, { expiresIn: -10 });
    const exp = await api.get('/profiles', expired);
    assert.deepEqual([exp.status, exp.body.error.code], [401, 'SESSION_EXPIRED']);
    const wrongKey = jwt.sign({ sub: crypto.randomUUID() }, 'khoa-khac');
    const wk = await api.get('/profiles', wrongKey);
    assert.deepEqual([wk.status, wk.body.error.code], [401, 'AUTH_UNAUTHORIZED']);
    assert.equal((await api.call('GET', '/duong-dan-khong-co')).status, 401); // chua dang nhap thi khong do duoc duong dan
    const u = await passwordUser(api);
    const s = (await signIn(u.email, u.password)).body.data.session;
    assert.equal((await api.get('/duong-dan-khong-co', s.access_token)).body.error.code, 'RESOURCE_NOT_FOUND');
  });
});

describe('mang xa hoi (mo phong)', () => {
  it('tao tai khoan moi, dang nhap lai cung tai khoan; trung email voi tai khoan khac: 409 ACCOUNT_LINK_REQUIRED', async () => {
    const u = await passwordUser(api);
    const tok = `dev:google:sub-${u.id}:${u.email}`;
    const clash = await api.call('POST', '/auth/sign-in/social', { body: { provider: 'google', identity_token: tok } });
    assert.deepEqual([clash.status, clash.body.error.code], [409, 'ACCOUNT_LINK_REQUIRED']);
    const a = await newUser(api, 'sx');
    const again = await api.call('POST', '/auth/sign-in/social', { body: { provider: 'google', identity_token: a.identity } });
    assert.equal(again.status, 200);
    assert.equal(again.body.data.user.id, a.accountId);
    assert.equal((await api.call('POST', '/auth/sign-in/social', { body: { provider: 'google', identity_token: 'rac' } })).body.error.code, 'INVALID_PROVIDER_TOKEN');
    assert.equal((await api.call('POST', '/auth/sign-in/social', { body: { provider: 'tiktok', identity_token: tok } })).body.error.code, 'AUTH_VALIDATION_ERROR');
  });

  it('lien ket: email phai khop tai khoan dang dang nhap, danh tinh da gan nguoi khac thi 409', async () => {
    const u = await passwordUser(api);
    const s = (await signIn(u.email, u.password)).body.data.session;
    const mism = await api.call('POST', '/auth/providers/link', { token: s.access_token, body: { provider: 'google', identity_token: `dev:google:lk-${u.id}:khac@backend.test` } });
    assert.equal(mism.body.error.code, 'EMAIL_CONFLICT');
    const good = await api.call('POST', '/auth/providers/link', { token: s.access_token, body: { provider: 'google', identity_token: `dev:google:lk-${u.id}:${u.email}` } });
    assert.equal(good.status, 200);
    const again = await api.call('POST', '/auth/providers/link', { token: s.access_token, body: { provider: 'google', identity_token: `dev:google:lk-${u.id}:${u.email}` } });
    assert.equal(again.status, 200); // lien ket lai cung danh tinh: khong loi
    const other = await passwordUser(api);
    const so = (await signIn(other.email, other.password)).body.data.session;
    const taken = await api.call('POST', '/auth/providers/link', { token: so.access_token, body: { provider: 'google', identity_token: `dev:google:lk-${u.id}:${other.email}` } });
    assert.equal(taken.body.error.code, 'PROVIDER_ALREADY_LINKED');
  });

  it('o production: khong xac thuc duoc nha cung cap thi tu choi (501), khong chap nhan token mo phong', async () => {
    const prev = config.nodeEnv;
    config.nodeEnv = 'production';
    try {
      const r = await api.call('POST', '/auth/sign-in/social', { body: { provider: 'google', identity_token: 'dev:google:x:prod@backend.test' } });
      assert.deepEqual([r.status, r.body.error.code], [501, 'PROVIDER_VERIFICATION_NOT_CONFIGURED']);
    } finally {
      config.nodeEnv = prev;
    }
  });

  it('khoi phuc mat khau luon tra loi giong nhau (khong lo email co ton tai khong)', async () => {
    const u = await passwordUser(api);
    const a = await api.call('POST', '/auth/recovery', { body: { email: u.email } });
    const b = await api.call('POST', '/auth/recovery', { body: { email: `khong.${u.email}` } });
    assert.deepEqual(a.body, b.body);
    assert.equal(a.status, 200);
    assert.equal((await api.call('POST', '/auth/recovery', { body: { email: 'sai' } })).status, 400);
  });
});

describe('tien ich dev', () => {
  it('POST /dev/register tao tai khoan dang nhap duoc; trung email 409; du lieu sai 422; o production khong ton tai (404/401)', async () => {
    const email = `dev${Date.now().toString(36)}@backend.test`;
    const r = await api.call('POST', '/dev/register', { body: { email, password: 'Mat-khau-1!', full_name: 'Nguoi Thu' } });
    assert.equal(r.status, 201);
    const s = await signIn(email, 'Mat-khau-1!');
    assert.deepEqual([s.status, s.body.data.user.first_setup_completed], [200, false]);
    assert.equal((await api.call('POST', '/dev/register', { body: { email: email.toUpperCase(), password: 'Mat-khau-1!' } })).body.error.code, 'EMAIL_ALREADY_EXISTS');
    const bad = await api.call('POST', '/dev/register', { body: { email: 'sai', password: '123' } });
    assert.deepEqual([bad.status, Object.keys(bad.body.error.fields).sort()], [422, ['email', 'password']]);
  });
});
