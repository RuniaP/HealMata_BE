import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { ALL, addDays, newUser, scheduleBody, share, start, vnDate } from './helpers.js';

let api;
before(async () => { api = await start(); });
after(async () => { await api.close(); });

const TODAY = vnDate();
const code = (r) => r.body?.error?.code;
const rnd = () => 20 + Math.floor(Math.random() * 700); // ngay xa de khong dung khung gio cua cac lan chay truoc
const createSchedule = (u, over = {}) => api.post(`/profiles/${u.profileId}/medication-schedules`, scheduleBody(over), u.token);
const firstDoctor = async (u) => (await api.get('/doctors', u.token)).body.data.items[0];

describe('Idempotency-Key', () => {
  it('cung key + cung noi dung: tra lai ket qua cu, khong tao them; noi dung khac: 409; thieu key: 400; key qua dai: 400', async () => {
    const u = await newUser(api);
    const key = crypto.randomUUID();
    const a = await api.post(`/profiles/${u.profileId}/medication-schedules`, scheduleBody(), u.token, key);
    const b = await api.post(`/profiles/${u.profileId}/medication-schedules`, scheduleBody(), u.token, key);
    assert.deepEqual([a.status, b.status], [201, 201]);
    assert.equal(a.body.data.schedule_id, b.body.data.schedule_id);
    assert.equal((await api.get(`/profiles/${u.profileId}/medication-schedules`, u.token)).body.data.items.length, 1);
    const other = await api.post(`/profiles/${u.profileId}/medication-schedules`, scheduleBody({ medication_name: 'Khac' }), u.token, key);
    assert.deepEqual([other.status, code(other)], [409, 'OPERATION_KEY_REUSED']);
    const none = await api.call('POST', `/profiles/${u.profileId}/medication-schedules`, { token: u.token, body: scheduleBody() });
    assert.deepEqual([none.status, code(none)], [400, 'IDEMPOTENCY_KEY_REQUIRED']);
    const long = await api.post(`/profiles/${u.profileId}/medication-schedules`, scheduleBody(), u.token, 'k'.repeat(65));
    assert.equal(code(long), 'IDEMPOTENCY_KEY_INVALID');
  });

  it('8 yeu cau SONG SONG cung key chi tao dung 1 lich', async () => {
    const u = await newUser(api);
    const key = crypto.randomUUID();
    const rs = await Promise.all(Array.from({ length: 8 }, () => api.post(`/profiles/${u.profileId}/medication-schedules`, scheduleBody(), u.token, key)));
    const ok = rs.filter((r) => r.status === 201);
    assert.ok(ok.length >= 1);
    assert.ok(rs.every((r) => r.status === 201 || code(r) === 'OPERATION_IN_PROGRESS'), JSON.stringify(rs.map((r) => r.status)));
    assert.equal(new Set(ok.map((r) => r.body.data.schedule_id)).size, 1);
    assert.equal((await api.get(`/profiles/${u.profileId}/medication-schedules`, u.token)).body.data.items.length, 1);
  });

  it('yeu cau LOI khong de lai dau vet: sau 422, cung key voi noi dung dung van thanh cong', async () => {
    const u = await newUser(api);
    const key = crypto.randomUUID();
    const bad = await api.post(`/profiles/${u.profileId}/medication-schedules`, scheduleBody({ medication_name: '' }), u.token, key);
    assert.equal(bad.status, 422);
    const good = await api.post(`/profiles/${u.profileId}/medication-schedules`, scheduleBody(), u.token, key);
    assert.equal(good.status, 201);
  });
});

