// Nap bac si mau va khung gio mac dinh (09:00, 14:30, 16:00, moi khung 30 phut, gio Viet Nam). Chay lai an toan.
import { createPool } from '../src/db.js';

export const DOCTORS = [
  { name: 'BS. Cindy Hoa', specialty: 'Noi tong quat', years: 15, rating: 4.9, price: 240000 },
  { name: 'BS. Laura Kim', specialty: 'Cham soc ban dau', years: 9, rating: 4.8, price: 240000 },
  { name: 'BS. Chris Tan', specialty: 'Y hoc gia dinh', years: 12, rating: 4.7, price: 240000 },
];
export const SLOT_TIMES = ['09:00', '14:30', '16:00'];

export async function seedDoctors(pool) {
  let added = 0;
  for (const d of DOCTORS) {
    let row = (await pool.query('SELECT id FROM doctors WHERE display_name = $1', [d.name])).rows[0];
    if (!row) {
      row = (await pool.query('INSERT INTO doctors (display_name, specialty, experience_years, rating, price_vnd) VALUES ($1, $2, $3, $4, $5) RETURNING id', [d.name, d.specialty, d.years, d.rating, d.price])).rows[0];
      added += 1;
    }
    for (const t of SLOT_TIMES) await pool.query('INSERT INTO doctor_slot_templates (doctor_id, local_time) VALUES ($1, $2) ON CONFLICT (doctor_id, local_time) DO NOTHING', [row.id, t]);
  }
  return added;
}

if (import.meta.url === `file://${process.argv[1].replaceAll('\\', '/')}` || process.argv[1]?.endsWith('seed-doctors.js')) {
  const pool = createPool();
  const n = await seedDoctors(pool);
  console.log(`Da nap ${n} bac si moi (tong ${DOCTORS.length}) cung khung gio mac dinh.`);
  await pool.end();
}
