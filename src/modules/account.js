import { Router } from 'express';
import { isSimulationAllowed } from '../config.js';
import { withTx } from '../db.js';
import { ok } from '../http/envelope.js';
import { invalid, notFound } from '../http/errors.js';
import { h, requireAuth, runIdempotent } from '../http/middleware.js';
import { endCareForGrant } from '../lib/care.js';
import { isRecord, isUuid } from '../lib/validate.js';

// Flow 10 (xoa tai khoan) theo docs/account-api-assumptions.md. Xuat du lieu do app dung tren may, khong co API.
const STORES = ['profile', 'health', 'files'];
const dto = (r) => ({
  request_id: r.id,
  status: r.status,
  stores: { profile: r.profile_done, health: r.health_done, files: r.files_done },
  received_at: new Date(r.received_at).toISOString(),
  updated_at: new Date(r.updated_at).toISOString(),
});

/** Theo doi yeu cau xoa: KHONG can Bearer (ma yeu cau kho doan la kenh theo doi sau khi phien bi khoa). */
export function accountPublicRouter(pool) {
  const r = Router();
  r.get('/deletion-requests/:id', h(async (req, res) => {
    if (!isUuid(req.params.id)) throw notFound('Khong tim thay yeu cau xoa.');
    const out = await withTx(pool, async (c) => {
      const row = (await c.query('SELECT * FROM account_deletion_requests WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
      if (!row) throw notFound('Khong tim thay yeu cau xoa.');
      // Chua co bo phan rieng tu xu ly that: ngoai production, mo phong mot kho xong moi lan kiem tra (giong ban mock). Production: giu nguyen cho job that cap nhat.
      if (isSimulationAllowed() && row.status === 'PROCESSING') {
        const next = STORES.find((k) => !row[`${k}_done`]);
        if (next) {
          const done = STORES.every((k) => k === next || row[`${k}_done`]);
          await c.query(`UPDATE account_deletion_requests SET ${next}_done = TRUE, updated_at = now() ${done ? ", status = 'COMPLETE', completed_at = now()" : ''} WHERE id = $1`, [row.id]);
          return (await c.query('SELECT * FROM account_deletion_requests WHERE id = $1', [row.id])).rows[0];
        }
      }
      return row;
    });
    ok(res, dto(out), 'DELETION_STATUS_FOUND');
  }));
  return r;
}

export function accountRouter(pool) {
  const r = Router();
  r.post('/deletion-requests', h(async (req, res) =>
    runIdempotent(pool, req, res, { scope: 'ACCOUNT', command: 'REQUEST_DELETION' }, async (c) => {
      const b = isRecord(req.body) ? req.body : {};
      if (b.confirmation !== 'XOA') throw invalid('Sai chu xac nhan.', { confirmation: 'INVALID' });
      const me = req.account.id;
      const reqRow = (await c.query('INSERT INTO account_deletion_requests (account_id) VALUES ($1) RETURNING *', [me])).rows[0];
      // Khoa moi phien, thu hoi quyen chia se (hai chieu), ngung lich thuoc va ngung nhan thao tac moi (tai khoan 'deleted' khong dang nhap duoc).
      await c.query('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [me]);
      await c.query('UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [me]);
      const grants = (await c.query(`SELECT id, profile_id, grantor_account_id, grantee_account_id, scopes, version FROM access_grants WHERE status = 'ACTIVE' AND (grantor_account_id = $1 OR grantee_account_id = $1) FOR UPDATE`, [me])).rows;
      for (const g of grants) {
        const asOwner = g.grantor_account_id === me;
        await c.query(`UPDATE access_grants SET status = 'REVOKED', end_reason = $2, ended_at = now(), version = version + 1, updated_at = now() WHERE id = $1`, [g.id, asOwner ? 'OWNER_REVOKED' : 'GRANTEE_LEFT']);
        await c.query('INSERT INTO access_grant_revisions (grant_id, version, change_type, scopes, actor_account_id) VALUES ($1, $2, $3, $4, $5)', [g.id, g.version + 1, asOwner ? 'REVOKED' : 'LEFT', g.scopes, me]);
        if (!asOwner) await endCareForGrant(c, g.profile_id, me, 'Nguoi dung da xoa tai khoan');
      }
      await c.query(`UPDATE invitations SET status = 'CANCELLED', version = version + 1, updated_at = now() WHERE inviter_account_id = $1 AND status IN ('PENDING', 'ACCEPTED')`, [me]);
      await c.query(`UPDATE medication_schedules SET status = 'STOPPED', updated_at = now() WHERE status = 'ACTIVE' AND profile_id IN (SELECT id FROM profiles WHERE owner_account_id = $1)`, [me]);
      await c.query(`DELETE FROM dose_occurrences d WHERE d.status = 'PENDING' AND d.scheduled_at > now() AND d.profile_id IN (SELECT id FROM profiles WHERE owner_account_id = $1) AND NOT EXISTS (SELECT 1 FROM dose_events e WHERE e.occurrence_id = d.id)`, [me]);
      await c.query(`UPDATE users SET status = 'deleted', updated_at = now() WHERE id = $1`, [me]);
      return { status: 202, data: dto(reqRow), message: 'DELETION_REQUEST_ACCEPTED' };
    }),
  ));
  return r;
}