describe('dong thoi', () => {
  it('6 nguoi cung giu MOT khung gio: dung 1 nguoi duoc, 5 nguoi con lai SLOT_UNAVAILABLE', async () => {
    const users = await Promise.all(Array.from({ length: 6 }, () => newUser(api)));
    const doc = await firstDoctor(users[0]);
    const date = addDays(TODAY, rnd());
    const rs = await Promise.all(users.map((u) => api.post('/bookings/holds', { doctor_id: doc.doctor_id, patient_profile_id: u.profileId, patient_name: 'A', payer_name: 'A', date, slot: '14:30', reason: 'Tu van', confirmed_patient: true }, u.token)));
    assert.equal(rs.filter((r) => r.status === 201).length, 1, JSON.stringify(rs.map((r) => r.status)));
    assert.ok(rs.filter((r) => r.status !== 201).every((r) => code(r) === 'SLOT_UNAVAILABLE'));
  });

  it('6 yeu cau ghi nhan lan dung song song cung expected_version: dung 1 thanh cong, con lai VERSION_CONFLICT; lan dung chi doi version 1 lan', async () => {
    const u = await newUser(api);
    await createSchedule(u);
    const t = (await api.get(`/profiles/${u.profileId}/today?date=${TODAY}`, u.token)).body.data;
    const occ = t.occurrences[0];
    const taken = new Date(Date.now() - 60000).toISOString();
    const rs = await Promise.all(Array.from({ length: 6 }, () => api.post(`/profiles/${u.profileId}/dose-occurrences/${occ.occurrence_id}/events`, { type: 'CONFIRM_TAKEN', expected_version: occ.version, reported_taken_at: taken }, u.token)));
    assert.equal(rs.filter((r) => r.status === 201).length, 1);
    assert.ok(rs.filter((r) => r.status !== 201).every((r) => code(r) === 'VERSION_CONFLICT'));
    const d = (await api.get(`/profiles/${u.profileId}/dose-occurrences/${occ.occurrence_id}`, u.token)).body.data;
    assert.deepEqual([d.version, d.events.length], [occ.version + 1, 1]);
  });

  it('2 chu ho so xac nhan song song cung loi moi: chi tao 1 quyen', async () => {
    const [o, g] = await Promise.all([newUser(api), newUser(api)]);
    const inv = await api.post(`/profiles/${o.profileId}/invitations`, { recipient_name: 'G', recipient_email: g.email, scopes: ALL }, o.token);
    await api.post(`/invitations/${inv.body.data.invitation_id}/accept`, undefined, g.token);
    const rs = await Promise.all(Array.from({ length: 4 }, () => api.post(`/invitations/${inv.body.data.invitation_id}/confirm`, undefined, o.token)));
    assert.equal(rs.filter((r) => r.status === 200).length, 1);
    const n = (await api.pool.query(`SELECT count(*)::int AS n FROM access_grants WHERE profile_id = $1 AND status = 'ACTIVE'`, [o.profileId])).rows[0].n;
    assert.equal(n, 1);
  });
});

