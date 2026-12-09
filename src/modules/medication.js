import { Router } from 'express';
import { ok } from '../http/envelope.js';
import { invalid, notFound, stateConflict, versionConflict } from '../http/errors.js';
import { h, runIdempotent } from '../http/middleware.js';
import { displayName, getAccess, need } from '../lib/access.js';
import { ensureOccurrences, generationWindow } from '../lib/doses.js';
import { addDays, isValidTimezone, localDate, nowMs, zonedToUtcMs } from '../lib/time.js';
import { TIME_RE, expectedVersion, isRealDate, isRecord, isUuid, str } from '../lib/validate.js';

// Flow 02 (lich thuoc) theo hop dong Backend; Flow 03 (lan dung, ghi nhan, lich su) theo docs/medication-api-assumptions.md.
const TYPES = ['DAILY', 'WEEKDAYS', 'ONE_TIME'];

function parseRecurrence(r) {
  const f = {};
  if (!isRecord(r)) throw invalid('recurrence la bat buoc.', { recurrence: 'Thieu lich lap.' });
  if (!TYPES.includes(r.type)) f['recurrence.type'] = 'type phai la DAILY, WEEKDAYS hoac ONE_TIME.';
  const times = Array.isArray(r.local_times) ? r.local_times : [];
  if (!times.length || times.length > 10 || !times.every((t) => typeof t === 'string' && TIME_RE.test(t)) || new Set(times).size !== times.length) f['recurrence.local_times'] = 'local_times la 1-10 gio HH:mm khong trung.';
  if (!isRealDate(r.start_date)) f['recurrence.start_date'] = 'start_date phai la YYYY-MM-DD.';
  if (r.end_date != null && !isRealDate(r.end_date)) f['recurrence.end_date'] = 'end_date phai la YYYY-MM-DD.';
  if (!f['recurrence.start_date'] && !f['recurrence.end_date'] && r.end_date && r.end_date < r.start_date) f['recurrence.end_date'] = 'end_date khong duoc truoc start_date.';
  let days;
  if (r.type === 'WEEKDAYS') {
    // Khong gui days_of_week: mac dinh thu 2-6 (giong backend chinh). Co gui thi phai la cac so nguyen 1-7 (1 = Thu 2), khong rong.
    days = r.days_of_week === undefined || r.days_of_week === null ? [1, 2, 3, 4, 5] : Array.isArray(r.days_of_week) ? [...new Set(r.days_of_week)] : [];
    if (!days.length || !days.every((d) => Number.isInteger(d) && d >= 1 && d <= 7)) f['recurrence.days_of_week'] = 'days_of_week la cac so nguyen 1-7 (1 = Thu 2), hoac bo trong de dung thu 2-6.';
  }
  if (Object.keys(f).length) throw invalid('Lich lap khong hop le.', f);
  const rule = { local_times: [...times].sort(), start_date: r.start_date, end_date: r.end_date ?? null };
  if (days) rule.days_of_week = days.sort((a, b) => a - b);
  return { type: r.type, rule };
}

const toRecurrence = (type, rule) => ({
  type,
  local_times: rule.local_times,
  start_date: rule.start_date,
  ...(rule.end_date ? { end_date: rule.end_date } : {}),
  ...(type === 'WEEKDAYS' ? { days_of_week: rule.days_of_week } : {}),
});

const scheduleDto = (r) => ({
  schedule_id: r.id,
  profile_id: r.profile_id,
  status: r.status,
  version: r.current_version,
  medication_name: r.medication_name,
  instructions: r.instructions,
  recurrence: toRecurrence(r.recurrence_type, r.recurrence_rule),
  timezone: r.timezone,
  effective_at: new Date(r.effective_at).toISOString(),
});

const SCHEDULE_SQL = `SELECT s.id, s.profile_id, s.status, s.current_version, r.medication_name, r.instructions, r.recurrence_type, r.recurrence_rule, r.timezone, r.effective_at
  FROM medication_schedules s JOIN schedule_revisions r ON r.schedule_id = s.id AND r.version = s.current_version`;

