// Gio theo mui gio (IANA) bang Intl; khong can thu vien ngoai.
const fmtCache = new Map();
function parts(utcMs, tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    fmtCache.set(tz, f);
  }
  return Object.fromEntries(f.formatToParts(new Date(utcMs)).map((p) => [p.type, p.value]));
}

export function isValidTimezone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return typeof tz === 'string' && tz.length > 0;
  } catch {
    return false;
  }
}

/** Chenh lech (ms) cua mui gio tai mot thoi diem UTC. */
export function tzOffsetMs(utcMs, tz) {
  const p = parts(utcMs, tz);
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(utcMs / 1000) * 1000;
}

/** Ngay gio dia phuong (YYYY-MM-DD, HH:mm) -> thoi diem UTC (ms). */
export function zonedToUtcMs(date, time, tz) {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let utc = guess - tzOffsetMs(guess, tz);
  const off2 = tzOffsetMs(utc, tz);
  utc = guess - off2;
  return utc;
}

/** Thoi diem UTC -> ngay dia phuong YYYY-MM-DD. */
export function localDate(utcMs, tz) {
  const p = parts(utcMs, tz);
  return `${p.year}-${p.month}-${p.day}`;
}

export function localTime(utcMs, tz) {
  const p = parts(utcMs, tz);
  return `${p.hour}:${p.minute}`;
}

export function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 1 = Thu 2 ... 7 = Chu nhat (theo hop dong backend). */
export function isoWeekday(date) {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

export const nowMs = () => Date.now();