describe('phan quyen theo ho so', () => {
  it('ho so cua nguoi khac: 403; ho so khong ton tai hoac ma sai dinh dang: 404', async () => {
    const [a, b] = await Promise.all([newUser(api), newUser(api)]);
    for (const path of ['medication-schedules', 'today', 'health-records?from=2026-01-01&to=2026-01-02', 'access-grants', 'invitations', 'care-tasks', 'care-candidates', 'dose-history?from=2026-01-01&to=2026-01-02']) {
      const r = await api.get(`/profiles/${a.profileId}/${path}`, b.token);
      assert.deepEqual([r.status, code(r)], [403, 'ACCESS_DENIED'], path);
    }
    assert.equal((await api.get(`/profiles/${crypto.randomUUID()}/today`, a.token)).status, 404);
    assert.equal((await api.get('/profiles/khong-phai-uuid/today', a.token)).status, 404);
  });

  it('nguoi duoc chia se chi lam duoc dung pham vi: schedule / medicine / health / write / edit', async () => {
    const [o, g] = await Promise.all([newUser(api), newUser(api)]);
    await createSchedule(o);
    const P = o.profileId;
    // chi xem lich thuoc
    const grant = await share(api, o, g, { schedule: true, medicine: false, health: false, write: false, edit: false });
    assert.equal((await api.get(`/profiles/${P}/medication-schedules`, g.token)).status, 200);
    assert.equal((await api.get(`/profiles/${P}/today?date=${TODAY}`, g.token)).status, 403);
    assert.equal((await api.get(`/profiles/${P}/health-records?from=${TODAY}&to=${TODAY}`, g.token)).status, 403);
    assert.equal((await createSchedule({ ...g, profileId: P })).status, 403); // can write
    // them medicine (qua moi moi: quyen chi giam, khong them) -> thu hoi va cap lai quyen khac
    await api.post(`/access-grants/${grant.grant_id}/revoke`, { expected_version: grant.version }, o.token);
    await share(api, o, g, { schedule: true, medicine: true, health: true, write: true, edit: false });
    const t = (await api.get(`/profiles/${P}/today?date=${TODAY}`, g.token)).body.data;
    assert.equal(t.occurrences.length, 1);
    const d = (await api.get(`/profiles/${P}/dose-occurrences/${t.occurrences[0].occurrence_id}`, g.token)).body.data;
    assert.deepEqual(d.allowed_actions, ['CONFIRM_TAKEN']); // co write nhung khong co edit
    const ev = await api.post(`/profiles/${P}/dose-occurrences/${d.occurrence_id}/events`, { type: 'CONFIRM_TAKEN', expected_version: d.version, reported_taken_at: new Date(Date.now() - 1000).toISOString() }, g.token);
    assert.equal(ev.status, 201);
    const d2 = (await api.get(`/profiles/${P}/dose-occurrences/${d.occurrence_id}`, g.token)).body.data;
    assert.deepEqual(d2.allowed_actions, []); // da xac nhan: muon hieu chinh/bo can edit
    const amend = await api.post(`/profiles/${P}/dose-occurrences/${d.occurrence_id}/events`, { type: 'RETRACT_CONFIRMATION', expected_version: d2.version, reason: 'nham' }, g.token);
    assert.equal(code(amend), 'ACCESS_DENIED');
    // suc khoe: can health + write; nhap ho phai la CAREGIVER_ENTRY
    const body = { kind: 'MEASUREMENT', metric: 'HEART_RATE', value: '70', unit: 'bpm', measured_at: new Date(Date.now() - 1000).toISOString(), source: 'SELF_ENTRY' };
    assert.equal(code(await api.post(`/profiles/${P}/health-records`, body, g.token)), 'VALIDATION_FAILED'); // nguon sai
    assert.equal((await api.post(`/profiles/${P}/health-records`, { ...body, source: 'CAREGIVER_ENTRY' }, g.token)).status, 201);
    // viec chi cua chu ho so
    for (const [m, p, b] of [['POST', `/profiles/${P}/invitations`, { recipient_name: 'X', recipient_email: 'x@backend.test', scopes: ALL }], ['POST', `/profiles/${P}/care-tasks`, { title: 'X', invitee_id: g.accountId }], ['GET', `/profiles/${P}/access-grants`]]) {
      const r = await api.call(m, p, { token: g.token, body: b, key: crypto.randomUUID() });
      assert.equal(code(r), 'ACCESS_DENIED', p);
    }
  });

  it('quyen da thu hoi thi mat truy cap ngay; giam quyen co hieu luc ngay; nguoi khac khong xac nhan/huy loi moi cua minh', async () => {
    const [o, g, x] = await Promise.all([newUser(api), newUser(api), newUser(api)]);
    const grant = await share(api, o, g, ALL);
    assert.equal((await api.get(`/profiles/${o.profileId}/today?date=${TODAY}`, g.token)).status, 200);
    const red = await api.patch(`/access-grants/${grant.grant_id}`, { expected_version: grant.version, scopes: { schedule: true, medicine: false, health: false, write: true, edit: true } }, o.token);
    assert.deepEqual([red.body.data.scopes.write, red.body.data.scopes.edit], [false, false]); // khong con medicine/health -> go write, edit
    assert.equal((await api.get(`/profiles/${o.profileId}/today?date=${TODAY}`, g.token)).status, 403);
    assert.equal((await api.get(`/access-grants/${grant.grant_id}`, x.token)).status, 403); // nguoi la
    await api.post(`/access-grants/${grant.grant_id}/revoke`, { expected_version: red.body.data.version }, o.token);
    assert.equal((await api.get(`/profiles/${o.profileId}/medication-schedules`, g.token)).status, 403);
    const inv = await api.post(`/profiles/${o.profileId}/invitations`, { recipient_name: 'X', recipient_email: x.email, scopes: ALL }, o.token);
    assert.equal(code(await api.del(`/invitations/${inv.body.data.invitation_id}`, g.token)), 'ACCESS_DENIED');
    assert.equal(code(await api.post(`/invitations/${inv.body.data.invitation_id}/accept`, undefined, g.token)), 'ACCESS_DENIED'); // khong phai nguoi nhan
  });
});

