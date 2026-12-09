import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { withTx } from '../db.js';
import { ok } from '../http/envelope.js';
import { conflict, invalid, notFound, stateConflict } from '../http/errors.js';
import { h } from '../http/middleware.js';
import { EMAIL_RE, isRecord, normEmail, str } from '../lib/validate.js';

// CHI NGOAI PRODUCTION. Gia lap cac viec ma app nguoi dung khong lam duoc: bac si (xac nhan dich vu, cong bo/hieu chinh tai lieu),
// ket noi gian doan, nhan vien ho tro (phan tuyen, quyet dinh). Chi doi trang thai trong database, khong hoan tien hay sua gi that.
const TEAM = { TECHNICAL: 'Ho tro ky thuat', PAYMENT: 'Finance', CLINICAL: 'Review chuyen mon', PRIVACY: 'Privacy' };
const MEASURES = ['EXPLAIN', 'REFUND_REVIEW', 'AMEND_REVIEW', 'HOLD'];
const SAMPLE_BODY = 'Noi dung minh hoa: trao doi ve thoi quen ngu va lich dung thuoc buoi sang. Goi y ghi nhan giac ngu moi ngay trong hai tuan de mang theo lan tu van sau.';

export function devRouter(pool) {
  const r = Router();

  async function booking(c, id) {
    const b = (await c.query('SELECT id, doctor_id FROM bookings WHERE id = $1', [id])).rows[0];
    if (!b) throw notFound('Lich tu van khong ton tai.');
    return b;
  }

  r.post('/consult/:id/interrupt', h(async (req, res) => {
    await withTx(pool, async (c) => {
      const b = await booking(c, req.params.id);
      await c.query(`UPDATE consult_sessions SET status = 'INTERRUPTED', updated_at = now() WHERE booking_id = $1 AND status = 'CONNECTED'`, [b.id]);
    });
    ok(res, { booking_id: req.params.id }, 'DEV_INTERRUPTED');
  }));

  r.post('/consult/:id/service-confirmed', h(async (req, res) => {
    await withTx(pool, async (c) => {
      const b = await booking(c, req.params.id);
      await c.query(`INSERT INTO consult_sessions (booking_id) VALUES ($1) ON CONFLICT (booking_id) DO NOTHING`, [b.id]);
      await c.query('UPDATE consult_sessions SET service_confirmed_at = COALESCE(service_confirmed_at, now()), service_confirmed_by_doctor_id = $2, updated_at = now() WHERE booking_id = $1', [b.id, b.doctor_id]);
    });
    ok(res, { booking_id: req.params.id }, 'DEV_SERVICE_CONFIRMED');
  }));

  r.post('/consult/:id/publish-document', h(async (req, res) => {
    await withTx(pool, async (c) => {
      const b = await booking(c, req.params.id);
      let d = (await c.query('SELECT * FROM consult_documents WHERE booking_id = $1 FOR UPDATE', [b.id])).rows[0];
      if (d?.status === 'PUBLISHED') return;
      d ??= (await c.query(`INSERT INTO consult_documents (booking_id, author_doctor_id, draft_title, draft_body) VALUES ($1, $2, 'Tom tat buoi tu van', $3) RETURNING *`, [b.id, b.doctor_id, SAMPLE_BODY])).rows[0];
      await c.query(`INSERT INTO consult_document_versions (document_id, version, title, body) VALUES ($1, 1, 'Tom tat buoi tu van', $2)`, [d.id, SAMPLE_BODY]);
      await c.query(`UPDATE consult_documents SET status = 'PUBLISHED', current_version = 1, published_at = now(), updated_at = now() WHERE id = $1`, [d.id]);
    });
    ok(res, { booking_id: req.params.id }, 'DEV_DOCUMENT_PUBLISHED');
  }));

  r.post('/consult/:id/amend-document', h(async (req, res) => {
    await withTx(pool, async (c) => {
      const b = await booking(c, req.params.id);
      const d = (await c.query('SELECT * FROM consult_documents WHERE booking_id = $1 FOR UPDATE', [b.id])).rows[0];
      if (!d || d.status !== 'PUBLISHED') throw stateConflict('Tai lieu chua cong bo.');
      const v = d.current_version + 1;
      await c.query('INSERT INTO consult_document_versions (document_id, version, title, body, reason) VALUES ($1, $2, $3, $4, $5)', [d.id, v, 'Tom tat buoi tu van', `${SAMPLE_BODY}\n\nBo sung: hen theo doi lai sau hai tuan.`, 'Bo sung ghi chu theo doi']);
      await c.query('UPDATE consult_documents SET current_version = $2, published_at = now(), updated_at = now() WHERE id = $1', [d.id, v]);
    });
    ok(res, { booking_id: req.params.id }, 'DEV_DOCUMENT_AMENDED');
  }));

  r.post('/support/:id/route', h(async (req, res) => {
    await withTx(pool, async (c) => {
      const cs = (await c.query('SELECT * FROM support_cases WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
      if (!cs) throw notFound('Khong tim thay phan anh.');
      if (cs.status !== 'RECEIVED') return;
      await c.query(`UPDATE support_cases SET status = 'IN_REVIEW', updated_at = now() WHERE id = $1`, [cs.id]);
      await c.query(`INSERT INTO support_case_events (case_id, event_type, detail) VALUES ($1, 'ROUTED', $2)`, [cs.id, `Da phan tuyen den ${TEAM[cs.category]}`]);
    });
    ok(res, { case_id: req.params.id }, 'DEV_CASE_ROUTED');
  }));

  r.post('/support/:id/decide', h(async (req, res) => {
    const measure = req.body?.measure;
    if (!MEASURES.includes(measure)) throw invalid('measure khong hop le.', { measure: MEASURES.join(', ') });
    const decision = str(req.body?.decision) || 'Da kiem tra bang chung cua ca va thong tin ket qua phien.';
    await withTx(pool, async (c) => {
      const cs = (await c.query('SELECT * FROM support_cases WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
      if (!cs) throw notFound('Khong tim thay phan anh.');
      if (cs.status === 'DECIDED') return;
      const v = cs.version + 1;
      await c.query(`UPDATE support_cases SET status = 'DECIDED', version = $2, measure = $3, decision = $4, updated_at = now() WHERE id = $1`, [cs.id, v, measure, decision]);
      await c.query(`INSERT INTO support_case_events (case_id, event_type, detail) VALUES ($1, 'DECIDED', $2)`, [cs.id, `Cong bo quyet dinh v${v}: ${decision}`]);
    });
    ok(res, { case_id: req.params.id }, 'DEV_CASE_DECIDED');
  }));

  return r;
}

/**
 * CHI NGOAI PRODUCTION, khong can dang nhap: tao nhanh tai khoan thu (backend chinh chua co dang ky email).
 * POST /dev/register { email, password (>= 8 ky tu), full_name? } -> 201 { id, email }
 */
export function devPublicRouter(pool) {
  const r = Router();
  r.post('/register', h(async (req, res) => {
    const b = isRecord(req.body) ? req.body : {};
    const email = normEmail(b.email);
    const f = {};
    if (!EMAIL_RE.test(email) || email.length > 255) f.email = 'Email khong hop le.';
    if (typeof b.password !== 'string' || b.password.length < 8 || b.password.length > 128) f.password = 'Mat khau 8-128 ky tu.';
    if (b.full_name != null && (typeof b.full_name !== 'string' || b.full_name.length > 255)) f.full_name = 'Ten toi da 255 ky tu.';
    if (Object.keys(f).length) throw invalid('Du lieu dang ky khong hop le.', f);
    if ((await pool.query('SELECT 1 FROM users WHERE lower(email) = $1', [email])).rowCount) throw conflict('EMAIL_ALREADY_EXISTS', 'Email da duoc dung.');
    const hash = await bcrypt.hash(b.password, 10);
    const u = (await pool.query(`INSERT INTO users (email, full_name, password_hash, status, first_setup_completed, email_verified_at) VALUES ($1, $2, $3, 'active', FALSE, now()) RETURNING id, email`, [email, str(b.full_name) || null, hash])).rows[0];
    ok(res, { id: u.id, email: u.email }, 'DEV_USER_CREATED', 201);
  }));
  return r;
}
