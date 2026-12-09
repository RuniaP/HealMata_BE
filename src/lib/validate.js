import { invalid } from '../http/errors.js';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v);
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isRealDate(s) {
  if (!DATE_RE.test(s ?? '')) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const str = (v) => (typeof v === 'string' ? v.trim() : '');

/** Doc expected_version: so nguyen > 0, neu sai thi 422 VALIDATION_FAILED. */
export function expectedVersion(body) {
  const v = body?.expected_version;
  if (!Number.isInteger(v) || v <= 0) throw invalid('expected_version phai la so nguyen duong.');
  return v;
}

export const maskEmail = (e) => String(e).replace(/^(.)[^@]*(@.*)$/, '$1***$2');
export const normEmail = (e) => String(e ?? '').trim().toLowerCase();
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
