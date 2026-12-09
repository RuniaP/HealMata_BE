import crypto from 'node:crypto';
import { Router } from 'express';
import { ok } from '../http/envelope.js';
import { HttpError, conflict, forbidden, invalid, notFound, stateConflict, versionConflict } from '../http/errors.js';
import { h, runIdempotent } from '../http/middleware.js';
import { getAccess, requireOwner } from '../lib/access.js';
import { endCareForGrant } from '../lib/care.js';
import { EMAIL_RE, expectedVersion, isRecord, isUuid, maskEmail, normEmail, str } from '../lib/validate.js';

// Flow 05-07 theo docs/family-api-assumptions.md: loi moi -> nguoi nhan chap nhan -> chu ho so xac nhan "dung nguoi" -> grant ACTIVE.
const SCOPE_KEYS = ['schedule', 'medicine', 'health', 'write', 'edit'];
const nameOf = (name, email) => name || String(email ?? 'Nguoi dung').split('@')[0];

const toArray = (obj) => SCOPE_KEYS.filter((k) => obj[k] === true);
const toObject = (arr) => Object.fromEntries(SCOPE_KEYS.map((k) => [k, arr.includes(k)]));

/** Doc doi tuong scopes tu request; phai co it nhat mot quyen xem (schedule, medicine hoac health). */
function parseScopes(v) {
  if (!isRecord(v) || SCOPE_KEYS.some((k) => v[k] !== undefined && typeof v[k] !== 'boolean')) throw invalid('scopes phai la doi tuong gom cac gia tri true/false.', { scopes: 'Sai dinh dang.' });
  const arr = toArray(v);
  if (!arr.some((k) => ['schedule', 'medicine', 'health'].includes(k))) throw invalid('Can chon it nhat mot quyen xem.', { scopes: 'Chon schedule, medicine hoac health.' });
  return arr;
}

const INV_SQL = `SELECT i.*, p.display_name AS profile_name, p.owner_account_id, iu.full_name AS inviter_name, iu.email AS inviter_email
  FROM invitations i JOIN profiles p ON p.id = i.profile_id JOIN users iu ON iu.id = i.inviter_account_id`;

function invitationDto(i, me) {
  const outgoing = i.inviter_account_id === me.id;
  return {
    invitation_id: i.id,
    profile_id: i.profile_id,
    profile_name: i.profile_name,
    direction: outgoing ? 'OUTGOING' : 'INCOMING',
    counterpart_name: outgoing ? i.recipient_name : nameOf(i.inviter_name, i.inviter_email),
    counterpart_email_masked: maskEmail(outgoing ? i.recipient_email : i.inviter_email),
    scopes: toObject(i.scopes),
    status: i.status,
    code: outgoing ? i.code : null,
    version: i.version,
    created_at: new Date(i.created_at).toISOString(),
  };
}

const GRANT_SQL = `SELECT g.*, p.display_name AS profile_name, ou.full_name AS owner_name, ou.email AS owner_email, gu.full_name AS grantee_name, gu.email AS grantee_email,
    (SELECT i.recipient_name FROM invitations i WHERE i.id = g.invitation_id) AS invited_name
  FROM access_grants g JOIN profiles p ON p.id = g.profile_id JOIN users ou ON ou.id = g.grantor_account_id JOIN users gu ON gu.id = g.grantee_account_id`;

function grantDto(g, me) {
  const outgoing = g.grantor_account_id === me.id;
  return {
    grant_id: g.id,
    profile_id: g.profile_id,
    profile_name: g.profile_name,
    direction: outgoing ? 'OUTGOING' : 'INCOMING',
    counterpart_name: outgoing ? nameOf(g.invited_name || g.grantee_name, g.grantee_email) : nameOf(g.owner_name, g.owner_email),
    relation: g.relation,
    scopes: toObject(g.scopes),
    status: g.status,
    version: g.version,
    activated_at: new Date(g.activated_at).toISOString(),
  };
}

