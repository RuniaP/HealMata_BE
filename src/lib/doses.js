import { addDays, isoWeekday, localDate, nowMs, zonedToUtcMs } from './time.js';

/** Lich (ban ghi revision hien hanh) co roi vao ngay `date` khong. */
export function coversDate(rec, type, date) {
  if (date < rec.start_date) return false;
  if (rec.end_date && date > rec.end_date) return false;
  if (type === 'ONE_TIME') return date === rec.start_date;
  if (type === 'WEEKDAYS') return (rec.days_of_week ?? []).includes(isoWeekday(date));
  return true;
}

export const occurrenceId = (scheduleId, date, time) => `${scheduleId}:${date.replaceAll('-', '')}${time.replace(':', '')}`;

/**
 * Sinh cac lan dung con thieu trong [from, to] (YYYY-MM-DD, theo mui gio cua lich) cho cac lich ACTIVE cua ho so.
 * Khong sinh lui ve truoc ngay tao lich (khong bia ra cac lan "chua ghi nhan" truoc khi lich ton tai). Tra ve so dong moi.
 */
export async function ensureOccurrences(c, profileId, from, to, { scheduleId } = {}) {
  const sched = (
    await c.query(
      `SELECT s.id, s.current_version, s.created_at, r.recurrence_type, r.recurrence_rule, r.timezone
         FROM medication_schedules s JOIN schedule_revisions r ON r.schedule_id = s.id AND r.version = s.current_version
        WHERE s.profile_id = $1 AND s.status = 'ACTIVE' ${scheduleId ? 'AND s.id = $2' : ''}`,
      scheduleId ? [profileId, scheduleId] : [profileId],
    )
  ).rows;
  const ids = [], vers = [], profs = [], whens = [], zones = [];
  for (const s of sched) {
    const rule = s.recurrence_rule;
    const created = localDate(new Date(s.created_at).getTime(), s.timezone);
    for (let d = from; d <= to; d = addDays(d, 1)) {
      if (d < created || !coversDate(rule, s.recurrence_type, d)) continue;
      for (const t of rule.local_times ?? []) {
        ids.push(occurrenceId(s.id, d, t));
        vers.push(s.current_version);
        profs.push(profileId);
        whens.push(new Date(zonedToUtcMs(d, t, s.timezone)).toISOString());
        zones.push(s.timezone);
      }
    }
  }
  if (!ids.length) return 0;
  const sid = [];
  for (const id of ids) sid.push(id.split(':')[0]);
  const r = await c.query(
    `INSERT INTO dose_occurrences (id, schedule_id, schedule_version, profile_id, scheduled_at, timezone)
     SELECT t.id, t.sid, t.ver, t.pid, t.at, t.tz
       FROM unnest($1::text[], $2::uuid[], $3::int[], $4::uuid[], $5::timestamptz[], $6::text[]) AS t(id, sid, ver, pid, at, tz)
      WHERE NOT EXISTS (SELECT 1 FROM dose_occurrences x WHERE x.schedule_id = t.sid AND x.scheduled_at = t.at)
     ON CONFLICT (id) DO NOTHING`,
    [ids, sid, vers, profs, whens, zones],
  );
  return r.rowCount;
}

/** Cua so sinh lan dung khi tao hoac sua lich: tu max(start_date, hom nay) trong 30 ngay (khong qua end_date). */
export function generationWindow(rule, tz) {
  const today = localDate(nowMs(), tz);
  const from = rule.start_date > today ? rule.start_date : today;
  let to = addDays(from, 30);
  if (rule.end_date && rule.end_date < to) to = rule.end_date;
  return { from, to };
}