async function loadSchedule(q, profileId, scheduleId, { lock = false } = {}) {
  if (!isUuid(scheduleId)) throw notFound('Lich thuoc khong ton tai.');
  const row = (await q.query(`${SCHEDULE_SQL} WHERE s.id = $1 AND s.profile_id = $2 ${lock ? 'FOR UPDATE OF s' : ''}`, [scheduleId, profileId])).rows[0];
  if (!row) throw notFound('Lich thuoc khong ton tai.');
  return row;
}

const writeSummary = (operationId, s) => ({ operation_id: operationId, operation_status: 'SUCCEEDED', profile_id: s.profile_id, schedule_id: s.id, version: s.current_version, status: s.status, effective_at: new Date(s.effective_at).toISOString() });

/** Xoa cac lan dung TUONG LAI chua ghi nhan va chua co su kien (se sinh lai theo lich moi). */
async function dropFuturePending(c, scheduleId) {
  await c.query(
    `DELETE FROM dose_occurrences d WHERE d.schedule_id = $1 AND d.status = 'PENDING' AND d.scheduled_at > now()
        AND NOT EXISTS (SELECT 1 FROM dose_events e WHERE e.occurrence_id = d.id)`,
    [scheduleId],
  );
}

// ----- lan dung
const allowedActions = (access, status) => {
  const acts = status === 'TAKEN' ? ['AMEND_TAKEN', 'RETRACT_CONFIRMATION'] : ['CONFIRM_TAKEN'];
  if (access.owner) return acts;
  if (!access.scopes.has('write') || !access.scopes.has('medicine')) return [];
  return acts.filter((a) => a === 'CONFIRM_TAKEN' || access.scopes.has('edit'));
};

const eventDto = (e) => ({ event_id: e.id, type: e.event_type, reported_taken_at: e.reported_taken_at ? new Date(e.reported_taken_at).toISOString() : null, actor_name: e.actor_name, created_at: new Date(e.created_at).toISOString(), version: e.occurrence_version, reason: e.reason ?? null });
const currentEvent = (events) => {
  const last = events[events.length - 1];
  return last && last.type !== 'RETRACT_CONFIRMATION' ? last : null;
};
const reportStatus = (s) => (s === 'TAKEN' ? 'CONFIRMED' : 'NOT_REPORTED');

async function eventsFor(q, ids) {
  if (!ids.length) return new Map();
  const rows = (
    await q.query(
      `SELECT e.*, COALESCE(u.full_name, split_part(u.email, '@', 1)) AS actor_name FROM dose_events e JOIN users u ON u.id = e.actor_account_id
        WHERE e.occurrence_id = ANY($1::text[]) ORDER BY e.occurrence_id, e.occurrence_version`,
      [ids],
    )
  ).rows;
  const m = new Map();
  for (const e of rows) m.set(e.occurrence_id, [...(m.get(e.occurrence_id) ?? []), eventDto(e)]);
  return m;
}

const OCC_SQL = `SELECT d.id, d.schedule_id, d.schedule_version, d.profile_id, d.scheduled_at, d.timezone, d.status, d.version,
    COALESCE(rv.medication_name, cur.medication_name) AS medication_name, COALESCE(rv.instructions, cur.instructions) AS instructions
  FROM dose_occurrences d
  JOIN medication_schedules s ON s.id = d.schedule_id
  JOIN schedule_revisions cur ON cur.schedule_id = s.id AND cur.version = s.current_version
  LEFT JOIN schedule_revisions rv ON rv.schedule_id = d.schedule_id AND rv.version = d.schedule_version`;

