import { Router } from 'express';
import { ok } from '../http/envelope.js';
import { forbidden, invalid, notFound, stateConflict, versionConflict } from '../http/errors.js';
import { h, runIdempotent } from '../http/middleware.js';
import { getAccess, requireOwner } from '../lib/access.js';
import { expectedVersion, isRecord, isUuid, str } from '../lib/validate.js';

// Flow 11 theo docs/care-api-assumptions.md: viec cham soc, nhan/tu choi, hoan tat, ban giao, phan cong lai.
const personName = (u) => u.full_name || String(u.email ?? 'Nguoi dung').split('@')[0];
const person = (id, users) => (id ? { id, name: users.get(id) ?? 'Nguoi dung' } : null);

async function usersMap(q, ids) {
  const list = [...new Set(ids.filter(Boolean))];
  const m = new Map();
  if (!list.length) return m;
  for (const u of (await q.query('SELECT id, full_name, email FROM users WHERE id = ANY($1::uuid[])', [list])).rows) m.set(u.id, personName(u));
  return m;
}

async function hasActiveGrant(q, profileId, accountId) {
  return (await q.query(`SELECT 1 FROM access_grants WHERE profile_id = $1 AND grantee_account_id = $2 AND status = 'ACTIVE'`, [profileId, accountId])).rowCount > 0;
}

/** Dung CareTaskDto theo nguoi goi (my_role, allowed_actions tinh server). */
async function taskDtos(q, rows, me) {
  if (!rows.length) return [];
  const ids = rows.map((t) => t.id);
  const handoffs = (await q.query(`SELECT * FROM care_task_handoffs WHERE task_id = ANY($1::uuid[]) AND status = 'PENDING'`, [ids])).rows;
  const events = (await q.query('SELECT task_id, note, created_at FROM care_task_events WHERE task_id = ANY($1::uuid[]) ORDER BY created_at, id', [ids])).rows;
  const users = await usersMap(q, [...rows.flatMap((t) => [t.owner_account_id, t.assignee_account_id, t.invited_account_id]), ...handoffs.flatMap((x) => [x.sender_account_id, x.recipient_account_id])]);
  return rows.map((t) => {
    const ho = handoffs.find((x) => x.task_id === t.id) ?? null;
    const isOwner = t.owner_account_id === me;
    const isAssignee = t.assignee_account_id === me;
    const isInvitee = t.invited_account_id === me;
    const isRecipient = !!ho && ho.recipient_account_id === me;
    const actions = [];
    if (t.status === 'PENDING_ACCEPT' && isInvitee) actions.push('ACCEPT', 'DECLINE');
    if (t.status === 'ACCEPTED' && isAssignee) {
      actions.push('COMPLETE');
      if (!ho) actions.push('REQUEST_HANDOFF');
    }
    if (t.status === 'ACCEPTED' && isRecipient) actions.push('ACCEPT_HANDOFF', 'DECLINE_HANDOFF');
    if (t.status === 'NEEDS_REASSIGN' && isOwner) actions.push('REASSIGN');
    if (isOwner && !['COMPLETED', 'CANCELLED'].includes(t.status)) actions.push('CANCEL');
    return {
      task_id: t.id,
      profile_id: t.profile_id,
      profile_name: t.profile_name,
      title: t.title,
      note: t.note,
      due_at: t.due_at ? new Date(t.due_at).toISOString() : null,
      status: t.status,
      version: t.version,
      owner: person(t.owner_account_id, users),
      assignee: person(t.assignee_account_id, users),
      invited: person(t.invited_account_id, users),
      handoff: ho ? { sender: person(ho.sender_account_id, users), recipient: person(ho.recipient_account_id, users), note: ho.note, status: 'PENDING' } : null,
      history: events.filter((e) => e.task_id === t.id).map((e) => ({ at: new Date(e.created_at).toISOString(), text: e.note })),
      my_role: isOwner ? 'OWNER' : isAssignee ? 'ASSIGNEE' : isInvitee ? 'INVITEE' : isRecipient ? 'HANDOFF_RECIPIENT' : 'VIEWER',
      allowed_actions: actions,
      timezone: t.timezone,
    };
  });
}

