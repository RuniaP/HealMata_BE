// Cau hinh doc tu bien moi truong. Khong dat gia tri bi mat that trong ma nguon.
const num = (v, d) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);

export const config = {
  port: num(process.env.PORT, 3000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/healmata_local',
  jwtSecret: process.env.JWT_SECRET ?? 'dev-only-secret-change-me',
  accessTtlSeconds: num(process.env.ACCESS_TOKEN_TTL_SECONDS, 900),
  refreshTtlDays: num(process.env.REFRESH_TOKEN_TTL_DAYS, 30),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  signInRateLimit: num(process.env.SIGN_IN_RATE_LIMIT, 5),
  // So proxy tin cay dung truoc server (0 = khong tin X-Forwarded-For). Dat dung thi gioi han dang nhap theo IP that; dat sai thi client gia IP duoc.
  trustProxy: num(process.env.TRUST_PROXY, 0),
};
// Cac che do mo phong (dang nhap mang xa hoi, thanh toan, bien nhan cua hang) chi bat ngoai production.
export const isSimulationAllowed = () => config.nodeEnv !== 'production';