describe('lich thuoc va lan dung', () => {
  it('kiem tra du lieu: bao loi theo tung truong (422 + fields)', async () => {
    const u = await newUser(api);
    const r = await api.post(`/profiles/${u.profileId}/medication-schedules`, { medication_name: '', timezone: 'Mars/Base', recurrence: { type: 'WEEKDAYS', local_times: ['25:00', '25:00'], start_date: '2026-13-40', days_of_week: [] } }, u.token);
    assert.deepEqual([r.status, code(r)], [422, 'VALIDATION_FAILED']);
    for (const k of ['medication_name', 'timezone', 'recurrence.local_times', 'recurrence.start_date', 'recurrence.days_of_week']) assert.ok(r.body.error.fields[k], `thieu loi cho ${k}`);
    const endBefore = await createSchedule(u, { recurrence: { type: 'DAILY', local_times: ['08:00'], start_date: '2026-12-10', end_date: '2026-12-01' } });
    assert.ok(endBefore.body.error.fields['recurrence.end_date']);
    // days_of_week gia tri la -> 422; bo trong -> mac dinh thu 2-6; gui thi duoc dung dung (backend Go hien bo qua truong nay)
    const badDays = await createSchedule(u, { recurrence: { type: 'WEEKDAYS', local_times: ['08:00'], start_date: TODAY, days_of_week: [0, 9] } });
    assert.ok(badDays.body.error.fields['recurrence.days_of_week']);
    const def = await createSchedule(u, { recurrence: { type: 'WEEKDAYS', local_times: ['08:00'], start_date: '2026-11-09', end_date: '2026-11-15' } });
    assert.equal(def.status, 201);
    assert.deepEqual((await api.get(`/profiles/${u.profileId}/medication-schedules/${def.body.data.schedule_id}`, u.token)).body.data.recurrence.days_of_week, [1, 2, 3, 4, 5]);
  });

  it('sinh lan dung 31 ngay (hom nay + 30), gio dia phuong 08:00 = 01:00Z; ngay het han cat bot; lich mot lan chi 1 lan', async () => {
    const u = await newUser(api);
    const w = (await createSchedule(u, { recurrence: { type: 'DAILY', local_times: ['08:00'], start_date: TODAY } })).body.data;
    assert.equal(w.occurrences_count, 31);
    const t = (await api.get(`/profiles/${u.profileId}/today?date=${TODAY}`, u.token)).body.data;
    assert.equal(t.occurrences[0].scheduled_at, `${TODAY}T01:00:00.000Z`);
    const lim = (await createSchedule(u, { recurrence: { type: 'DAILY', local_times: ['09:00', '21:00'], start_date: TODAY, end_date: addDays(TODAY, 2) } })).body.data;
    assert.equal(lim.occurrences_count, 6);
    const once = (await createSchedule(u, { recurrence: { type: 'ONE_TIME', local_times: ['10:00'], start_date: addDays(TODAY, 3) } })).body.data;
    assert.equal(once.occurrences_count, 1);
    const wk = (await createSchedule(u, { recurrence: { type: 'WEEKDAYS', local_times: ['10:00'], start_date: TODAY, end_date: addDays(TODAY, 6), days_of_week: [1] } })).body.data;
    assert.equal(wk.occurrences_count, 1); // dung 1 ngay thu hai trong 7 ngay
  });

  it('sua lich sinh lai cac lan TUONG LAI theo gio moi va giu lan da ghi nhan; dung lich xoa lan tuong lai chua ghi nhan', async () => {
    const u = await newUser(api);
    const start = addDays(TODAY, 1);
    const sch = (await createSchedule(u, { recurrence: { type: 'DAILY', local_times: ['08:00'], start_date: start } })).body.data;
    const q = (date) => api.get(`/profiles/${u.profileId}/today?date=${date}`, u.token).then((r) => r.body.data.occurrences);
    assert.equal((await q(start))[0].scheduled_at, `${start}T01:00:00.000Z`);
    const up = await api.patch(`/profiles/${u.profileId}/medication-schedules/${sch.schedule_id}`, { expected_version: 1, recurrence: { type: 'DAILY', local_times: ['21:00'], start_date: start } }, u.token);
    assert.equal(up.status, 200);
    const after = await q(start);
    assert.deepEqual(after.map((o) => o.scheduled_at), [`${start}T14:00:00.000Z`]); // chi con 21:00 gio VN
    const stop = await api.post(`/profiles/${u.profileId}/medication-schedules/${sch.schedule_id}/stop`, { expected_version: 2 }, u.token);
    assert.deepEqual([stop.body.data.status, stop.body.data.version], ['STOPPED', 3]);
    assert.equal((await q(start)).length, 0);
    const left = (await api.pool.query(`SELECT count(*)::int AS n FROM dose_occurrences WHERE schedule_id = $1 AND status = 'PENDING' AND scheduled_at > now()`, [sch.schedule_id])).rows[0].n;
    assert.equal(left, 0);
  });

  it('gio tu bao: khong o tuong lai; hieu chinh/bo can ly do; khong xac nhan hai lan; lich su gom lan da ghi nhan', async () => {
    const u = await newUser(api);
    await createSchedule(u);
    const o = (await api.get(`/profiles/${u.profileId}/today?date=${TODAY}`, u.token)).body.data.occurrences[0];
    const ev = (body) => api.post(`/profiles/${u.profileId}/dose-occurrences/${o.occurrence_id}/events`, body, u.token);
    const future = await ev({ type: 'CONFIRM_TAKEN', expected_version: o.version, reported_taken_at: new Date(Date.now() + 3600000).toISOString() });
    assert.equal(future.body.error.fields.reported_taken_at.length > 0, true);
    assert.equal(code(await ev({ type: 'AMEND_TAKEN', expected_version: o.version, reported_taken_at: new Date().toISOString(), reason: 'x' })), 'RESOURCE_STATE_CONFLICT'); // chua ghi nhan thi khong hieu chinh
    const taken = new Date(Date.now() - 60000).toISOString();
    assert.equal((await ev({ type: 'CONFIRM_TAKEN', expected_version: o.version, reported_taken_at: taken })).status, 201);
    assert.equal(code(await ev({ type: 'CONFIRM_TAKEN', expected_version: o.version + 1, reported_taken_at: taken })), 'RESOURCE_STATE_CONFLICT');
    assert.equal(code(await ev({ type: 'AMEND_TAKEN', expected_version: o.version + 1, reported_taken_at: taken })), 'VALIDATION_FAILED'); // thieu ly do
    assert.equal(code(await ev({ type: 'BOGUS', expected_version: 1 })), 'VALIDATION_FAILED');
    const h = (await api.get(`/profiles/${u.profileId}/dose-history?from=${TODAY}&to=${TODAY}`, u.token)).body.data.items;
    assert.equal(h[0].status, 'CONFIRMED');
    assert.equal((await api.get(`/profiles/${u.profileId}/dose-history?from=2026-02-30&to=${TODAY}`, u.token)).status, 422);
  });

  it('khong sinh trung lan dung o ho so seed (lan dung seed da co ma rieng)', async (t) => {
    const mai = (await api.pool.query(`SELECT p.id FROM profiles p JOIN users u ON u.id = p.owner_account_id WHERE u.email = 'mai@healmata.example.test' LIMIT 1`)).rows[0];
    if (!mai) return t.skip('chua nap seed');
    const { ensureOccurrences } = await import('../src/lib/doses.js');
    const before = (await api.pool.query('SELECT count(*)::int AS n FROM dose_occurrences WHERE profile_id = $1', [mai.id])).rows[0].n;
    await ensureOccurrences(api.pool, mai.id, '2026-11-26', TODAY);
    await ensureOccurrences(api.pool, mai.id, '2026-11-26', TODAY); // chay lai khong them
    const dup = (await api.pool.query('SELECT schedule_id, scheduled_at FROM dose_occurrences WHERE profile_id = $1 GROUP BY 1, 2 HAVING count(*) > 1', [mai.id])).rows;
    assert.deepEqual(dup, []);
    const again = (await api.pool.query('SELECT count(*)::int AS n FROM dose_occurrences WHERE profile_id = $1', [mai.id])).rows[0].n;
    const once = (await api.pool.query('SELECT count(*)::int AS n FROM dose_occurrences WHERE profile_id = $1', [mai.id])).rows[0].n;
    assert.equal(again, once);
    assert.ok(again >= before);
  });
});