const TASK_SQL = 'SELECT t.*, p.display_name AS profile_name FROM care_tasks t JOIN profiles p ON p.id = t.profile_id';

export function careRouter(pool) {
  const r = Router({ mergeParams: true });
  const P = '/profiles/:profileId';

  async function loadTask(q, profileId, id, { lock = false } = {}) {
    if (!isUuid(id)) throw notFound('Viec cham soc khong ton tai.');
    const t = (await q.query(`${TASK_SQL} WHERE t.id = $1 AND t.profile_id = $2 ${lock ? 'FOR UPDATE OF t' : ''}`, [id, profileId])).rows[0];
    if (!t) throw notFound('Viec cham soc khong ton tai.');
    return t;
  }
  const event = (c, taskId, type, actorId, text) => c.query('INSERT INTO care_task_events (task_id, event_type, actor_account_id, note) VALUES ($1, $2, $3, $4)', [taskId, type, actorId, text]);
  const bump = (c, id, set, params = []) => c.query(`UPDATE care_tasks SET ${set}, version = version + 1, updated_at = now() WHERE id = $1`, [id, ...params]);
  const reply = async (c, req, access, id, message, status = 200) => ({ status, data: (await taskDtos(c, [await loadTask(c, access.profile.id, id)], req.account.id))[0], message });

  r.get(`${P}/care-candidates`, h(async (req, res) => {
    const access = await getAccess(pool, req.account.id, req.params.profileId);
    requireOwner(access);
    const rows = (await pool.query(`SELECT u.id, u.full_name, u.email FROM access_grants g JOIN users u ON u.id = g.grantee_account_id WHERE g.profile_id = $1 AND g.status = 'ACTIVE' ORDER BY g.created_at`, [access.profile.id])).rows;
    ok(res, { items: rows.map((u) => ({ id: u.id, name: personName(u) })) }, 'CARE_CANDIDATES_FOUND');
  }));

  r.get(`${P}/care-tasks`, h(async (req, res) => {
    const access = await getAccess(pool, req.account.id, req.params.profileId);
    const rows = (await pool.query(`${TASK_SQL} WHERE t.profile_id = $1 ORDER BY t.created_at DESC, t.id`, [access.profile.id])).rows;
    ok(res, { items: await taskDtos(pool, rows, req.account.id) }, 'CARE_TASKS_FOUND');
  }));

  r.get(`${P}/care-tasks/:id`, h(async (req, res) => {
    const access = await getAccess(pool, req.account.id, req.params.profileId);
    ok(res, (await taskDtos(pool, [await loadTask(pool, access.profile.id, req.params.id)], req.account.id))[0], 'CARE_TASK_FOUND');
  }));

  r.post(`${P}/care-tasks`, h(async (req, res) =>
    runIdempotent(pool, req, res, { scope: 'CARE_TASK', command: 'CREATE_TASK' }, async (c) => {
      const access = requireOwner(await getAccess(c, req.account.id, req.params.profileId));
      const b = isRecord(req.body) ? req.body : {};
      const title = str(b.title);
      const f = {};
      if (!title || title.length > 255) f.title = 'Tieu de can 1-255 ky tu.';
      if (b.note != null && (typeof b.note !== 'string' || b.note.length > 2000)) f.note = 'Ghi chu toi da 2000 ky tu.';
      let due = null;
      if (b.due_at != null) {
        due = new Date(b.due_at);
        if (typeof b.due_at !== 'string' || Number.isNaN(due.getTime())) f.due_at = 'due_at la thoi diem ISO hoac null.';
      }
      if (!isUuid(b.invitee_id) || !(await hasActiveGrant(c, access.profile.id, b.invitee_id))) f.invitee_id = 'Nguoi duoc moi phai la nguoi dang duoc chia se ho so.';
      if (Object.keys(f).length) throw invalid('Du lieu viec cham soc khong hop le.', f);
      const t = (
        await c.query(
          `INSERT INTO care_tasks (profile_id, owner_account_id, title, note, due_at, timezone, invited_account_id) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [access.profile.id, req.account.id, title, b.note ?? '', due ? due.toISOString() : null, access.profile.timezone, b.invitee_id],
        )
      ).rows[0];
      const inv = (await usersMap(c, [b.invitee_id])).get(b.invitee_id);
      await event(c, t.id, 'CREATED', req.account.id, `Da tao viec va moi ${inv} nhan viec.`);
      return reply(c, req, access, t.id, 'CARE_TASK_CREATED', 201);
    }),
  ));

  /** Khung chung cho cac lenh: khoa viec, kiem tra version roi goi fn. */
  const command = (path, name, fn) =>
    r.post(`${P}/care-tasks/:id/${path}`, h(async (req, res) =>
      runIdempotent(pool, req, res, { scope: 'CARE_TASK', command: name }, async (c) => {
        const access = await getAccess(c, req.account.id, req.params.profileId); // het quyen -> 403
        const b = isRecord(req.body) ? req.body : {};
        const ev = expectedVersion(b);
        const t = await loadTask(c, access.profile.id, req.params.id, { lock: true });
        const me = req.account.id;
        const ctx = { c, req, access, t, b, me, event: (type, text) => event(c, t.id, type, me, text), bump: (set, params) => bump(c, t.id, set, params), names: (ids) => usersMap(c, ids) };
        await fn(ctx, ev);
        return reply(c, req, access, t.id, name);
      }),
    ));
  const gate = (t, ev) => {
    if (t.version !== ev) throw versionConflict();
  };

  command('accept', 'CARE_TASK_ACCEPTED', async ({ t, me, access, event: ev, bump: bp }, v) => {
    if (t.invited_account_id !== me) throw forbidden('Chi nguoi duoc moi moi nhan viec duoc.');
    if (!access.owner && !(await hasActiveGrant(pool, access.profile.id, me))) throw forbidden('Ban khong con quyen tren ho so nay.');
    gate(t, v);
    if (t.status !== 'PENDING_ACCEPT') throw stateConflict('Viec khong o trang thai cho nhan.');
    await bp('status = $2, assignee_account_id = $3, invited_account_id = NULL', ['ACCEPTED', me]);
    await ev('ACCEPTED', 'Da nhan viec.');
  });

  command('decline', 'CARE_TASK_DECLINED', async ({ t, me, event: ev, bump: bp }, v) => {
    if (t.invited_account_id !== me) throw forbidden('Chi nguoi duoc moi moi tu choi viec duoc.');
    gate(t, v);
    if (t.status !== 'PENDING_ACCEPT') throw stateConflict('Viec khong o trang thai cho nhan.');
    await bp('status = $2, invited_account_id = NULL', ['NEEDS_REASSIGN']);
    await ev('DECLINED', 'Da tu choi viec; chu ho so can phan cong lai.');
  });

  command('complete', 'CARE_TASK_COMPLETED', async ({ t, me, event: ev, bump: bp }, v) => {
    if (t.assignee_account_id !== me) throw forbidden('Chi nguoi dang phu trach moi hoan tat duoc.');
    gate(t, v);
    if (t.status !== 'ACCEPTED') throw stateConflict('Viec khong o trang thai dang thuc hien.');
    await bp('status = $2', ['COMPLETED']);
    await ev('COMPLETED', 'Da hoan tat viec.');
  });

  command('cancel', 'CARE_TASK_CANCELLED', async ({ c, t, access, event: ev, bump: bp }, v) => {
    requireOwner(access);
    gate(t, v);
    if (['COMPLETED', 'CANCELLED'].includes(t.status)) throw stateConflict('Viec da ket thuc.');
    await bp('status = $2', ['CANCELLED']);
    await c.query(`UPDATE care_task_handoffs SET status = 'CANCELLED', resolved_at = now() WHERE task_id = $1 AND status = 'PENDING'`, [t.id]);
    await ev('CANCELLED', 'Chu ho so da huy viec.');
  });

  command('handoff', 'CARE_HANDOFF_REQUESTED', async ({ c, t, b, me, access, names, event: ev, bump: bp }, v) => {
    if (t.assignee_account_id !== me) throw forbidden('Chi nguoi dang phu trach moi de nghi ban giao duoc.');
    if (!access.owner && !(await hasActiveGrant(c, access.profile.id, me))) throw forbidden('Ban khong con quyen tren ho so nay.');
    gate(t, v);
    if (t.status !== 'ACCEPTED') throw stateConflict('Viec khong o trang thai dang thuc hien.');
    if ((await c.query(`SELECT 1 FROM care_task_handoffs WHERE task_id = $1 AND status = 'PENDING'`, [t.id])).rowCount) throw stateConflict('Da co yeu cau ban giao dang cho.');
    const f = {};
    if (!isUuid(b.recipient_id) || b.recipient_id === me || !(await hasActiveGrant(c, access.profile.id, b.recipient_id))) f.recipient_id = 'Nguoi nhan phai khac ban va dang duoc chia se ho so.';
    if (b.note != null && (typeof b.note !== 'string' || b.note.length > 1000)) f.note = 'Ghi chu toi da 1000 ky tu.';
    if (Object.keys(f).length) throw invalid('Du lieu ban giao khong hop le.', f);
    await c.query('INSERT INTO care_task_handoffs (task_id, sender_account_id, recipient_account_id, note) VALUES ($1, $2, $3, $4)', [t.id, me, b.recipient_id, b.note ?? '']);
    await bp('status = status');
    const n = await names([me, b.recipient_id]);
    await ev('HANDOFF_REQUESTED', `${n.get(me)} de nghi ban giao cho ${n.get(b.recipient_id)}.`);
  });

  const handoffReply = (path, name, accept) =>
    command(`handoff/${path}`, name, async ({ c, t, me, access, names, event: ev, bump: bp }, v) => {
      const ho = (await c.query(`SELECT * FROM care_task_handoffs WHERE task_id = $1 AND status = 'PENDING'`, [t.id])).rows[0];
      if (!ho || ho.recipient_account_id !== me) throw forbidden('Chi nguoi nhan ban giao moi phan hoi duoc.');
      if (!access.owner && !(await hasActiveGrant(c, access.profile.id, me))) throw forbidden('Ban khong con quyen tren ho so nay.');
      gate(t, v);
      if (t.status !== 'ACCEPTED' || ho.sender_account_id !== t.assignee_account_id) throw stateConflict('Yeu cau ban giao khong con hieu luc.');
      const n = await names([me]);
      if (accept) {
        await bp('assignee_account_id = $2', [me]);
        await c.query(`UPDATE care_task_handoffs SET status = 'ACCEPTED', resolved_at = now() WHERE id = $1`, [ho.id]);
        await ev('HANDOFF_ACCEPTED', `${n.get(me)} da nhan ban giao.`);
      } else {
        await bp('status = status');
        await c.query(`UPDATE care_task_handoffs SET status = 'DECLINED', resolved_at = now() WHERE id = $1`, [ho.id]);
        await ev('HANDOFF_DECLINED', `${n.get(me)} da tu choi ban giao; nguoi phu trach hien tai giu nguyen.`);
      }
    });
  handoffReply('accept', 'CARE_HANDOFF_ACCEPTED', true);
  handoffReply('decline', 'CARE_HANDOFF_DECLINED', false);

  command('reassign', 'CARE_TASK_REASSIGNED', async ({ c, t, b, access, names, event: ev, bump: bp }, v) => {
    requireOwner(access);
    gate(t, v);
    if (t.status !== 'NEEDS_REASSIGN') throw stateConflict('Viec khong can phan cong lai.');
    if (!isUuid(b.invitee_id) || !(await hasActiveGrant(c, access.profile.id, b.invitee_id))) throw invalid('Du lieu phan cong khong hop le.', { invitee_id: 'Nguoi duoc moi phai la nguoi dang duoc chia se ho so.' });
    await bp('status = $2, invited_account_id = $3, assignee_account_id = NULL', ['PENDING_ACCEPT', b.invitee_id]);
    await ev('REASSIGNED', `Chu ho so moi ${(await names([b.invitee_id])).get(b.invitee_id)} nhan viec.`);
  });

  return r;
}
