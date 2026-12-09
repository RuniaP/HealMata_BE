import { Router } from 'express';
import { withTx } from '../db.js';
import { ok } from '../http/envelope.js';
import { forbidden, invalid, stateConflict, versionConflict } from '../http/errors.js';
import { h, runIdempotent } from '../http/middleware.js';
import { expectedVersion, isRecord, str } from '../lib/validate.js';
import { loadBooking } from './booking.js';

// Flow 16 theo docs/consult-api-assumptions.md: packet chia se, phien tu van, tai lieu sau tu van. Tat ca gan voi MOT lich.
// Cuoc goi hinh chua co dich vu that: app mo phong hinh/tieng; server chi giu TRANG THAI phien.
const SCOPES = ['MEDICINE', 'HEALTH', 'REPORT'];
const iso = (v) => (v ? new Date(v).toISOString() : null);

const packetDto = (b, p) => ({
  booking_id: b.id,
  shared: p?.shared ?? false,
  version: p?.version ?? 1,
  scope: p?.scope ?? [],
  report_ids: p?.report_ids ?? [],
  shared_at: iso(p?.shared_at),
  recipient_name: b.doctor_name,
});
const sessionDto = (b, s) => ({ booking_id: b.id, status: s?.status ?? 'WAITING', joined_at: iso(s?.joined_at), ended_at: iso(s?.ended_at), service_confirmed: !!s?.service_confirmed_at });

