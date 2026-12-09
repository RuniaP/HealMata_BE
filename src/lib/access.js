import { forbidden, notFound } from '../http/errors.js';
import { isUuid } from './validate.js';

export const ALL_SCOPES = ['schedule', 'medicine', 'health', 'write', 'edit'];

/**
 * Quyen cua mot tai khoan tren mot ho so: chu ho so (moi quyen) hoac nguoi duoc chia se con hieu luc (theo scopes cua quyen).
 * Ho so khong ton tai: 404. Co ho so nhung khong co quyen: 403 ACCESS_DENIED.
 */
export async function getAccess(q, accountId, profileId) {
  if (!isUuid(profileId)) throw notFound('Ho so khong ton tai.');
  const p = (await q.query('SELECT id, owner_account_id, display_name, timezone FROM profiles WHERE id = $1', [profileId])).rows[0];
  if (!p) throw notFound('Ho so khong ton tai.');
  if (p.owner_account_id === accountId) return { profile: p, owner: true, scopes: new Set(ALL_SCOPES), grantId: null };
  const g = (await q.query(`SELECT id, scopes FROM access_grants WHERE profile_id = $1 AND grantee_account_id = $2 AND status = 'ACTIVE'`, [profileId, accountId])).rows[0];
  if (!g) throw forbidden('Ban khong co quyen thao tac tren ho so nay.');
  return { profile: p, owner: false, scopes: new Set(g.scopes), grantId: g.id };
}

/** Chu ho so qua moi cua; nguoi khac phai co du TAT CA scope yeu cau. */
export function need(access, ...scopes) {
  if (access.owner) return access;
  for (const s of scopes) if (!access.scopes.has(s)) throw forbidden('Quyen truy cap khong du cho thao tac nay.');
  return access;
}

export const requireOwner = (access) => {
  if (!access.owner) throw forbidden('Chi chu ho so moi thao tac nay.');
  return access;
};

/** Ten hien thi cua mot tai khoan (nguoi ghi, doi tac). */
export const displayName = (u) => u?.full_name || (u?.email ? String(u.email).split('@')[0] : 'Nguoi dung');