// Ma loi moi: 8 ky tu de doc (bo ky tu de nham 0/O/1/I).
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from(crypto.randomBytes(8), (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');

async function audit(c, accountId, profileId, action, type, id, detail = {}) {
  await c.query('INSERT INTO audit_events (actor_account_id, profile_id, action, resource_type, resource_id, detail) VALUES ($1, $2, $3, $4, $5, $6::jsonb)', [accountId, profileId, action, type, id, JSON.stringify(detail)]);
}

export function familyRouter(pool) {
  const r = Router({ mergeParams: true });

  async function loadInvitation(q, id, me, { lock = false } = {}) {
    if (!isUuid(id)) throw notFound('Loi moi khong ton tai.');
    const i = (await q.query(`${INV_SQL} WHERE i.id = $1 ${lock ? 'FOR UPDATE OF i' : ''}`, [id])).rows[0];
    if (!i) throw notFound('Loi moi khong ton tai.');
    const isInviter = i.inviter_account_id === me.id;
    const isRecipient = normEmail(i.recipient_email) === normEmail(me.email);
    if (!isInviter && !isRecipient) throw forbidden('Loi moi nay thuoc tai khoan khac.');
    return { i, isInviter, isRecipient };
  }

  async function loadGrant(q, id, me, { lock = false } = {}) {
    if (!isUuid(id)) throw notFound('Quyen chia se khong ton tai.');
    const g = (await q.query(`${GRANT_SQL} WHERE g.id = $1 ${lock ? 'FOR UPDATE OF g' : ''}`, [id])).rows[0];
    if (!g) throw notFound('Quyen chia se khong ton tai.');
    if (g.grantor_account_id !== me.id && g.grantee_account_id !== me.id) throw forbidden('Quyen chia se nay thuoc tai khoan khac.');
    return g;
  }

  // ----- danh sach
  r.get('/profiles/:profileId/access-grants', h(async (req, res) => {
    requireOwner(await getAccess(pool, req.account.id, req.params.profileId));
    const rows = (await pool.query(`${GRANT_SQL} WHERE g.profile_id = $1 ORDER BY g.created_at DESC, g.id`, [req.params.profileId])).rows;
    ok(res, { items: rows.map((g) => grantDto(g, req.account)) }, 'GRANTS_FOUND');
  }));

  r.get('/access-grants/received', h(async (req, res) => {
    const rows = (await pool.query(`${GRANT_SQL} WHERE g.grantee_account_id = $1 ORDER BY g.created_at DESC, g.id`, [req.account.id])).rows;
    ok(res, { items: rows.map((g) => grantDto(g, req.account)) }, 'GRANTS_FOUND');
  }));

  r.get('/profiles/:profileId/invitations', h(async (req, res) => {
    requireOwner(await getAccess(pool, req.account.id, req.params.profileId));
    const rows = (await pool.query(`${INV_SQL} WHERE i.profile_id = $1 ORDER BY i.created_at DESC, i.id`, [req.params.profileId])).rows;
    ok(res, { items: rows.map((i) => invitationDto(i, req.account)) }, 'INVITATIONS_FOUND');
  }));

  r.get('/invitations/received', h(async (req, res) => {
    const rows = (await pool.query(`${INV_SQL} WHERE lower(i.recipient_email) = $1 ORDER BY i.created_at DESC, i.id`, [normEmail(req.account.email)])).rows;
    ok(res, { items: rows.map((i) => invitationDto(i, req.account)) }, 'INVITATIONS_FOUND');
  }));

  r.get('/invitations/:id', h(async (req, res) => {
    const { i } = await loadInvitation(pool, req.params.id, req.account);
    ok(res, invitationDto(i, req.account), 'INVITATION_FOUND');
  }));

  r.get('/access-grants/:id', h(async (req, res) => {
    ok(res, grantDto(await loadGrant(pool, req.params.id, req.account), req.account), 'GRANT_FOUND');
  }));

  // ----- tao, huy loi moi
  r.post('/profiles/:profileId/invitations', h(async (req, res) =>
    runIdempotent(pool, req, res, { scope: 'FAMILY_INVITATION', command: 'CREATE_INVITATION' }, async (c) => {
      const access = requireOwner(await getAccess(c, req.account.id, req.params.profileId));
      const b = isRecord(req.body) ? req.body : {};
      const name = str(b.recipient_name);
      const email = normEmail(b.recipient_email);
      const f = {};
      if (!name || name.length > 255) f.recipient_name = 'Ten nguoi nhan can 1-255 ky tu.';
      if (!EMAIL_RE.test(email) || email.length > 255) f.recipient_email = 'Email khong hop le.';
      if (Object.keys(f).length) throw invalid('Du lieu loi moi khong hop le.', f);
      const scopes = parseScopes(b.scopes);
      if (email === normEmail(req.account.email)) throw new HttpError(422, 'SELF_INVITATION', 'Khong the moi chinh tai khoan cua ban.');
      const open = await c.query(`SELECT 1 FROM invitations WHERE profile_id = $1 AND lower(recipient_email) = $2 AND status IN ('PENDING', 'ACCEPTED')`, [access.profile.id, email]);
      if (open.rowCount) throw conflict('INVITATION_ALREADY_EXISTS', 'Da co loi moi dang mo cho email nay tren ho so nay.');
      const ins = (
        await c.query(
          `INSERT INTO invitations (profile_id, inviter_account_id, recipient_name, recipient_email, scopes, code) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [access.profile.id, req.account.id, name, email, scopes, newCode()],
        )
      ).rows[0];
      await audit(c, req.account.id, access.profile.id, 'INVITATION_CREATED', 'invitation', ins.id, { scopes });
      const { i } = await loadInvitation(c, ins.id, req.account);
      return { status: 201, data: invitationDto(i, req.account), message: 'INVITATION_CREATED' };
    }),
  ));

  r.delete('/invitations/:id', h(async (req, res) =>
    runIdempotent(pool, req, res, { scope: 'FAMILY_INVITATION', command: 'CANCEL_INVITATION' }, async (c) => {
      const { i, isInviter } = await loadInvitation(c, req.params.id, req.account, { lock: true });
      if (!isInviter) throw forbidden('Chi nguoi gui moi huy duoc loi moi.');
      if (!['PENDING', 'ACCEPTED'].includes(i.status)) throw stateConflict('Loi moi nay khong con huy duoc.');
      await c.query(`UPDATE invitations SET status = 'CANCELLED', version = version + 1, updated_at = now() WHERE id = $1`, [i.id]);
      await audit(c, req.account.id, i.profile_id, 'INVITATION_CANCELLED', 'invitation', i.id);
      return { status: 200, data: invitationDto((await loadInvitation(c, i.id, req.account)).i, req.account), message: 'INVITATION_CANCELLED' };
    }),
  ));

  // ----- nguoi nhan phan hoi
  const respond = (path, from, to, command) =>
    r.post(`/invitations/:id/${path}`, h(async (req, res) =>
      runIdempotent(pool, req, res, { scope: 'FAMILY_INVITATION', command }, async (c) => {
        const { i, isRecipient } = await loadInvitation(c, req.params.id, req.account, { lock: true });
        if (!isRecipient) throw forbidden('Chi dung tai khoan nguoi nhan moi phan hoi duoc loi moi nay.');
        if (i.status !== from) throw stateConflict('Loi moi khong o trang thai cho phan hoi.');
        await c.query('UPDATE invitations SET status = $2, recipient_account_id = $3, version = version + 1, updated_at = now() WHERE id = $1', [i.id, to, req.account.id]);
        await audit(c, req.account.id, i.profile_id, command, 'invitation', i.id);
        return { status: 200, data: invitationDto((await loadInvitation(c, i.id, req.account)).i, req.account), message: command };
      }),
    ));
  respond('accept', 'PENDING', 'ACCEPTED', 'INVITATION_ACCEPTED');
  respond('decline', 'PENDING', 'DECLINED', 'INVITATION_DECLINED');

  // ----- chu ho so xac nhan dung nguoi (kich hoat grant) hoac tu choi
  r.post('/invitations/:id/confirm', h(async (req, res) =>
    runIdempotent(pool, req, res, { scope: 'ACCESS_GRANT', command: 'CONFIRM_INVITATION' }, async (c) => {
      const { i, isInviter } = await loadInvitation(c, req.params.id, req.account, { lock: true });
      if (!isInviter) throw forbidden('Chi chu ho so moi xac nhan duoc.');
      if (i.status !== 'ACCEPTED' || !i.recipient_account_id) throw stateConflict('Loi moi chua duoc nguoi nhan chap nhan.');
      const dup = await c.query(`SELECT 1 FROM access_grants WHERE profile_id = $1 AND grantee_account_id = $2 AND status = 'ACTIVE'`, [i.profile_id, i.recipient_account_id]);
      if (dup.rowCount) throw conflict('GRANT_ALREADY_EXISTS', 'Nguoi nay da co quyen tren ho so nay.');
      const g = (
        await c.query(
          `INSERT INTO access_grants (profile_id, grantor_account_id, grantee_account_id, invitation_id, scopes) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [i.profile_id, req.account.id, i.recipient_account_id, i.id, i.scopes],
        )
      ).rows[0];
      await c.query(`INSERT INTO access_grant_revisions (grant_id, version, change_type, scopes, actor_account_id) VALUES ($1, 1, 'GRANTED', $2, $3)`, [g.id, i.scopes, req.account.id]);
      await c.query(`UPDATE invitations SET status = 'COMPLETED', version = version + 1, updated_at = now() WHERE id = $1`, [i.id]);
      await audit(c, req.account.id, i.profile_id, 'ACCESS_GRANTED', 'access_grant', g.id, { scopes: i.scopes });
      // App mong nhan quyen chia se vua tao (AccessGrantDto), khong phai loi moi.
      return { status: 200, data: grantDto(await loadGrant(c, g.id, req.account), req.account), message: 'INVITATION_CONFIRMED' };
    }),
  ));

  r.post('/invitations/:id/reject', h(async (req, res) =>
    runIdempotent(pool, req, res, { scope: 'ACCESS_GRANT', command: 'REJECT_INVITATION' }, async (c) => {
      const { i, isInviter } = await loadInvitation(c, req.params.id, req.account, { lock: true });
      if (!isInviter) throw forbidden('Chi chu ho so moi tu choi duoc.');
      if (i.status !== 'ACCEPTED') throw stateConflict('Loi moi chua duoc nguoi nhan chap nhan.');
      await c.query(`UPDATE invitations SET status = 'REJECTED', version = version + 1, updated_at = now() WHERE id = $1`, [i.id]);
      await audit(c, req.account.id, i.profile_id, 'INVITATION_REJECTED', 'invitation', i.id);
      return { status: 200, data: invitationDto((await loadInvitation(c, i.id, req.account)).i, req.account), message: 'INVITATION_REJECTED' };
    }),
  ));

  // ----- giam quyen, ngung chia se, roi quyen
  r.patch('/access-grants/:id', h(async (req, res) =>
    runIdempotent(pool, req, res, { scope: 'ACCESS_GRANT', command: 'REDUCE_GRANT' }, async (c) => {
      const b = isRecord(req.body) ? req.body : {};
      const ev = expectedVersion(b);
      const g = await loadGrant(c, req.params.id, req.account, { lock: true });
      if (g.grantor_account_id !== req.account.id) throw forbidden('Chi chu ho so moi giam quyen duoc.');
      if (g.status !== 'ACTIVE') throw stateConflict('Quyen chia se da bi thu hoi.');
      if (g.version !== ev) throw versionConflict();
      let next = parseScopes(b.scopes);
      if (next.some((k) => !g.scopes.includes(k))) throw forbidden('Chi duoc bo bot quyen. Muon them quyen can moi moi moi.');
      if (!next.includes('medicine') && !next.includes('health')) next = next.filter((k) => k !== 'write' && k !== 'edit');
      const version = g.version + 1;
      await c.query('UPDATE access_grants SET scopes = $2, version = $3, updated_at = now() WHERE id = $1', [g.id, next, version]);
      await c.query(`INSERT INTO access_grant_revisions (grant_id, version, change_type, scopes, actor_account_id) VALUES ($1, $2, 'REDUCED', $3, $4)`, [g.id, version, next, req.account.id]);
      await audit(c, req.account.id, g.profile_id, 'ACCESS_REDUCED', 'access_grant', g.id, { scopes: next });
      return { status: 200, data: grantDto(await loadGrant(c, g.id, req.account), req.account), message: 'GRANT_REDUCED' };
    }),
  ));

  const endGrant = (path, role, reason, change, command) =>
    r.post(`/access-grants/:id/${path}`, h(async (req, res) =>
      runIdempotent(pool, req, res, { scope: 'ACCESS_GRANT', command }, async (c) => {
        const ev = expectedVersion(isRecord(req.body) ? req.body : {});
        const g = await loadGrant(c, req.params.id, req.account, { lock: true });
        const who = role === 'grantor' ? g.grantor_account_id : g.grantee_account_id;
        if (who !== req.account.id) throw forbidden(role === 'grantor' ? 'Chi chu ho so moi ngung chia se duoc.' : 'Chi nguoi nhan moi roi quyen duoc.');
        if (g.status !== 'ACTIVE') throw stateConflict('Quyen chia se da bi thu hoi.');
        if (g.version !== ev) throw versionConflict();
        const version = g.version + 1;
        await c.query(`UPDATE access_grants SET status = 'REVOKED', end_reason = $2, ended_at = now(), version = $3, updated_at = now() WHERE id = $1`, [g.id, reason, version]);
        await c.query('INSERT INTO access_grant_revisions (grant_id, version, change_type, scopes, actor_account_id) VALUES ($1, $2, $3, $4, $5)', [g.id, version, change, g.scopes, req.account.id]);
        await audit(c, req.account.id, g.profile_id, command, 'access_grant', g.id);
        await endCareForGrant(c, g.profile_id, g.grantee_account_id, nameOf(g.invited_name || g.grantee_name, g.grantee_email));
        return { status: 200, data: grantDto(await loadGrant(c, g.id, req.account), req.account), message: command };
      }),
    ));
  endGrant('revoke', 'grantor', 'OWNER_REVOKED', 'REVOKED', 'GRANT_REVOKED');
  endGrant('leave', 'grantee', 'GRANTEE_LEFT', 'LEFT', 'GRANT_LEFT');

  return r;
}