describe('dat lich: ngoai le', () => {
  it('chi dat cho ho so minh hoac ho so duoc chia se; khung gio da qua, sai khung, thieu xac nhan: loi dung ma; nguoi khac khong thanh toan giu cho cua minh', async () => {
    const [a, b] = await Promise.all([newUser(api), newUser(api)]);
    const doc = await firstDoctor(a);
    const date = addDays(TODAY, rnd());
    const req = (over = {}) => ({ doctor_id: doc.doctor_id, patient_profile_id: a.profileId, patient_name: 'A', payer_name: 'A', date, slot: '09:00', reason: 'Tu van', confirmed_patient: true, ...over });
    assert.equal(code(await api.post('/bookings/holds', req(), b.token)), 'ACCESS_DENIED'); // ho so cua A
    assert.equal(code(await api.post('/bookings/holds', req({ date: addDays(TODAY, -1) }), a.token)), 'SLOT_IN_PAST');
    assert.equal(code(await api.post('/bookings/holds', req({ slot: '10:00' }), a.token)), 'VALIDATION_FAILED');
    assert.equal(code(await api.post('/bookings/holds', req({ confirmed_patient: false }), a.token)), 'VALIDATION_FAILED');
    assert.equal(code(await api.post('/bookings/holds', req({ doctor_id: crypto.randomUUID() }), a.token)), 'RESOURCE_NOT_FOUND');
    const hold = (await api.post('/bookings/holds', req(), a.token)).body.data;
    assert.equal(code(await api.post(`/bookings/holds/${hold.hold_id}/pay`, {}, b.token)), 'RESOURCE_NOT_FOUND');
    assert.equal((await api.get(`/bookings/holds/${hold.hold_id}`, b.token)).status, 404);
    await share(api, a, b, ALL); // ho so duoc chia se -> nguoi duoc chia se dat ho duoc
    const second = await api.post('/bookings/holds', req({ slot: '16:00' }), b.token);
    assert.equal(second.status, 201);
  });

  it('giu cho het han roi moi tra tien: khung gio con trong -> lich cho xac nhan; khung gio da co nguoi khac -> tu dong huy + yeu cau hoan', async () => {
    const [a, b] = await Promise.all([newUser(api), newUser(api)]);
    const doc = await firstDoctor(a);
    const date = addDays(TODAY, rnd());
    const req = (u, slot) => ({ doctor_id: doc.doctor_id, patient_profile_id: u.profileId, patient_name: 'A', payer_name: 'A', date, slot, reason: 'Tu van', confirmed_patient: true });
    const h1 = (await api.post('/bookings/holds', req(a, '09:00'), a.token)).body.data;
    await api.pool.query(`UPDATE booking_holds SET expires_at = now() - interval '1 minute' WHERE id = $1`, [h1.hold_id]);
    const p1 = await api.post(`/bookings/holds/${h1.hold_id}/pay`, {}, a.token);
    assert.equal(p1.status, 200);
    assert.deepEqual([p1.body.data.booking.status, p1.body.data.hold.status], ['PENDING', 'CONVERTED']); // tien da nhan: giu cho da dung de tao lich
    assert.equal(p1.body.data.booking.refund, null);
    // giu cho thu hai het han, trong khi nguoi khac da chiem khung gio
    const h2 = (await api.post('/bookings/holds', req(a, '14:30'), a.token)).body.data;
    await api.pool.query(`UPDATE booking_holds SET expires_at = now() - interval '1 minute' WHERE id = $1`, [h2.hold_id]);
    const taken = (await api.post('/bookings/holds', req(b, '14:30'), b.token)).body.data;
    assert.equal((await api.post(`/bookings/holds/${taken.hold_id}/pay`, {}, b.token)).body.data.booking.status, 'CONFIRMED');
    const p2 = await api.post(`/bookings/holds/${h2.hold_id}/pay`, {}, a.token);
    assert.deepEqual([p2.body.data.booking.status, p2.body.data.booking.refund?.status], ['CANCELLED', 'REQUESTED']);
    assert.equal(p2.body.data.booking.refund.amount_vnd, 240000);
  });

  it('trong 2 gio truoc lich: khong doi, khong huy (CHANGE_WINDOW_CLOSED); chinh sach bao WINDOW_CLOSED; lich bi huy nha khung gio', async () => {
    const u = await newUser(api);
    const doc = await firstDoctor(u);
    const date = addDays(TODAY, rnd());
    const req = (slot) => ({ doctor_id: doc.doctor_id, patient_profile_id: u.profileId, patient_name: 'A', payer_name: 'A', date, slot, reason: 'Tu van', confirmed_patient: true });
    const bk = (await api.post(`/bookings/holds/${(await api.post('/bookings/holds', req('09:00'), u.token)).body.data.hold_id}/pay`, {}, u.token)).body.data.booking;
    await api.pool.query(`UPDATE bookings SET start_at = now() + interval '90 minutes' WHERE id = $1`, [bk.booking_id]);
    const pol = (await api.get(`/bookings/${bk.booking_id}/policy`, u.token)).body.data;
    assert.deepEqual([pol.can_change, pol.can_cancel, pol.blocked_reason, pol.refund_vnd], [false, false, 'WINDOW_CLOSED', 0]);
    assert.equal(code(await api.post(`/bookings/${bk.booking_id}/cancellations`, { expected_version: bk.version }, u.token)), 'CHANGE_WINDOW_CLOSED');
    assert.equal(code(await api.post(`/bookings/${bk.booking_id}/reschedule`, { date, slot: '16:00', reason: 'x', confirmed_patient: true, expected_version: bk.version }, u.token)), 'CHANGE_WINDOW_CLOSED');
    await api.pool.query(`UPDATE bookings SET start_at = $2 WHERE id = $1`, [bk.booking_id, new Date(Date.now() + 5 * 86400000).toISOString()]);
    const cx = await api.post(`/bookings/${bk.booking_id}/cancellations`, { expected_version: bk.version }, u.token);
    assert.equal(cx.body.data.status, 'CANCELLED');
    // khung gio cua lich da huy duoc nhuong lai
    const n = (await api.pool.query(`SELECT count(*)::int AS n FROM bookings WHERE doctor_id = $1 AND start_at = $2 AND status IN ('PENDING','CONFIRMED')`, [doc.doctor_id, new Date(Date.now() + 5 * 86400000).toISOString()])).rows[0].n;
    assert.equal(n, 0);
  });
});

