import { Router } from 'express';
import { ok } from '../http/envelope.js';
import { conflict, invalid, notFound, stateConflict, versionConflict } from '../http/errors.js';
import { h, runIdempotent } from '../http/middleware.js';
import { isRecord, str } from '../lib/validate.js';

// Flow 17 theo docs/support-api-assumptions.md. Tiep nhan chua la ket luan; bien phap chua chung minh hoan tien hay hieu chinh tai lieu da xong.
// Nhan vien ho tro (phan tuyen, quyet dinh) o ung dung khac: chi co endpoint /dev/* de thu ngoai production.
const CATEGORIES = ['TECHNICAL', 'PAYMENT', 'CLINICAL', 'PRIVACY'];
const MAX_TEXT = 2000;
const validText = (s) => typeof s === 'string' && s.trim().length > 0 && s.length <= MAX_TEXT;

export async function caseDto(q, c) {
  const events = (await q.query('SELECT detail, created_at FROM support_case_events WHERE case_id = $1 ORDER BY created_at, id', [c.id])).rows;
  const ap = (await q.query('SELECT reason, decision_version, created_at FROM support_case_appeals WHERE case_id = $1 ORDER BY decision_version DESC LIMIT 1', [c.id])).rows[0];
  return {
    case_id: c.id,
    category: c.category,
    reference: c.reference,
    description: c.description,
    attachment_name: c.attachment_name,
    status: c.status,
    version: c.version,
    measure: c.measure,
    decision: c.decision,
    appeal: ap ? { reason: ap.reason, decision_version: ap.decision_version, created_at: new Date(ap.created_at).toISOString() } : null,
    history: events.map((e) => ({ at: new Date(e.created_at).toISOString(), text: e.detail })),
    created_at: new Date(c.created_at).toISOString(),
    updated_at: new Date(c.updated_at).toISOString(),
  };
}

export function supportRouter(pool) {
  const r = Router();

  async function mine(q, id, accountId, { lock = false } = {}) {
    const c = (await q.query(`SELECT * FROM support_cases WHERE id = $1 AND account_id = $2 ${lock ? 'FOR UPDATE' : ''}`, [String(id), accountId])).rows[0];
    if (!c) throw notFound('Khong tim thay phan anh.');
    return c;
  }
  const addEvent = (c, caseId, type, actor, text) => c.query('INSERT INTO support_case_events (case_id, event_type, actor_account_id, detail) VALUES ($1, $2, $3, $4)', [caseId, type, actor, text]);

  r.get('/cases', h(async (req, res) => {
    const rows = (await pool.query('SELECT * FROM support_cases WHERE account_id = $1 ORDER BY created_at DESC, id DESC', [req.account.id])).rows;
    ok(res, { items: await Promise.all(rows.map((c) => caseDto(pool, c))) }, 'CASES_FOUND');
  }));

  r.get('/cases/:id', h(async (req, res) => ok(res, await caseDto(pool, await mine(pool, req.params.id, req.account.id)), 'CASE_FOUND')));

  r.post('/cases', h(async (req, res) =>
    runIdempotent(pool, req, res, { scope: 'SUPPORT_CASE', command: 'CREATE_CASE' }, async (c) => {
      const b = isRecord(req.body) ? req.body : {};
      const reference = typeof b.reference === 'string' ? b.reference.trim() : '';
      const attachment = typeof b.attachment_name === 'string' ? b.attachment_name.trim() : '';
      const f = {};
      if (!CATEGORIES.includes(b.category)) f.category = 'Nhom phan anh khong hop le.';
      if (!validText(b.description)) f.description = 'Mo ta can 1-2000 ky tu.';
      if (reference.length > 64) f.reference = 'Ma tham chieu toi da 64 ky tu.';
      if (attachment.length > 128) f.attachment_name = 'Ten tep toi da 128 ky tu.';
      if (b.confirmed !== true) f.confirmed = 'Can xac nhan da xem lai noi dung.';
      if (Object.keys(f).length) throw invalid('Du lieu phan anh khong hop le.', f);
      const row = (await c.query('INSERT INTO support_cases (account_id, category, reference, description, attachment_name) VALUES ($1, $2, $3, $4, $5) RETURNING *', [req.account.id, b.category, reference, b.description.trim(), attachment || null])).rows[0];
      await addEvent(c, row.id, 'RECEIVED', req.account.id, 'Da tiep nhan phan anh');
      return { status: 201, data: await caseDto(c, row), message: 'CASE_CREATED' };
    }),
  ));

  r.post('/cases/:id/supplements', h(async (req, res) =>
    runIdempotent(pool, req, res, { scope: 'SUPPORT_CASE', command: 'SUPPLEMENT_CASE' }, async (c) => {
      const cs = await mine(c, req.params.id, req.account.id, { lock: true });
      const text = req.body?.text;
      if (!validText(text)) throw invalid('Noi dung bo sung can 1-2000 ky tu.', { text: 'Khong hop le.' });
      await addEvent(c, cs.id, 'SUPPLEMENT', req.account.id, `Bo sung: ${text.trim()}`);
      await c.query('UPDATE support_cases SET updated_at = now() WHERE id = $1', [cs.id]);
      return { status: 200, data: await caseDto(c, await mine(c, cs.id, req.account.id)), message: 'CASE_SUPPLEMENTED' };
    }),
  ));

  // Chi khang nghi khi da co quyet dinh va dung phien ban quyet dinh nguoi dung da doc; moi quyet dinh mot lan.
  r.post('/cases/:id/appeals', h(async (req, res) =>
    runIdempotent(pool, req, res, { scope: 'SUPPORT_CASE', command: 'APPEAL_CASE' }, async (c) => {
      const cs = await mine(c, req.params.id, req.account.id, { lock: true });
      const b = isRecord(req.body) ? req.body : {};
      if (cs.status !== 'DECIDED' || !cs.decision) throw stateConflict('Chi khang nghi sau khi co quyet dinh.');
      if (!Number.isInteger(b.decision_version) || b.decision_version !== cs.version) throw versionConflict('Quyet dinh vua duoc cap nhat. Hay mo lai ca de doc ket qua moi nhat.');
      if (!validText(b.reason)) throw invalid('Ly do khang nghi can 1-2000 ky tu.', { reason: 'Khong hop le.' });
      try {
        await c.query('INSERT INTO support_case_appeals (case_id, decision_version, reason) VALUES ($1, $2, $3)', [cs.id, cs.version, b.reason.trim()]);
      } catch (e) {
        if (e.code === '23505') throw conflict('RESOURCE_STATE_CONFLICT', 'Quyet dinh nay da duoc khang nghi.');
        throw e;
      }
      await c.query(`UPDATE support_cases SET status = 'APPEALED', updated_at = now() WHERE id = $1`, [cs.id]);
      await addEvent(c, cs.id, 'APPEALED', req.account.id, `Da nhan khang nghi cho quyet dinh v${cs.version}`);
      return { status: 200, data: await caseDto(c, await mine(c, cs.id, req.account.id)), message: 'CASE_APPEALED' };
    }),
  ));

  return r;
}
