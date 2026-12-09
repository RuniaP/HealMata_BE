import { Router } from 'express';
import { ok } from '../http/envelope.js';
import { invalid, notFound, stateConflict, versionConflict } from '../http/errors.js';
import { h, runIdempotent } from '../http/middleware.js';
import { getAccess, need } from '../lib/access.js';
import { addDays, nowMs, zonedToUtcMs } from '../lib/time.js';
import { expectedVersion, isRealDate, isRecord, isUuid, str } from '../lib/validate.js';

// Flow 04 theo docs/health-api-assumptions.md. Huyet ap luu hai so (tam thu, tam truong); app doc/gui chuoi "118 / 76".
const METRICS = ['BLOOD_PRESSURE', 'HEART_RATE', 'WEIGHT', 'TEMPERATURE'];
const SOURCES = ['SELF_ENTRY', 'EXTERNAL_DEVICE', 'CAREGIVER_ENTRY', 'SELF_REPORT'];
const NUMERIC_ANSWERS = new Set(['feeling', 'sleepHours', 'sleepQuality', 'activityMinutes', 'stress', 'severity']);
const QUESTION_CODE_RE = /^[A-Za-z][A-Za-z0-9_]{0,29}$/;

/** Doc chuoi so do thanh [primary, secondary]; sai thi tra thong bao loi. */
export function parseValue(metric, value) {
  const s = String(value ?? '').trim();
  if (metric === 'BLOOD_PRESSURE') {
    const m = /^(\d{2,3})\s*\/\s*(\d{2,3})$/.exec(s);
    if (!m) return { error: 'Huyet ap co dang 118 / 76.' };
    const [sys, dia] = [Number(m[1]), Number(m[2])];
    if (sys < 50 || sys > 300 || dia < 30 || dia > 200 || sys <= dia) return { error: 'Gia tri huyet ap ngoai khoang hop ly.' };
    return { primary: sys, secondary: dia };
  }
  const n = Number(s.replace(',', '.'));
  const range = { HEART_RATE: [20, 300], WEIGHT: [1, 500], TEMPERATURE: [30, 45] }[metric];
  if (!/^\d+([.,]\d+)?$/.test(s) || !range || n < range[0] || n > range[1]) return { error: 'Gia tri ngoai khoang hop ly.' };
  return { primary: n, secondary: null };
}

export const formatValue = (metric, a, b) => (metric === 'BLOOD_PRESSURE' ? `${a} / ${b}` : String(Number(a)));

const parseWhen = (v) => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

const actorName = (u) => u.full_name || String(u.email ?? 'Nguoi dung').split('@')[0];

async function loadRecord(q, profileId, id) {
  if (!isUuid(id)) throw notFound('Ban ghi khong ton tai.');
  const r = (await q.query(`SELECT r.*, u.full_name, u.email FROM health_records r JOIN users u ON u.id = r.actor_account_id WHERE r.id = $1 AND r.profile_id = $2`, [id, profileId])).rows[0];
  if (!r) throw notFound('Ban ghi khong ton tai.');
  return r;
}

/** Dung HealthRecordDto day du (kem revisions + answers) cho cac ban ghi da nap. */
async function dtoFor(q, rows) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const revs = (
    await q.query(
      `SELECT v.*, u.full_name, u.email FROM health_record_revisions v JOIN users u ON u.id = v.actor_account_id WHERE v.record_id = ANY($1::uuid[]) ORDER BY v.record_id, v.version`,
      [ids],
    )
  ).rows;
  const ans = (await q.query('SELECT record_id, question_code, answer_value FROM health_checkin_answers WHERE record_id = ANY($1::uuid[])', [ids])).rows;
  return rows.map((r) => {
    const mine = revs.filter((v) => v.record_id === r.id);
    // App hien "truoc / sau": moi phan tu la TRANG THAI TRUOC mot lan sua, kem ly do va gio sua.
    const revisions = mine.slice(1).map((next, i) => {
      const prev = mine[i];
      return { version: prev.version, value: formatValue(r.metric, prev.value_primary, prev.value_secondary), measured_at: new Date(prev.measured_at).toISOString(), reason: next.reason, actor_name: actorName(prev), recorded_at: new Date(next.created_at).toISOString() };
    });
    let answers = null;
    if (r.kind === 'CHECKIN') {
      answers = {};
      for (const a of ans.filter((x) => x.record_id === r.id)) answers[a.question_code] = a.answer_value === null ? null : NUMERIC_ANSWERS.has(a.question_code) && !Number.isNaN(Number(a.answer_value)) ? Number(a.answer_value) : a.answer_value;
    }
    return {
      record_id: r.id,
      profile_id: r.profile_id,
      kind: r.kind,
      metric: r.metric,
      value: r.kind === 'CHECKIN' ? '' : formatValue(r.metric, r.value_primary, r.value_secondary),
      unit: r.kind === 'CHECKIN' ? '' : r.unit,
      measured_at: new Date(r.measured_at).toISOString(),
      source: r.source,
      actor_name: actorName(r),
      version: r.version,
      revisions,
      answers,
      questionnaire_version: r.questionnaire_version,
    };
  });
}