describe('xoa tai khoan', () => {
  it('khoa phien, thu hoi quyen hai chieu, ngung lich thuoc; theo doi khong can Bearer; ma sai/khong co: 404', async () => {
    const [o, g] = await Promise.all([newUser(api), newUser(api)]);
    await createSchedule(o);
    const grant = await share(api, o, g, ALL);
    const r = await api.post('/account/deletion-requests', { confirmation: 'XOA' }, o.token);
    assert.equal(r.status, 202);
    assert.deepEqual(r.body.data.stores, { profile: false, health: false, files: false });
    assert.equal((await api.get('/profiles', o.token)).status, 401);
    const g2 = (await api.get(`/access-grants/${grant.grant_id}`, g.token)).body.data;
    assert.equal(g2.status, 'REVOKED');
    assert.equal((await api.get(`/profiles/${o.profileId}/today?date=${TODAY}`, g.token)).status, 403);
    const st = (await api.pool.query(`SELECT status FROM medication_schedules WHERE profile_id = $1`, [o.profileId])).rows;
    assert.deepEqual(st.map((x) => x.status), ['STOPPED']);
    const seen = [];
    for (let i = 0; i < 3; i += 1) seen.push((await api.call('GET', `/account/deletion-requests/${r.body.data.request_id}`)).body.data.status);
    assert.deepEqual(seen, ['PROCESSING', 'PROCESSING', 'COMPLETE']);
    assert.equal((await api.call('GET', '/account/deletion-requests/khong-phai-uuid')).status, 404);
    assert.equal((await api.call('GET', `/account/deletion-requests/${crypto.randomUUID()}`)).status, 404);
    const bad = await newUser(api);
    assert.equal(code(await api.post('/account/deletion-requests', { confirmation: 'xoa' }, bad.token)), 'VALIDATION_FAILED');
  });
});
