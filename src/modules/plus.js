import { Router } from 'express';
import { isSimulationAllowed } from '../config.js';
import { withTx } from '../db.js';
import { ok } from '../http/envelope.js';
import { HttpError, invalid, stateConflict } from '../http/errors.js';
import { h, runIdempotent, sha256 } from '../http/middleware.js';
import { addDays, localDate, nowMs } from '../lib/time.js';
import { isRecord, str } from '../lib/validate.js';

// Flow 13 theo docs/plus-api-assumptions.md. Quyen loi do SERVER quyet dinh. CHUA tich hop Apple/Google: ngoai production, bien nhan duoc
// xem la giao dich MO PHONG cua cua hang (provider SIMULATED); o production tu choi (501) cho den khi co xac minh that.
const PRICE_VND = 59000;
const TZ = 'Asia/Ho_Chi_Minh';
const today = () => localDate(nowMs(), TZ);

/** Cong mot thang theo lich, giu ngay cuoi thang neu thang sau ngan hon. */
export function addMonth(date) {
  const [y, m, d] = date.split('-').map(Number);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const t = new Date(Date.UTC(y, m, Math.min(d, last)));
  return t.toISOString().slice(0, 10);
}

const dto = (e, ref) => ({ status: e.status, transaction_ref: ref ?? null, verified: e.verified, renew: e.renew, expires_on: e.expires_on ? String(e.expires_on).slice(0, 10) : null, price_vnd: e.price_vnd, period: 'MONTHLY' });
const EMPTY = { status: 'INACTIVE', verified: false, renew: false, expires_on: null, price_vnd: PRICE_VND };

function requireSimulation() {
  if (!isSimulationAllowed()) throw new HttpError(501, 'STORE_VERIFICATION_NOT_CONFIGURED', 'Chua cau hinh xac minh bien nhan voi Apple/Google.');
}

async function load(c, accountId) {
  const row = (
    await c.query(
      `SELECT e.*, t.transaction_ref FROM plus_entitlements e LEFT JOIN plus_transactions t ON t.id = e.transaction_id WHERE e.account_id = $1 FOR UPDATE OF e`,
      [accountId],
    )
  ).rows[0];
  if (!row) return { ent: null, ref: null };
  // Qua han ma chua gia han thi ve INACTIVE.
  if (['ACTIVE', 'CANCELLED'].includes(row.status) && row.expires_on && String(row.expires_on).slice(0, 10) < today()) {
    await c.query(`UPDATE plus_entitlements SET status = 'INACTIVE', renew = FALSE, verified = FALSE, version = version + 1, updated_at = now() WHERE account_id = $1`, [accountId]);
    row.status = 'INACTIVE';
    row.renew = false;
    row.verified = false;
  }
  return { ent: row, ref: row.transaction_ref };
}

async function upsert(c, accountId, patch) {
  const e = { ...EMPTY, ...patch };
  await c.query(
    `INSERT INTO plus_entitlements (account_id, status, transaction_id, verified, renew, expires_on, price_vnd)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (account_id) DO UPDATE SET status = EXCLUDED.status, transaction_id = EXCLUDED.transaction_id, verified = EXCLUDED.verified, renew = EXCLUDED.renew,
       expires_on = EXCLUDED.expires_on, price_vnd = EXCLUDED.price_vnd, version = plus_entitlements.version + 1, updated_at = now()`,
    [accountId, e.status, e.transaction_id ?? null, e.verified, e.renew, e.expires_on, e.price_vnd],
  );
}