export function healthRouter(pool) {
  const r = Router({ mergeParams: true });
  const P = '/profiles/:profileId/health-records';

  r.get(
    P,
    h(async (req, res) => {
      const access = need(await getAccess(pool, req.account.id, req.params.profileId), 'health');
      const { from, to } = req.query;
      if (!isRealDate(from) || !isRealDate(to) || to < from) throw invalid('from, to phai la YYYY-MM-DD va to khong truoc from.');
      const tz = access.profile.timezone;
      const lo = new Date(zonedToUtcMs(from, '00:00', tz)).toISOString();
      const hi = new Date(zonedToUtcMs(addDays(to, 1), '00:00', tz)).toISOString();
      const rows = (
        await pool.query(
          `SELECT r.*, u.full_name, u.email FROM health_records r JOIN users u ON u.id = r.actor_account_id
            WHERE r.profile_id = $1 AND r.measured_at >= $2 AND r.measured_at < $3 ORDER BY r.measured_at DESC, r.id`,
          [access.profile.id, lo, hi],
        )
      ).rows;
      ok(res, { items: await dtoFor(pool, rows), next_cursor: null }, 'HEALTH_RECORDS_FOUND');
    }),
  );

  r.get(
    `${P}/:id`,
    h(async (req, res) => {
      const access = need(await getAccess(pool, req.account.id, req.params.profileId), 'health');
      const rec = await loadRecord(pool, access.profile.id, req.params.id);
      ok(res, (await dtoFor(pool, [rec]))[0], 'HEALTH_RECORD_FOUND');
    }),
  );

  r.post(
    P,
    h(async (req, res) =>
      runIdempotent(pool, req, res, { scope: 'HEALTH_RECORD', command: 'CREATE_RECORD' }, async (c) => {
        const access = need(await getAccess(c, req.account.id, req.params.profileId), 'health', 'write');
        const b = isRecord(req.body) ? req.body : {};
        const f = {};
        const isCheckin = b.kind === 'CHECKIN';
        if (!['MEASUREMENT', 'CHECKIN'].includes(b.kind)) f.kind = 'kind phai la MEASUREMENT hoac CHECKIN.';
        if (isCheckin ? b.metric !== 'CHECKIN' : !METRICS.includes(b.metric)) f.metric = 'metric khong hop le.';
        if (!SOURCES.includes(b.source)) f.source = 'source khong hop le.';
        else if (access.owner === (b.source === 'CAREGIVER_ENTRY')) f.source = access.owner ? 'Chu ho so khong dung nguon CAREGIVER_ENTRY.' : 'Nhap ho phai dung nguon CAREGIVER_ENTRY.';
        const when = parseWhen(b.measured_at);
        if (!when) f.measured_at = 'measured_at la thoi diem ISO co mui gio.';
        else if (when.getTime() > nowMs() + 60000) f.measured_at = 'Thoi diem do khong duoc o tuong lai.';
        let pv = { primary: null, secondary: null };
        const unit = str(b.unit);
        if (!isCheckin && !f.metric) {
          pv = parseValue(b.metric, b.value);
          if (pv.error) f.value = pv.error;
          if (!unit || unit.length > 20) f.unit = 'unit can 1-20 ky tu.';
        }
        const answers = isRecord(b.answers) ? b.answers : null;
        if (isCheckin) {
          if (!answers || Object.keys(answers).length === 0) f.answers = 'Check-in can it nhat mot dap an.';
          else for (const [k, v] of Object.entries(answers)) if (!QUESTION_CODE_RE.test(k) || !(v === null || typeof v === 'number' || typeof v === 'string') || String(v ?? '').length > 100) f.answers = 'Dap an khong hop le.';
        }
        const entryId = b.client_entry_id == null ? null : str(b.client_entry_id);
        if (entryId !== null && (entryId.length < 1 || entryId.length > 64)) f.client_entry_id = 'client_entry_id toi da 64 ky tu.';
        if (Object.keys(f).length) throw invalid('Du lieu ghi nhan suc khoe khong hop le.', f);

        // Cung mot luot (client_entry_id) chi mot ban ghi: tra lai ban ghi da co.
        if (entryId) {
          const ex = (await c.query('SELECT id FROM health_records WHERE profile_id = $1 AND client_entry_id = $2', [access.profile.id, entryId])).rows[0];
          if (ex) return { status: 200, data: (await dtoFor(c, [await loadRecord(c, access.profile.id, ex.id)]))[0], message: 'HEALTH_RECORD_EXISTS' };
        }
        const rec = (
          await c.query(
            `INSERT INTO health_records (profile_id, kind, metric, value_primary, value_secondary, unit, measured_at, timezone, source, actor_account_id, client_entry_id, questionnaire_version)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
            [access.profile.id, b.kind, b.metric, pv.primary, pv.secondary, isCheckin ? null : unit, when.toISOString(), access.profile.timezone, b.source, req.account.id, entryId, str(b.questionnaire_version) || null],
          )
        ).rows[0];
        if (isCheckin) {
          for (const [k, v] of Object.entries(answers)) await c.query('INSERT INTO health_checkin_answers (record_id, question_code, answer_value) VALUES ($1, $2, $3)', [rec.id, k, v === null ? null : String(v)]);
        } else {
          await c.query('INSERT INTO health_record_revisions (record_id, version, value_primary, value_secondary, measured_at, actor_account_id) VALUES ($1, 1, $2, $3, $4, $5)', [rec.id, pv.primary, pv.secondary, when.toISOString(), req.account.id]);
        }
        return { status: 201, data: (await dtoFor(c, [await loadRecord(c, access.profile.id, rec.id)]))[0], message: 'HEALTH_RECORD_CREATED' };
      }),
    ),
  );

  r.post(
    `${P}/:id/revisions`,
    h(async (req, res) =>
      runIdempotent(pool, req, res, { scope: 'HEALTH_RECORD', command: 'AMEND_RECORD' }, async (c) => {
        const access = need(await getAccess(c, req.account.id, req.params.profileId), 'health', 'write', 'edit');
        const b = isRecord(req.body) ? req.body : {};
        const ev = expectedVersion(b);
        if (!isUuid(req.params.id)) throw notFound('Ban ghi khong ton tai.');
        const rec = (await c.query('SELECT * FROM health_records WHERE id = $1 AND profile_id = $2 FOR UPDATE', [req.params.id, access.profile.id])).rows[0];
        if (!rec) throw notFound('Ban ghi khong ton tai.');
        if (rec.version !== ev) throw versionConflict();
        if (rec.kind !== 'MEASUREMENT') throw stateConflict('Chi so do moi hieu chinh duoc.');
        const f = {};
        const pv = parseValue(rec.metric, b.value);
        if (pv.error) f.value = pv.error;
        const when = parseWhen(b.measured_at);
        if (!when) f.measured_at = 'measured_at la thoi diem ISO co mui gio.';
        else if (when.getTime() > nowMs() + 60000) f.measured_at = 'Thoi diem do khong duoc o tuong lai.';
        const reason = str(b.reason);
        if (!reason || reason.length > 500) f.reason = 'Can nhap ly do (toi da 500 ky tu).';
        if (Object.keys(f).length) throw invalid('Du lieu hieu chinh khong hop le.', f);
        const version = rec.version + 1;
        await c.query('INSERT INTO health_record_revisions (record_id, version, value_primary, value_secondary, measured_at, reason, actor_account_id) VALUES ($1, $2, $3, $4, $5, $6, $7)', [rec.id, version, pv.primary, pv.secondary, when.toISOString(), reason, req.account.id]);
        await c.query('UPDATE health_records SET value_primary = $2, value_secondary = $3, measured_at = $4, version = $5, updated_at = now() WHERE id = $1', [rec.id, pv.primary, pv.secondary, when.toISOString(), version]);
        return { status: 201, data: (await dtoFor(c, [await loadRecord(c, access.profile.id, rec.id)]))[0], message: 'HEALTH_RECORD_AMENDED' };
      }),
    ),
  );
  return r;
}