export function consultRouter(pool) {
  const r = Router();
  const B = '/bookings/:id';

  /** Packet hien tai; lich bi huy thi quyen xem tu thu hoi (server lam, ghi lai mot phien ban). */
  async function currentPacket(c, b, { lock = false } = {}) {
    let p = (await c.query(`SELECT * FROM consult_packets WHERE booking_id = $1 ${lock ? 'FOR UPDATE' : ''}`, [b.id])).rows[0];
    if (p && p.shared && b.status === 'CANCELLED') {
      const version = p.version + 1;
      await c.query(`UPDATE consult_packets SET shared = FALSE, scope = '{}', report_ids = '{}', version = $2, updated_at = now() WHERE id = $1`, [p.id, version]);
      await c.query(`INSERT INTO consult_packet_revisions (packet_id, version, shared, scope, report_ids, actor_account_id) VALUES ($1, $2, FALSE, '{}', '{}', NULL)`, [p.id, version]);
      p = (await c.query('SELECT * FROM consult_packets WHERE id = $1', [p.id])).rows[0];
    }
    return p;
  }
  const sessionRow = async (c, id, lock = false) => (await c.query(`SELECT * FROM consult_sessions WHERE booking_id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0];

  r.get(`${B}/packet`, h(async (req, res) => {
    const out = await withTx(pool, async (c) => {
      const b = await loadBooking(c, req.params.id, req.account.id);
      return packetDto(b, await currentPacket(c, b));
    });
    ok(res, out, 'PACKET_FOUND');
  }));

  r.post(`${B}/packet/shares`, h(async (req, res) =>
    runIdempotent(pool, req, res, { scope: 'CONSULT', command: 'SHARE_PACKET' }, async (c) => {
      const b = await loadBooking(c, req.params.id, req.account.id, { lock: true });
      if (b.patient_owner !== req.account.id) throw forbidden('Chi chu ho so moi chia se du lieu cho buoi tu van.');
      const body = isRecord(req.body) ? req.body : {};
      const p = await currentPacket(c, b, { lock: true });
      const s = await sessionRow(c, b.id);
      if (b.status !== 'CONFIRMED' || s?.status === 'ENDED') throw stateConflict('Lich khong con chia se duoc (chua xac nhan hoac buoi tu van da ket thuc).');
      const ev = expectedVersion(body);
      if ((p?.version ?? 1) !== ev) throw versionConflict();
      const scope = Array.isArray(body.scope) ? body.scope : [];
      const reports = Array.isArray(body.report_ids) ? body.report_ids : [];
      const norm = SCOPES.filter((x) => scope.includes(x));
      if (norm.length === 0 || norm.length !== scope.length) throw invalid('Chon it nhat mot nhom du lieu hop le, khong trung.', { scope: 'MEDICINE, HEALTH, REPORT.' });
      if (norm.includes('REPORT') && (reports.length === 0 || reports.length > 20 || !reports.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 64))) throw invalid('Chia se bao cao can co ma bao cao.', { report_ids: 'Can 1-20 ma bao cao.' });
      const reportIds = norm.includes('REPORT') ? reports : [];
      const version = (p?.version ?? 1) + 1;
      let packet = p;
      if (p) {
        await c.query('UPDATE consult_packets SET shared = TRUE, scope = $2, report_ids = $3, version = $4, shared_at = now(), shared_by_account_id = $5, updated_at = now() WHERE id = $1', [p.id, norm, reportIds, version, req.account.id]);
      } else {
        packet = (await c.query('INSERT INTO consult_packets (booking_id, shared, version, scope, report_ids, shared_at, shared_by_account_id) VALUES ($1, TRUE, $2, $3, $4, now(), $5) RETURNING id', [b.id, version, norm, reportIds, req.account.id])).rows[0];
      }
      await c.query('INSERT INTO consult_packet_revisions (packet_id, version, shared, scope, report_ids, actor_account_id) VALUES ($1, $2, TRUE, $3, $4, $5)', [packet.id, version, norm, reportIds, req.account.id]);
      return { status: 200, data: packetDto(b, await currentPacket(c, b)), message: 'PACKET_SHARED' };
    }),
  ));

  // Thu hoi luon duoc phep (ke ca sau khi phien ket thuc).
  r.post(`${B}/packet/revocations`, h(async (req, res) =>
    runIdempotent(pool, req, res, { scope: 'CONSULT', command: 'REVOKE_PACKET' }, async (c) => {
      const b = await loadBooking(c, req.params.id, req.account.id, { lock: true });
      if (b.patient_owner !== req.account.id) throw forbidden('Chi chu ho so moi thu hoi quyen xem packet.');
      const ev = expectedVersion(isRecord(req.body) ? req.body : {});
      const p = await currentPacket(c, b, { lock: true });
      if (!p?.shared) throw stateConflict('Packet chua duoc chia se.');
      if (p.version !== ev) throw versionConflict();
      const version = p.version + 1;
      await c.query(`UPDATE consult_packets SET shared = FALSE, scope = '{}', report_ids = '{}', version = $2, updated_at = now() WHERE id = $1`, [p.id, version]);
      await c.query(`INSERT INTO consult_packet_revisions (packet_id, version, shared, scope, report_ids, actor_account_id) VALUES ($1, $2, FALSE, '{}', '{}', $3)`, [p.id, version, req.account.id]);
      return { status: 200, data: packetDto(b, await currentPacket(c, b)), message: 'PACKET_REVOKED' };
    }),
  ));

  // ----- phien tu van
  r.get(`${B}/session`, h(async (req, res) => {
    const b = await loadBooking(pool, req.params.id, req.account.id);
    ok(res, sessionDto(b, await sessionRow(pool, b.id)), 'SESSION_FOUND');
  }));

  r.post(`${B}/session/join`, h(async (req, res) =>
    runIdempotent(pool, req, res, { scope: 'CONSULT', command: 'JOIN_SESSION' }, async (c) => {
      const b = await loadBooking(c, req.params.id, req.account.id, { lock: true });
      const s = await sessionRow(c, b.id, true);
      if (b.status !== 'CONFIRMED' || s?.status === 'ENDED') throw stateConflict('Can lich da xac nhan va phien chua ket thuc de tham gia.');
      if (!s) await c.query(`INSERT INTO consult_sessions (booking_id, status, joined_at) VALUES ($1, 'CONNECTED', now())`, [b.id]);
      else await c.query(`UPDATE consult_sessions SET status = 'CONNECTED', joined_at = COALESCE(joined_at, now()), updated_at = now() WHERE booking_id = $1`, [b.id]);
      return { status: 200, data: sessionDto(b, await sessionRow(c, b.id)), message: 'SESSION_JOINED' };
    }),
  ));

  r.post(`${B}/session/reconnect`, h(async (req, res) => {
    const out = await withTx(pool, async (c) => {
      const b = await loadBooking(c, req.params.id, req.account.id, { lock: true });
      const s = await sessionRow(c, b.id, true);
      if (!s || s.status === 'WAITING' || s.status === 'ENDED') throw stateConflict('Khong the noi lai phien nay.');
      await c.query(`UPDATE consult_sessions SET status = 'CONNECTED', updated_at = now() WHERE booking_id = $1`, [b.id]);
      return sessionDto(b, await sessionRow(c, b.id));
    });
    ok(res, out, 'SESSION_RECONNECTED');
  }));

  // Ket thuc ket noi chua tu xac nhan dich vu hoan tat.
  r.post(`${B}/session/leave`, h(async (req, res) =>
    runIdempotent(pool, req, res, { scope: 'CONSULT', command: 'LEAVE_SESSION' }, async (c) => {
      const b = await loadBooking(c, req.params.id, req.account.id, { lock: true });
      const s = await sessionRow(c, b.id, true);
      if (s?.status === 'ENDED') return { status: 200, data: sessionDto(b, s), message: 'SESSION_ENDED' };
      if (!s || s.status === 'WAITING') throw stateConflict('Ban chua tham gia buoi tu van.');
      await c.query(`UPDATE consult_sessions SET status = 'ENDED', ended_at = now(), updated_at = now() WHERE booking_id = $1`, [b.id]);
      return { status: 200, data: sessionDto(b, await sessionRow(c, b.id)), message: 'SESSION_ENDED' };
    }),
  ));

  // ----- tai lieu: nguoi dung chi thay ban DA CONG BO.
  r.get(`${B}/document`, h(async (req, res) => {
    const b = await loadBooking(pool, req.params.id, req.account.id);
    const d = (await pool.query('SELECT d.*, dr.display_name AS author_name FROM consult_documents d JOIN doctors dr ON dr.id = d.author_doctor_id WHERE d.booking_id = $1', [b.id])).rows[0];
    if (!d || d.status !== 'PUBLISHED') {
      return ok(res, { booking_id: b.id, status: 'NOT_PUBLISHED', version: 0, title: '', body: '', author_name: b.doctor_name, published_at: null, previous_versions: 0 }, 'DOCUMENT_FOUND');
    }
    const v = (await pool.query('SELECT * FROM consult_document_versions WHERE document_id = $1 ORDER BY version DESC', [d.id])).rows;
    ok(res, { booking_id: b.id, status: 'PUBLISHED', version: v[0].version, title: v[0].title, body: v[0].body, author_name: d.author_name, published_at: iso(v[0].published_at), previous_versions: v.length - 1 }, 'DOCUMENT_FOUND');
  }));

  return r;
}