export function plusRouter(pool) {
  const r = Router();
  const read = async (c, id) => {
    const { ent, ref } = await load(c, id);
    return dto(ent ?? EMPTY, ref);
  };

  r.get('/family-plus', h(async (req, res) => ok(res, await withTx(pool, (c) => read(c, req.account.id)), 'FAMILY_PLUS_FOUND')));

  r.post('/family-plus/purchases', h(async (req, res) =>
    runIdempotent(pool, req, res, { scope: 'FAMILY_PLUS', command: 'PURCHASE' }, async (c) => {
      const receipt = str(isRecord(req.body) ? req.body.store_receipt : '');
      if (!receipt || receipt.length > 100) throw invalid('Bien nhan khong hop le.', { store_receipt: 'Bien nhan can 1-100 ky tu.' });
      requireSimulation();
      const { ent } = await load(c, req.account.id);
      if (ent && (ent.status === 'PENDING' || (ent.verified && ['ACTIVE', 'CANCELLED'].includes(ent.status)))) throw stateConflict('Da co goi Family Plus dang cho xac minh hoac con hieu luc.');
      const dup = (await c.query(`SELECT id FROM plus_transactions WHERE store_provider = 'SIMULATED' AND transaction_ref = $1`, [receipt])).rows[0];
      if (dup) throw stateConflict('Giao dich nay da duoc su dung.');
      const t = (await c.query(`INSERT INTO plus_transactions (account_id, store_provider, transaction_ref, receipt_hash, price_vnd, purchased_at) VALUES ($1, 'SIMULATED', $2, $3, $4, now()) RETURNING id`, [req.account.id, receipt, sha256(receipt), PRICE_VND])).rows[0];
      await upsert(c, req.account.id, { status: 'PENDING', transaction_id: t.id });
      return { status: 201, data: await read(c, req.account.id), message: 'PURCHASE_RECEIVED' };
    }),
  ));

  // Kiem tra xac minh: khong can Idempotency-Key (chi doc va dong bo trang thai).
  r.post('/family-plus/verify', h(async (req, res) => {
    const out = await withTx(pool, async (c) => {
      const { ent } = await load(c, req.account.id);
      if (ent?.status === 'PENDING' && ent.transaction_id) {
        requireSimulation();
        await c.query(`UPDATE plus_transactions SET status = 'VERIFIED', verified_at = now(), updated_at = now() WHERE id = $1`, [ent.transaction_id]);
        await upsert(c, req.account.id, { status: 'ACTIVE', transaction_id: ent.transaction_id, verified: true, renew: true, expires_on: addMonth(today()) });
      }
      return read(c, req.account.id);
    });
    ok(res, out, 'FAMILY_PLUS_CHECKED');
  }));

  r.post('/family-plus/cancel-renewal', h(async (req, res) =>
    runIdempotent(pool, req, res, { scope: 'FAMILY_PLUS', command: 'CANCEL_RENEWAL' }, async (c) => {
      const { ent } = await load(c, req.account.id);
      if (!ent?.verified) throw stateConflict('Chua co goi da xac minh de tat gia han.');
      await upsert(c, req.account.id, { status: 'CANCELLED', transaction_id: ent.transaction_id, verified: true, renew: false, expires_on: String(ent.expires_on).slice(0, 10) });
      return { status: 200, data: await read(c, req.account.id), message: 'RENEWAL_CANCELLED' };
    }),
  ));

  r.post('/family-plus/restore', h(async (req, res) =>
    runIdempotent(pool, req, res, { scope: 'FAMILY_PLUS', command: 'RESTORE' }, async (c) => {
      const b = isRecord(req.body) ? req.body : {};
      const receipt = str(b.store_receipt);
      if (!receipt || receipt.length > 100) throw invalid('Bien nhan khong hop le.', { store_receipt: 'Bien nhan can 1-100 ky tu.' });
      requireSimulation();
      const result = ['found', 'missing', 'revoked'].includes(b.simulated_store_result) ? b.simulated_store_result : 'found';
      const { ent } = await load(c, req.account.id);
      const tx = (await c.query(`SELECT id, account_id FROM plus_transactions WHERE store_provider = 'SIMULATED' AND transaction_ref = $1`, [receipt])).rows[0];
      // Chi khoi phuc giao dich gan voi dung tai khoan HealMata nay.
      const foreign = tx && tx.account_id !== req.account.id;
      if (result === 'missing' || foreign) {
        if (!ent?.verified) await upsert(c, req.account.id, {});
      } else if (result === 'revoked') {
        const id = tx?.id ?? (await c.query(`INSERT INTO plus_transactions (account_id, store_provider, transaction_ref, receipt_hash, status, price_vnd) VALUES ($1, 'SIMULATED', $2, $3, 'REFUNDED', $4) RETURNING id`, [req.account.id, receipt, sha256(receipt), PRICE_VND])).rows[0].id;
        await c.query(`UPDATE plus_transactions SET status = 'REFUNDED', refunded_at = now(), updated_at = now() WHERE id = $1`, [id]);
        await upsert(c, req.account.id, { status: 'REFUNDED', transaction_id: id });
      } else {
        const id = tx?.id ?? (await c.query(`INSERT INTO plus_transactions (account_id, store_provider, transaction_ref, receipt_hash, status, price_vnd, verified_at) VALUES ($1, 'SIMULATED', $2, $3, 'VERIFIED', $4, now()) RETURNING id`, [req.account.id, receipt, sha256(receipt), PRICE_VND])).rows[0].id;
        await c.query(`UPDATE plus_transactions SET status = 'VERIFIED', verified_at = COALESCE(verified_at, now()), updated_at = now() WHERE id = $1`, [id]);
        await upsert(c, req.account.id, { status: 'ACTIVE', transaction_id: id, verified: true, renew: true, expires_on: addMonth(today()) });
      }
      return { status: 200, data: await read(c, req.account.id), message: 'RESTORE_DONE' };
    }),
  ));

  return r;
}
