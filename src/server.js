import { createApp } from './app.js';
import { config } from './config.js';
import { createPool } from './db.js';

if (config.nodeEnv === 'production' && config.jwtSecret.startsWith('dev-only')) {
  console.error('JWT_SECRET chua duoc dat. Tu choi chay o che do production.');
  process.exit(1);
}
const pool = createPool();
const app = createApp(pool);
const server = app.listen(config.port, () => console.log(`HealMata back-end dang chay tai http://localhost:${config.port}/api/v1 (${config.nodeEnv})`));

const stop = async () => {
  server.close();
  await pool.end();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
