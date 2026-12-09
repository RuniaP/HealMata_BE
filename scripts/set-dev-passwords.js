// Dat mat khau DEV cho cac tai khoan seed (seed de password_hash = NULL nen chua dang nhap duoc).
// CHI dung tren database local. Mat khau mac dinh: CorrectPassword123!  (doi bang DEV_PASSWORD=...)
import bcrypt from 'bcryptjs';
import { config } from '../src/config.js';
import { createPool } from '../src/db.js';

if (config.nodeEnv === 'production') {
  console.error('Khong chay script nay o production.');
  process.exit(1);
}
const password = process.env.DEV_PASSWORD ?? 'CorrectPassword123!';
const pool = createPool();
const hash = await bcrypt.hash(password, 10);
const r = await pool.query(`UPDATE users SET password_hash = $1, updated_at = now() WHERE password_hash IS NULL AND email IS NOT NULL AND status <> 'deleted' RETURNING email, status`, [hash]);
console.log(`Da dat mat khau cho ${r.rowCount} tai khoan:`);
for (const u of r.rows) console.log(`  ${u.email}  (${u.status})`);
console.log(`Mat khau: ${password}`);
await pool.end();
