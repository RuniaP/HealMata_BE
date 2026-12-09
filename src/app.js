import cors from 'cors';
import express, { Router } from 'express';
import { config, isSimulationAllowed } from './config.js';
import { ok } from './http/envelope.js';
import { correlationId, errorHandler, notFoundHandler, requireAuth } from './http/middleware.js';
import { accountPublicRouter, accountRouter } from './modules/account.js';
import { authRouter } from './modules/auth.js';
import { bookingRouter } from './modules/booking.js';
import { careRouter } from './modules/care.js';
import { consultRouter } from './modules/consult.js';
import { devPublicRouter, devRouter } from './modules/dev.js';
import { familyRouter } from './modules/family.js';
import { healthRouter } from './modules/health.js';
import { medicationRouter } from './modules/medication.js';
import { plusRouter } from './modules/plus.js';
import { profilesRouter } from './modules/profiles.js';
import { supportRouter } from './modules/support.js';

/** Dung ung dung Express voi pool PostgreSQL da co (de test co the dung database rieng). */
export function createApp(pool) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use(cors());
  app.use(correlationId);
  app.use(express.json({ limit: '1mb' }));
  app.get('/health', (_req, res) => ok(res, { status: 'ok' }, 'HEALTH_OK'));

  const api = Router();
  api.use('/auth', authRouter(pool));
  api.use('/account', accountPublicRouter(pool)); // theo doi yeu cau xoa: khong can Bearer
  if (isSimulationAllowed()) api.use('/dev', devPublicRouter(pool)); // tao tai khoan thu (chi ngoai production)

  // Moi router duoi day yeu cau Bearer token (xac thuc mot lan cho ca nhom).
  const authed = Router();
  authed.use(requireAuth(pool));
  authed.use('/profiles', profilesRouter(pool));
  authed.use(medicationRouter(pool));
  authed.use(healthRouter(pool));
  authed.use(familyRouter(pool));
  authed.use(careRouter(pool));
  authed.use('/account', plusRouter(pool));
  authed.use('/account', accountRouter(pool));
  authed.use(bookingRouter(pool));
  authed.use(consultRouter(pool));
  authed.use(supportRouter(pool));
  if (isSimulationAllowed()) authed.use('/dev', devRouter(pool));
  api.use(authed);

  app.use('/api/v1', api);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
