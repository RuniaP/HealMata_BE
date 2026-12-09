// Khi quyen chia se ket thuc (chu thu hoi hoac nguoi nhan roi): viec cua nguoi do chuyen NEEDS_REASSIGN, yeu cau ban giao lien quan bi huy.
export async function endCareForGrant(c, profileId, accountId, name) {
  const tasks = (
    await c.query(
      `SELECT id FROM care_tasks WHERE profile_id = $1 AND status IN ('ACCEPTED', 'PENDING_ACCEPT')
          AND (assignee_account_id = $2 OR invited_account_id = $2) FOR UPDATE`,
      [profileId, accountId],
    )
  ).rows;
  for (const t of tasks) {
    await c.query(`UPDATE care_tasks SET status = 'NEEDS_REASSIGN', assignee_account_id = NULL, invited_account_id = NULL, version = version + 1, updated_at = now() WHERE id = $1`, [t.id]);
    await c.query(`UPDATE care_task_handoffs SET status = 'CANCELLED', resolved_at = now() WHERE task_id = $1 AND status = 'PENDING'`, [t.id]);
    await c.query(`INSERT INTO care_task_events (task_id, event_type, note) VALUES ($1, 'NEEDS_REASSIGN', $2)`, [t.id, `Quyen cua ${name} da ket thuc; viec can phan cong lai.`]);
  }
  // Yeu cau ban giao ma nguoi nay la nguoi nhan cung bi huy.
  await c.query(
    `UPDATE care_task_handoffs h SET status = 'CANCELLED', resolved_at = now()
       FROM care_tasks t WHERE h.task_id = t.id AND t.profile_id = $1 AND h.recipient_account_id = $2 AND h.status = 'PENDING'`,
    [profileId, accountId],
  );
}