export function medicationRouter(pool) {
  const r = Router({ mergeParams: true });
  const P = '/profiles/:profileId';

  // ---------- Flow 02: lich thuoc
  r.get(
    `${P}/medication-schedules`,
    h(async (req, res) => {
      need(await getAccess(pool, req.account.id, req.params.profileId), 'schedule');
      const page = Math.max(1, Number.parseInt(req.query.page ?? '1', 10) || 1);
      const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit ?? '20', 10) || 20));
      const status = ['ACTIVE', 'STOPPED'].includes(req.query.status) ? req.query.status : null;
      const where = `s.profile_id = $1${status ? ' AND s.status = $2' : ''}`;
      const params = status ? [req.params.profileId, status] : [req.params.profileId];
      const total = (await pool.query(`SELECT count(*)::int AS n FROM medication_schedules s WHERE ${where}`, params)).rows[0].n;
      const rows = (await pool.query(`${SCHEDULE_SQL} WHERE ${where} ORDER BY s.created_at DESC, s.id LIMIT ${limit} OFFSET ${(page - 1) * limit}`, params)).rows;
      const pages = Math.ceil(total / limit);
      ok(res, { items: rows.map(scheduleDto), pagination: { page, limit, total_items: total, total_pages: pages, has_more: page < pages } }, 'SCHEDULES_FOUND');
    }),
  );

  r.get(
    `${P}/medication-schedules/:id`,
    h(async (req, res) => {
      need(await getAccess(pool, req.account.id, req.params.profileId), 'schedule');
      ok(res, scheduleDto(await loadSchedule(pool, req.params.profileId, req.params.id)), 'SCHEDULE_FOUND');
    }),
  );

  r.post(
    `${P}/medication-schedules`,
    h(async (req, res) =>
      runIdempotent(pool, req, res, { scope: 'MEDICATION_SCHEDULE', command: 'CREATE_SCHEDULE' }, async (c, { operationId }) => {
        const access = need(await getAccess(c, req.account.id, req.params.profileId), 'schedule', 'write');
        const b = isRecord(req.body) ? req.body : {};
        const name = str(b.medication_name);
        const f = {};
        if (!name || name.length > 255) f.medication_name = 'Ten thuoc can 1-255 ky tu.';
        if (b.instructions != null && typeof b.instructions !== 'string') f.instructions = 'Huong dan phai la chuoi.';
        if (!isValidTimezone(b.timezone)) f.timezone = 'Mui gio khong hop le.';
        let rec;
        try {
          rec = parseRecurrence(b.recurrence);
        } catch (e) {
          if (e.extra?.fields) Object.assign(f, e.extra.fields);
          else throw e;
        }
        if (Object.keys(f).length) throw invalid('Du lieu lich thuoc khong hop le.', f);
        const s = (await c.query('INSERT INTO medication_schedules (profile_id) VALUES ($1) RETURNING id', [access.profile.id])).rows[0];
        await c.query(
          `INSERT INTO schedule_revisions (schedule_id, version, effective_at, medication_name, instructions, recurrence_type, recurrence_rule, timezone, actor_account_id)
           VALUES ($1, 1, now(), $2, $3, $4, $5::jsonb, $6, $7)`,
          [s.id, name, b.instructions ?? '', rec.type, JSON.stringify(rec.rule), b.timezone, req.account.id],
        );
        const win = generationWindow(rec.rule, b.timezone);
        const count = await ensureOccurrences(c, access.profile.id, win.from, win.to, { scheduleId: s.id });
        const created = await loadSchedule(c, access.profile.id, s.id);
        return { status: 201, data: { ...writeSummary(operationId, created), occurrences_count: count }, message: 'SCHEDULE_CREATED' };
      }),
    ),
  );

  r.patch(
    `${P}/medication-schedules/:id`,
    h(async (req, res) =>
      runIdempotent(pool, req, res, { scope: 'MEDICATION_SCHEDULE', command: 'UPDATE_SCHEDULE' }, async (c, { operationId }) => {
        const access = need(await getAccess(c, req.account.id, req.params.profileId), 'schedule', 'write');
        const b = isRecord(req.body) ? req.body : {};
        const ev = expectedVersion(b);
        const cur = await loadSchedule(c, access.profile.id, req.params.id, { lock: true });
        if (cur.status === 'STOPPED') throw stateConflict('Lich thuoc da dung, khong chinh sua duoc.');
        if (cur.current_version !== ev) throw versionConflict();
        const f = {};
        const name = b.medication_name === undefined ? cur.medication_name : str(b.medication_name);
        if (!name || name.length > 255) f.medication_name = 'Ten thuoc can 1-255 ky tu.';
        if (b.instructions != null && typeof b.instructions !== 'string') f.instructions = 'Huong dan phai la chuoi.';
        const tz = b.timezone === undefined ? cur.timezone : b.timezone;
        if (!isValidTimezone(tz)) f.timezone = 'Mui gio khong hop le.';
        let type = cur.recurrence_type;
        let rule = cur.recurrence_rule;
        if (b.recurrence !== undefined) {
          try {
            ({ type, rule } = parseRecurrence(b.recurrence));
          } catch (e) {
            if (e.extra?.fields) Object.assign(f, e.extra.fields);
            else throw e;
          }
        }
        if (Object.keys(f).length) throw invalid('Du lieu lich thuoc khong hop le.', f);
        const version = cur.current_version + 1;
        await c.query(
          `INSERT INTO schedule_revisions (schedule_id, version, effective_at, medication_name, instructions, recurrence_type, recurrence_rule, timezone, actor_account_id)
           VALUES ($1, $2, now(), $3, $4, $5, $6::jsonb, $7, $8)`,
          [cur.id, version, name, b.instructions === undefined ? cur.instructions : b.instructions ?? '', type, JSON.stringify(rule), tz, req.account.id],
        );
        await c.query('UPDATE medication_schedules SET current_version = $2, updated_at = now() WHERE id = $1', [cur.id, version]);
        await dropFuturePending(c, cur.id);
        const win = generationWindow(rule, tz);
        await ensureOccurrences(c, access.profile.id, win.from, win.to, { scheduleId: cur.id });
        return { status: 200, data: writeSummary(operationId, await loadSchedule(c, access.profile.id, cur.id)), message: 'SCHEDULE_UPDATED' };
      }),
    ),
  );

  r.post(
    `${P}/medication-schedules/:id/stop`,
    h(async (req, res) =>
      runIdempotent(pool, req, res, { scope: 'MEDICATION_SCHEDULE', command: 'STOP_SCHEDULE' }, async (c, { operationId }) => {
        const access = need(await getAccess(c, req.account.id, req.params.profileId), 'schedule', 'write');
        const ev = expectedVersion(isRecord(req.body) ? req.body : {});
        const cur = await loadSchedule(c, access.profile.id, req.params.id, { lock: true });
        if (cur.status === 'STOPPED') throw stateConflict('Lich thuoc da dung.');
        if (cur.current_version !== ev) throw versionConflict();
        const version = cur.current_version + 1;
        await c.query(
          `INSERT INTO schedule_revisions (schedule_id, version, effective_at, medication_name, instructions, recurrence_type, recurrence_rule, timezone, actor_account_id)
           VALUES ($1, $2, now(), $3, $4, $5, $6::jsonb, $7, $8)`,
          [cur.id, version, cur.medication_name, cur.instructions, cur.recurrence_type, JSON.stringify(cur.recurrence_rule), cur.timezone, req.account.id],
        );
        await c.query(`UPDATE medication_schedules SET current_version = $2, status = 'STOPPED', updated_at = now() WHERE id = $1`, [cur.id, version]);
        await dropFuturePending(c, cur.id);
        return { status: 200, data: writeSummary(operationId, await loadSchedule(c, access.profile.id, cur.id)), message: 'SCHEDULE_STOPPED' };
      }),
    ),
  );

  // ---------- Hom nay
  r.get(
    `${P}/today`,
    h(async (req, res) => {
      const access = need(await getAccess(pool, req.account.id, req.params.profileId), 'medicine');
      const tz = access.profile.timezone;
      const date = req.query.date ?? localDate(nowMs(), tz);
      if (!isRealDate(date)) throw invalid('date phai la YYYY-MM-DD.', { date: 'Sai dinh dang.' });
      await pool.query('SELECT 1'); // giu ket noi on dinh truoc khi ghi
      await ensureOccurrences(pool, access.profile.id, date, date);
      const from = new Date(zonedToUtcMs(date, '00:00', tz)).toISOString();
      const to = new Date(zonedToUtcMs(addDays(date, 1), '00:00', tz)).toISOString();
      const rows = (await pool.query(`${OCC_SQL} WHERE d.profile_id = $1 AND d.scheduled_at >= $2 AND d.scheduled_at < $3 ORDER BY d.scheduled_at, d.id`, [access.profile.id, from, to])).rows;
      const hc = access.scopes.has('health') || access.owner ? (await pool.query('SELECT count(*)::int AS n FROM health_records WHERE profile_id = $1 AND measured_at >= $2 AND measured_at < $3', [access.profile.id, from, to])).rows[0].n : 0;
      const active = (await pool.query(`SELECT 1 FROM medication_schedules WHERE profile_id = $1 AND status = 'ACTIVE' LIMIT 1`, [access.profile.id])).rowCount > 0;
      ok(
        res,
        {
          profile_id: access.profile.id,
          date,
          timezone: tz,
          occurrences: rows.map((o) => ({ occurrence_id: o.id, schedule_id: o.schedule_id, medication_name: o.medication_name, instructions: o.instructions, scheduled_at: new Date(o.scheduled_at).toISOString(), report_status: reportStatus(o.status), version: o.version })),
          health_record_count: hc,
          reminders_enabled: active,
        },
        'TODAY_FOUND',
      );
    }),
  );

  // ---------- Flow 03: lan dung
  async function loadOccurrence(q, profileId, id, accessAccountId) {
    const o = (await q.query(`${OCC_SQL} WHERE d.id = $1 AND d.profile_id = $2`, [id, profileId])).rows[0];
    if (!o) throw notFound('Lan dung thuoc khong ton tai.');
    return o;
  }

  const occDto = (o, events, access) => ({
    occurrence_id: o.id,
    profile_id: o.profile_id,
    schedule_id: o.schedule_id,
    schedule_version: o.schedule_version,
    medication_name: o.medication_name,
    instructions: o.instructions,
    scheduled_at: new Date(o.scheduled_at).toISOString(),
    timezone: o.timezone,
    status: reportStatus(o.status),
    version: o.version,
    current_event: o.status === 'TAKEN' ? currentEvent(events) : null,
    events,
    allowed_actions: allowedActions(access, o.status),
  });

  r.get(
    `${P}/dose-occurrences/:id`,
    h(async (req, res) => {
      const access = need(await getAccess(pool, req.account.id, req.params.profileId), 'medicine');
      const o = await loadOccurrence(pool, access.profile.id, req.params.id);
      const ev = (await eventsFor(pool, [o.id])).get(o.id) ?? [];
      ok(res, occDto(o, ev, access), 'DOSE_FOUND');
    }),
  );

  r.post(
    `${P}/dose-occurrences/:id/events`,
    h(async (req, res) =>
      runIdempotent(pool, req, res, { scope: 'DOSE', command: 'DOSE_EVENT' }, async (c, { operationId }) => {
        const access = await getAccess(c, req.account.id, req.params.profileId);
        const b = isRecord(req.body) ? req.body : {};
        const type = b.type;
        if (!['CONFIRM_TAKEN', 'AMEND_TAKEN', 'RETRACT_CONFIRMATION'].includes(type)) throw invalid('type khong hop le.', { type: 'CONFIRM_TAKEN, AMEND_TAKEN hoac RETRACT_CONFIRMATION.' });
        need(access, 'medicine', 'write', ...(type === 'CONFIRM_TAKEN' ? [] : ['edit']));
        const ev = expectedVersion(b);
        const o = (await c.query(`SELECT * FROM dose_occurrences WHERE id = $1 AND profile_id = $2 FOR UPDATE`, [req.params.id, access.profile.id])).rows[0];
        if (!o) throw notFound('Lan dung thuoc khong ton tai.');
        if (o.version !== ev) throw versionConflict();
        const confirmed = o.status === 'TAKEN';
        if (type === 'CONFIRM_TAKEN' && confirmed) throw stateConflict('Lan dung nay da duoc ghi nhan.');
        if (type !== 'CONFIRM_TAKEN' && !confirmed) throw stateConflict('Lan dung nay chua duoc ghi nhan.');
        const f = {};
        let taken = null;
        if (type !== 'RETRACT_CONFIRMATION') {
          taken = typeof b.reported_taken_at === 'string' ? new Date(b.reported_taken_at) : null;
          if (!taken || Number.isNaN(taken.getTime())) f.reported_taken_at = 'reported_taken_at la thoi diem ISO hop le.';
          else if (taken.getTime() > nowMs() + 60000) f.reported_taken_at = 'Gio tu bao khong duoc o tuong lai.';
        } else if (b.reported_taken_at != null) f.reported_taken_at = 'Khong gui reported_taken_at khi bo xac nhan.';
        const reason = str(b.reason);
        if (type !== 'CONFIRM_TAKEN' && !reason) f.reason = 'Can nhap ly do.';
        if (reason.length > 500) f.reason = 'Ly do toi da 500 ky tu.';
        if (Object.keys(f).length) throw invalid('Du lieu ghi nhan khong hop le.', f);
        const version = o.version + 1;
        const status = type === 'RETRACT_CONFIRMATION' ? 'PENDING' : 'TAKEN';
        await c.query(
          `INSERT INTO dose_events (occurrence_id, profile_id, event_type, reported_taken_at, reason, occurrence_version, actor_account_id, operation_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [o.id, o.profile_id, type, taken ? taken.toISOString() : null, type === 'CONFIRM_TAKEN' ? null : reason, version, req.account.id, operationId],
        );
        await c.query('UPDATE dose_occurrences SET status = $2, version = $3 WHERE id = $1', [o.id, status, version]);
        return { status: 201, data: { operation_id: operationId, operation_status: 'SUCCEEDED', profile_id: o.profile_id, occurrence_id: o.id, version, status: reportStatus(status) }, message: 'DOSE_EVENT_RECORDED' };
      }),
    ),
  );

  r.get(
    `${P}/dose-history`,
    h(async (req, res) => {
      const access = need(await getAccess(pool, req.account.id, req.params.profileId), 'medicine');
      const tz = access.profile.timezone;
      const { from, to } = req.query;
      if (!isRealDate(from) || !isRealDate(to) || to < from) throw invalid('from, to phai la YYYY-MM-DD va to khong truoc from.');
      const lo = new Date(zonedToUtcMs(from, '00:00', tz)).toISOString();
      const hi = new Date(zonedToUtcMs(addDays(to, 1), '00:00', tz)).toISOString();
      const today = localDate(nowMs(), tz);
      const lt = new Date(zonedToUtcMs(today, '00:00', tz)).toISOString();
      const lt2 = new Date(zonedToUtcMs(addDays(today, 1), '00:00', tz)).toISOString();
      // Lich su = cac lan da co ghi nhan hoac su kien, cong voi cac lan cua hom nay.
      const rows = (
        await pool.query(
          `${OCC_SQL} WHERE d.profile_id = $1 AND d.scheduled_at >= $2 AND d.scheduled_at < $3
             AND (d.status <> 'PENDING' OR EXISTS (SELECT 1 FROM dose_events e WHERE e.occurrence_id = d.id) OR (d.scheduled_at >= $4 AND d.scheduled_at < $5))
           ORDER BY d.scheduled_at DESC, d.id`,
          [access.profile.id, lo, hi, lt, lt2],
        )
      ).rows;
      const evs = await eventsFor(pool, rows.map((o) => o.id));
      ok(
        res,
        { items: rows.map((o) => ({ occurrence_id: o.id, schedule_id: o.schedule_id, medication_name: o.medication_name, scheduled_at: new Date(o.scheduled_at).toISOString(), timezone: o.timezone, status: reportStatus(o.status), version: o.version, events: evs.get(o.id) ?? [] })), next_cursor: null },
        'DOSE_HISTORY_FOUND',
      );
    }),
  );

  return r;
}
