// Dung cau truc database cho back-end dev: schema goc (8 migration cua Backend Team) + schema mo rong cho Flow 03-17.
//   npm run db:setup                 (ap dung schema goc + mo rong; chay lai an toan)
//   npm run db:setup -- --seed       (them du lieu mau; seed chi chay trong database ten healmata_local)
//   npm run db:setup -- --reset      (XOA SACH moi bang roi dung lai; chi cho database local/test)
// Can database RONG da tao truoc (UTF8), vi du: CREATE DATABASE healmata_local ENCODING 'UTF8';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../src/config.js';
import { createPool } from '../src/db.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db');
const args = new Set(process.argv.slice(2));
const pool = createPool();

try {
  const db = (await pool.query('SELECT current_database() AS name')).rows[0].name;
  console.log(`Database: ${db}`);
  if (config.nodeEnv === 'production') throw new Error('Khong chay script nay o production.');
  if (args.has('--reset')) {
    if (!/(_local|_test|_dev)$/.test(db)) throw new Error(`--reset chi cho database co ten ket thuc _local, _test hoac _dev (hien tai: ${db}).`);
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    console.log('Da xoa sach schema public.');
  }
  const files = ['001_HealMata_schema_8_migrations.sql', '002_HealMata_schema_extension_10_migrations.sql', ...(args.has('--seed') ? ['003_HealMata_demo_seed.sql'] : [])];
  for (const f of files) {
    await pool.query(fs.readFileSync(path.join(dir, f), 'utf8'));
    console.log(`  da chay ${f}`);
  }
  const n = (await pool.query(`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`)).rows[0].n;
  console.log(`Xong: ${n} bang (mong doi 40).`);
  if (!args.has('--seed')) console.log('Chua nap du lieu mau. Them --seed neu muon co tai khoan seed (mai@healmata.example.test, ...).');
} catch (e) {
  console.error('LOI:', e.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
