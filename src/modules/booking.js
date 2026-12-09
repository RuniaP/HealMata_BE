import crypto from 'node:crypto';
import { Router } from 'express';
import { isSimulationAllowed } from '../config.js';
import { withTx } from '../db.js';
import { ok } from '../http/envelope.js';
import { HttpError, conflict, invalid, notFound, stateConflict, versionConflict } from '../http/errors.js';
import { h, runIdempotent } from '../http/middleware.js';
import { getAccess } from '../lib/access.js';
import { localDate, localTime, nowMs, zonedToUtcMs } from '../lib/time.js';
import { expectedVersion, isRealDate, isRecord, isUuid, str } from '../lib/validate.js';

// Flow 14-15 theo docs/booking-api-assumptions.md. Thanh toan va xac nhan lich la MO PHONG (chua co cong thanh toan); ngoai production moi chay.
const TZ = 'Asia/Ho_Chi_Minh';
const HOLD_MS = 5 * 60 * 1000;
const CHANGE_WINDOW_MS = 2 * 60 * 60 * 1000;
const rand = (n, chars = '0123456789') => Array.from(crypto.randomBytes(n), (b) => chars[b % chars.length]).join('');
const slotLabel = (t) => {
  const [hh, mm] = t.split(':').map(Number);
  const end = hh * 60 + mm + 30;
  return `${t} \u2013 ${String(Math.floor(end / 60) % 24).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
};
const hhmm = (t) => String(t).slice(0, 5);

const doctorDto = (d) => ({ doctor_id: d.id, name: d.display_name, specialty: d.specialty, experience: `${d.experience_years ?? 0} nam kinh nghiem`, rating: d.rating == null ? '0.0' : Number(d.rating).toFixed(1), price_vnd: d.price_vnd });
const isUniqueViolation = (e) => e?.code === '23505';

const BOOKING_SQL = `SELECT b.*, d.display_name AS doctor_name, f.reference AS refund_reference, f.amount_vnd AS refund_amount, f.status AS refund_status, p.owner_account_id AS patient_owner
  FROM bookings b JOIN doctors d ON d.id = b.doctor_id JOIN profiles p ON p.id = b.patient_profile_id LEFT JOIN booking_refunds f ON f.booking_id = b.id`;

export const bookingDto = (b) => ({
  booking_id: b.id,
  doctor_id: b.doctor_id,
  doctor_name: b.doctor_name,
  patient_name: b.patient_name,
  date: localDate(new Date(b.start_at).getTime(), b.timezone),
  slot: localTime(new Date(b.start_at).getTime(), b.timezone),
  patient_profile_id: b.patient_profile_id,
  reason: b.reason,
  status: b.status,
  version: b.version,
  payment_ref: b.payment_ref,
  refund: b.refund_reference ? { status: b.refund_status, reference: b.refund_reference, amount_vnd: b.refund_amount } : null,
  created_at: new Date(b.created_at).toISOString(),
});

/** Lich ma tai khoan duoc thay: nguoi dat hoac chu ho so cua nguoi duoc tu van. Nguoi khac: 404. */
export async function loadBooking(q, id, accountId, { lock = false } = {}) {
  const b = (await q.query(`${BOOKING_SQL} WHERE b.id = $1 ${lock ? 'FOR UPDATE OF b' : ''}`, [id])).rows[0];
  if (!b || (b.booked_by_account_id !== accountId && b.patient_owner !== accountId)) throw notFound('Lich tu van khong ton tai.');
  return b;
}

const holdDto = (hd, doctorName) => {
  const start = new Date(hd.start_at).getTime();
  const date = localDate(start, hd.timezone);
  const slot = localTime(start, hd.timezone);
  return {
    hold_id: hd.id, doctor_id: hd.doctor_id, patient_profile_id: hd.patient_profile_id, patient_name: hd.patient_name, date, slot, reason: hd.reason, status: hd.status, expires_at: new Date(hd.expires_at).toISOString(),
    quote: { doctor_name: doctorName, patient_name: hd.patient_name, payer_name: hd.payer_name, date, slot, timezone: TZ, fee_vnd: hd.fee_vnd, total_vnd: hd.total_vnd },
  };
};

const expireHolds = (q) => q.query(`UPDATE booking_holds SET status = 'EXPIRED', updated_at = now() WHERE status = 'HELD' AND expires_at <= now()`);

async function slotTaken(q, doctorId, startIso) {
  await expireHolds(q);
  return (
    (await q.query(
      `SELECT 1 FROM bookings WHERE doctor_id = $1 AND start_at = $2 AND status IN ('PENDING', 'CONFIRMED')
       UNION ALL SELECT 1 FROM booking_holds WHERE doctor_id = $1 AND start_at = $2 AND status = 'HELD'`,
      [doctorId, startIso],
    )).rowCount > 0
  );
}

const newRefund = async (c, b, amount) =>
  (await c.query(`INSERT INTO booking_refunds (booking_id, reference, amount_vnd) VALUES ($1, $2, $3) RETURNING *`, [b.id, `REF-${rand(6)}`, amount])).rows[0];
const event = (c, bookingId, type, actor, detail = {}) => c.query('INSERT INTO booking_events (booking_id, event_type, actor_account_id, detail) VALUES ($1, $2, $3, $4::jsonb)', [bookingId, type, actor, JSON.stringify(detail)]);
const deadlineMs = (b) => new Date(b.start_at).getTime() - CHANGE_WINDOW_MS;

export function bookingRouter(pool) {
  const r = Router();

  const doctorOr404 = async (q, id) => {
    if (!isUuid(id)) throw notFound('Bac si khong ton tai.');
    const d = (await q.query(`SELECT * FROM doctors WHERE id = $1 AND status = 'ACTIVE'`, [id])).rows[0];
    if (!d) throw notFound('Bac si khong ton tai.');
    return d;
  };

  // ----- bac si, khung gio
  r.get('/doctors', h(async (req, res) => {
    const q = str(req.query.query);
    const rows = (await pool.query(`SELECT * FROM doctors WHERE status = 'ACTIVE' ${q ? 'AND (display_name ILIKE $1 OR specialty ILIKE $1)' : ''} ORDER BY display_name`, q ? [`%${q}%`] : [])).rows;
    ok(res, { items: rows.map(doctorDto) }, 'DOCTORS_FOUND');
  }));

  r.get('/doctors/:id', h(async (req, res) => ok(res, doctorDto(await doctorOr404(pool, req.params.id)), 'DOCTOR_FOUND')));

  r.get('/doctors/:id/slots', h(async (req, res) => {
    const d = await doctorOr404(pool, req.params.id);
    const date = req.query.date;
    if (!isRealDate(date)) throw invalid('date phai la YYYY-MM-DD.', { date: 'Sai dinh dang.' });
    const tpl = (await pool.query('SELECT local_time FROM doctor_slot_templates WHERE doctor_id = $1 AND active ORDER BY local_time', [d.id])).rows;
    const items = [];
    for (const t of tpl) {
      const slot = hhmm(t.local_time);
      const start = zonedToUtcMs(date, slot, TZ);
      items.push({ slot, label: slotLabel(slot), available: start > nowMs() && !(await slotTaken(pool, d.id, new Date(start).toISOString())) });
    }
    ok(res, { items }, 'SLOTS_FOUND');
  }));

  // ----- giu cho, thanh toan
  r.post('/bookings/holds', h(async (req, res) =>
    runIdempotent(pool, req, res, { scope: 'BOOKING', command: 'HOLD_SLOT' }, async (c) => {
      const b = isRecord(req.body) ? req.body : {};
      const doc = await doctorOr404(c, b.doctor_id);
      const f = {};
      const reason = str(b.reason);
      if (b.confirmed_patient !== true) f.confirmed_patient = 'Can xac nhan dung nguoi duoc tu van.';
      if (!reason || reason.length > 500) f.reason = 'Ly do can 1-500 ky tu.';
      if (!str(b.patient_name) || str(b.patient_name).length > 255) f.patient_name = 'Ten nguoi duoc tu van can 1-255 ky tu.';
      if (!str(b.payer_name) || str(b.payer_name).length > 255) f.payer_name = 'Ten nguoi thanh toan can 1-255 ky tu.';
      if (!isRealDate(b.date)) f.date = 'date phai la YYYY-MM-DD.';
      const tpl = (await c.query('SELECT local_time FROM doctor_slot_templates WHERE doctor_id = $1 AND active', [doc.id])).rows.map((x) => hhmm(x.local_time));
      if (!tpl.includes(b.slot)) f.slot = 'Khung gio khong hop le.';
      if (!isUuid(b.patient_profile_id)) f.patient_profile_id = 'Thieu ho so nguoi duoc tu van.';
      if (Object.keys(f).length) throw invalid('Du lieu giu cho khong hop le.', f);
      // Chi chu ho so hoac nguoi duoc chia se con hieu luc moi dat cho ho so do.
      await getAccess(c, req.account.id, b.patient_profile_id);
      const startMs = zonedToUtcMs(b.date, b.slot, TZ);
      if (startMs <= nowMs()) throw new HttpError(422, 'SLOT_IN_PAST', 'Khung gio da qua.');
      const startIso = new Date(startMs).toISOString();
      if (await slotTaken(c, doc.id, startIso)) throw conflict('SLOT_UNAVAILABLE', 'Khung gio nay vua co nguoi dat.');
      // Moi nguoi chi giu mot cho: giu cho moi thay giu cho cu chua thanh toan.
      await c.query(`UPDATE booking_holds SET status = 'EXPIRED', updated_at = now() WHERE account_id = $1 AND status = 'HELD'`, [req.account.id]);
      let row;
      try {
        row = (
          await c.query(
            `INSERT INTO booking_holds (account_id, doctor_id, patient_profile_id, patient_name, payer_name, start_at, timezone, reason, confirmed_patient, fee_vnd, total_vnd, expires_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE, $9, $9, $10) RETURNING *`,
            [req.account.id, doc.id, b.patient_profile_id, str(b.patient_name), str(b.payer_name), startIso, TZ, reason, doc.price_vnd, new Date(nowMs() + HOLD_MS).toISOString()],
          )
        ).rows[0];
      } catch (e) {
        if (isUniqueViolation(e)) throw conflict('SLOT_UNAVAILABLE', 'Khung gio nay vua co nguoi dat.');
        throw e;
      }
      return { status: 201, data: holdDto(row, doc.display_name), message: 'HOLD_CREATED' };
    }),
  ));

  r.get('/bookings/holds/:id', h(async (req, res) => {
    if (!isUuid(req.params.id)) throw notFound('Giu cho khong ton tai.');
    await expireHolds(pool);
    const hd = (await pool.query('SELECT hd.*, d.display_name AS doctor_name FROM booking_holds hd JOIN doctors d ON d.id = hd.doctor_id WHERE hd.id = $1 AND hd.account_id = $2', [req.params.id, req.account.id])).rows[0];
    if (!hd) throw notFound('Giu cho khong ton tai.');
    ok(res, holdDto(hd, hd.doctor_name), 'HOLD_FOUND');
  }));

  r.post('/bookings/holds/:id/pay', h(async (req, res) =>
    runIdempotent(pool, req, res, { scope: 'BOOKING', command: 'PAY_HOLD' }, async (c) => {
      if (!isSimulationAllowed()) throw new HttpError(501, 'PAYMENT_NOT_CONFIGURED', 'Chua cau hinh cong thanh toan.');
      if (!isUuid(req.params.id)) throw notFound('Giu cho khong ton tai.');
      await expireHolds(c);
      const hd = (await c.query('SELECT hd.*, d.display_name AS doctor_name FROM booking_holds hd JOIN doctors d ON d.id = hd.doctor_id WHERE hd.id = $1 AND hd.account_id = $2 FOR UPDATE OF hd', [req.params.id, req.account.id])).rows[0];
      if (!hd) throw notFound('Giu cho khong ton tai.');
      const reply = async (paymentRef, bookingId) => ({
        status: 200,
        data: { payment_ref: paymentRef, hold: holdDto((await c.query('SELECT * FROM booking_holds WHERE id = $1', [hd.id])).rows[0], hd.doctor_name), booking: bookingDto(await loadBooking(c, bookingId, req.account.id)) },
        message: 'PAYMENT_RECEIVED',
      });
      // Mot giu cho chi thanh toan mot lan: thanh toan lai (khoa khac) tra lai ket qua cu.
      const prev = (await c.query('SELECT p.payment_ref, b.id AS booking_id FROM booking_payments p JOIN bookings b ON b.hold_id = p.hold_id WHERE p.hold_id = $1', [hd.id])).rows[0];
      if (prev) return reply(prev.payment_ref, prev.booking_id);
      const wantConfirmed = (isRecord(req.body) && req.body.simulated_result === 'pending' ? 'pending' : 'confirmed') === 'confirmed' && hd.status === 'HELD'; // qua han giu cho: da tra nhung chua co lich
      const paymentRef = `PAY-${rand(8, 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789')}`;
      await c.query('INSERT INTO booking_payments (payment_ref, hold_id, payer_account_id, amount_vnd) VALUES ($1, $2, $3, $4)', [paymentRef, hd.id, req.account.id, hd.total_vnd]);
      // Qua han giu cho va khung gio da co nguoi khac: khong dat duoc, tu dong yeu cau hoan tien.
      const lost = hd.status !== 'HELD' && (await slotTaken(c, hd.doctor_id, new Date(hd.start_at).toISOString()));
      const status = lost ? 'CANCELLED' : wantConfirmed ? 'CONFIRMED' : 'PENDING';
      let bookingId;
      for (let i = 0; i < 6 && !bookingId; i += 1) {
        const id = `HM-${localDate(new Date(hd.start_at).getTime(), TZ).slice(2, 4)}${localDate(new Date(hd.start_at).getTime(), TZ).slice(5, 7)}-${rand(3)}`;
        const ins = await c.query(
          `INSERT INTO bookings (id, hold_id, payment_ref, doctor_id, patient_profile_id, booked_by_account_id, patient_name, payer_name, start_at, timezone, reason, status, fee_vnd, confirmed_at, cancelled_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) ON CONFLICT (id) DO NOTHING RETURNING id`,
          [id, hd.id, paymentRef, hd.doctor_id, hd.patient_profile_id, req.account.id, hd.patient_name, hd.payer_name, hd.start_at, hd.timezone, hd.reason, status, hd.fee_vnd, status === 'CONFIRMED' ? new Date().toISOString() : null, status === 'CANCELLED' ? new Date().toISOString() : null],
        );
        if (ins.rowCount) bookingId = id;
      }
      if (!bookingId) throw new HttpError(500, 'INTERNAL_ERROR', 'Khong tao duoc ma lich.');
      if (status !== 'CANCELLED') await c.query(`UPDATE booking_holds SET status = 'CONVERTED', updated_at = now() WHERE id = $1`, [hd.id]);
      await event(c, bookingId, 'CREATED', req.account.id, { status });
      if (status === 'CONFIRMED') await event(c, bookingId, 'CONFIRMED', req.account.id);
      if (lost) {
        await newRefund(c, { id: bookingId }, hd.total_vnd);
        await event(c, bookingId, 'REFUND_REQUESTED', req.account.id, { reason: 'slot_unavailable_after_hold_expired' });
      }
      return reply(paymentRef, bookingId);
    }),
  ));

  // ----- danh sach, chi tiet, kiem tra
  r.get('/bookings', h(async (req, res) => {
    const rows = (await pool.query(`${BOOKING_SQL} WHERE b.booked_by_account_id = $1 OR p.owner_account_id = $1 ORDER BY b.created_at DESC, b.id`, [req.account.id])).rows;
    ok(res, { items: rows.map(bookingDto) }, 'BOOKINGS_FOUND');
  }));

  r.get('/bookings/:id', h(async (req, res) => ok(res, bookingDto(await loadBooking(pool, req.params.id, req.account.id)), 'BOOKING_FOUND')));

  // Kiem tra lai thanh toan (mo phong): lich PENDING thanh CONFIRMED.
  r.post('/bookings/:id/check', h(async (req, res) => {
    const out = await withTx(pool, async (c) => {
      const b = await loadBooking(c, req.params.id, req.account.id, { lock: true });
      if (b.status === 'PENDING') {
        if (!isSimulationAllowed()) throw new HttpError(501, 'PAYMENT_NOT_CONFIGURED', 'Chua cau hinh cong thanh toan.');
        await c.query(`UPDATE bookings SET status = 'CONFIRMED', confirmed_at = now(), version = version + 1, updated_at = now() WHERE id = $1`, [b.id]);
        await event(c, b.id, 'CONFIRMED', req.account.id);
      }
      return bookingDto(await loadBooking(c, b.id, req.account.id));
    });
    ok(res, out, 'BOOKING_CHECKED');
  }));

  // Lich CHUA xac nhan yeu cau hoan; lich da xac nhan di theo huy (Flow 15).
  r.post('/bookings/:id/refund-requests', h(async (req, res) =>
    runIdempotent(pool, req, res, { scope: 'BOOKING', command: 'REQUEST_REFUND' }, async (c) => {
      const b = await loadBooking(c, req.params.id, req.account.id, { lock: true });
      if (b.status !== 'PENDING') throw stateConflict('Chi lich chua xac nhan moi yeu cau hoan o buoc nay.');
      await c.query(`UPDATE bookings SET status = 'CANCELLED', cancelled_at = now(), version = version + 1, updated_at = now() WHERE id = $1`, [b.id]);
      await newRefund(c, b, b.fee_vnd);
      await event(c, b.id, 'REFUND_REQUESTED', req.account.id);
      return { status: 200, data: bookingDto(await loadBooking(c, b.id, req.account.id)), message: 'REFUND_REQUESTED' };
    }),
  ));

  // ----- Flow 15: chinh sach, doi, huy, hoan tien
  r.get('/bookings/:id/policy', h(async (req, res) => {
    const b = await loadBooking(pool, req.params.id, req.account.id);
    const confirmed = b.status === 'CONFIRMED';
    const open = confirmed && nowMs() < deadlineMs(b);
    ok(res, { booking_id: b.id, version: b.version, can_change: open, can_cancel: open, deadline_at: new Date(deadlineMs(b)).toISOString(), change_fee_vnd: 0, refund_vnd: open ? b.fee_vnd : 0, blocked_reason: !confirmed ? 'NOT_CONFIRMED' : open ? null : 'WINDOW_CLOSED' }, 'BOOKING_POLICY_FOUND');
  }));

  r.post('/bookings/:id/reschedule', h(async (req, res) =>
    runIdempotent(pool, req, res, { scope: 'BOOKING', command: 'RESCHEDULE' }, async (c) => {
      const b = await loadBooking(c, req.params.id, req.account.id, { lock: true });
      const body = isRecord(req.body) ? req.body : {};
      const ev = expectedVersion(body);
      if (b.status !== 'CONFIRMED') throw stateConflict('Chi lich da xac nhan moi doi duoc.');
      if (b.version !== ev) throw versionConflict();
      if (nowMs() >= deadlineMs(b)) throw conflict('CHANGE_WINDOW_CLOSED', 'Da qua thoi han doi lich.');
      const tpl = (await c.query('SELECT local_time FROM doctor_slot_templates WHERE doctor_id = $1 AND active', [b.doctor_id])).rows.map((x) => hhmm(x.local_time));
      const reason = str(body.reason);
      if (body.confirmed_patient !== true || !reason || reason.length > 500 || !tpl.includes(body.slot) || !isRealDate(body.date)) throw invalid('Du lieu doi lich khong hop le.');
      const oldStart = new Date(b.start_at).toISOString();
      const newMs = zonedToUtcMs(body.date, body.slot, TZ);
      const newStart = new Date(newMs).toISOString();
      if (newStart === oldStart) throw invalid('Khung gio moi phai khac lich hien tai.', { slot: 'Trung lich hien tai.' });
      if (newMs <= nowMs()) throw new HttpError(422, 'SLOT_IN_PAST', 'Khung gio da qua.');
      if (await slotTaken(c, b.doctor_id, newStart)) throw conflict('SLOT_UNAVAILABLE', 'Khung gio nay vua co nguoi dat.');
      try {
        await c.query('UPDATE bookings SET start_at = $2, reason = $3, version = version + 1, updated_at = now() WHERE id = $1', [b.id, newStart, reason]);
      } catch (e) {
        if (isUniqueViolation(e)) throw conflict('SLOT_UNAVAILABLE', 'Khung gio nay vua co nguoi dat.');
        throw e;
      }
      await event(c, b.id, 'RESCHEDULED', req.account.id, { old_start_at: oldStart, new_start_at: newStart, reason });
      return { status: 200, data: bookingDto(await loadBooking(c, b.id, req.account.id)), message: 'BOOKING_RESCHEDULED' };
    }),
  ));

  r.post('/bookings/:id/cancellations', h(async (req, res) =>
    runIdempotent(pool, req, res, { scope: 'BOOKING', command: 'CANCEL' }, async (c) => {
      const b = await loadBooking(c, req.params.id, req.account.id, { lock: true });
      const ev = expectedVersion(isRecord(req.body) ? req.body : {});
      // Huy lai lich da huy: tra lai yeu cau hoan da co, khong tao yeu cau thu hai.
      if (b.status === 'CANCELLED' && b.refund_reference) return { status: 200, data: bookingDto(b), message: 'BOOKING_CANCELLED' };
      if (b.status !== 'CONFIRMED') throw stateConflict('Chi lich da xac nhan moi huy duoc.');
      if (b.version !== ev) throw versionConflict();
      if (nowMs() >= deadlineMs(b)) throw conflict('CHANGE_WINDOW_CLOSED', 'Da qua thoi han huy lich.');
      await c.query(`UPDATE bookings SET status = 'CANCELLED', cancelled_at = now(), version = version + 1, updated_at = now() WHERE id = $1`, [b.id]);
      await newRefund(c, b, b.fee_vnd);
      await event(c, b.id, 'CANCELLED', req.account.id);
      await event(c, b.id, 'REFUND_REQUESTED', req.account.id);
      return { status: 200, data: bookingDto(await loadBooking(c, b.id, req.account.id)), message: 'BOOKING_CANCELLED' };
    }),
  ));

  // Mo phong tien do hoan tien: moi lan kiem tra tien mot buoc. O production giu nguyen cho ben thanh toan cap nhat.
  r.post('/bookings/:id/refund/check', h(async (req, res) => {
    const out = await withTx(pool, async (c) => {
      const b = await loadBooking(c, req.params.id, req.account.id, { lock: true });
      if (!b.refund_reference) throw stateConflict('Lich chua co yeu cau hoan tien.');
      if (isSimulationAllowed() && b.refund_status !== 'VERIFIED') {
        const next = b.refund_status === 'REQUESTED' ? 'PROCESSING' : 'VERIFIED';
        await c.query(`UPDATE booking_refunds SET status = $2, updated_at = now(), verified_at = ${next === 'VERIFIED' ? 'now()' : 'NULL'} WHERE booking_id = $1`, [b.id, next]);
        await event(c, b.id, 'REFUND_UPDATED', req.account.id, { status: next });
      }
      return bookingDto(await loadBooking(c, b.id, req.account.id));
    });
    ok(res, out, 'REFUND_CHECKED');
  }));

  return r;
}
