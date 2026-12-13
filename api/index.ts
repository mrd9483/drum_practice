import { attachDatabasePool } from '@neon/functions';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { Pool } from 'pg';
import { parseHistory, UUID } from '../src/history';
import { parsePlan } from '../src/plans';

const databaseUrl = process.env.DATABASE_URL;
const authBaseUrl = process.env.NEON_AUTH_BASE_URL;
const jwksUrl = process.env.NEON_AUTH_JWKS_URL;
if (!databaseUrl || !authBaseUrl || !jwksUrl) {
  throw new Error('DATABASE_URL, NEON_AUTH_BASE_URL and NEON_AUTH_JWKS_URL are required');
}
const list = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
const allowedOrigins = list(process.env.ALLOWED_ORIGINS);
/** Neon Auth user ids allowed to use the API; anyone else who signs in with GitHub gets 403. */
const allowedUserIds = new Set(list(process.env.ALLOWED_USER_IDS));

const pool = new Pool({ connectionString: databaseUrl, max: 5 });
attachDatabasePool(pool);
const jwks = createRemoteJWKSet(new URL(jwksUrl));
const issuer = new URL(authBaseUrl).origin;

/** Largest accepted session or plan upload; a long session with per-hit data is far below this. */
const MAX_BODY_BYTES = 512 * 1024;
const app = new Hono<{ Variables: { userId: string } }>();

app.use(
  '*',
  cors({
    origin: (origin) => (allowedOrigins.includes(origin) ? origin : null),
    allowMethods: ['GET', 'PUT', 'DELETE'],
    allowHeaders: ['Authorization', 'Content-Type'],
    maxAge: 600,
  }),
);

// Every route needs a valid Neon Auth token from an allowed user; the user id comes only
// from the token's verified `sub`.
app.use('*', async (c, next) => {
  const header = c.req.header('authorization');
  if (!header?.toLowerCase().startsWith('bearer ')) return c.json({ error: 'Unauthorized' }, 401);
  try {
    const { payload } = await jwtVerify(header.slice(7), jwks, { issuer });
    if (!payload.sub) return c.json({ error: 'Unauthorized' }, 401);
    c.set('userId', payload.sub);
  } catch {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  if (!allowedUserIds.has(c.get('userId'))) return c.json({ error: 'Account not allowed' }, 403);
  await next();
});

app.get('/me', (c) => c.json({ userId: c.get('userId') }));

/** The caller's sessions, newest first, without per-hit data (fetch one session for that). */
app.get('/sessions', async (c) => {
  const { rows } = await pool.query<{ entry: object }>(
    `select entry - 'trace' as entry from sessions where user_id = $1 order by played_at desc`,
    [c.get('userId')],
  );
  return c.json(rows.map((r) => r.entry));
});

app.get('/sessions/:id', async (c) => {
  const id = c.req.param('id');
  if (!UUID.test(id)) return c.json({ error: 'Bad session id' }, 400);
  const { rows } = await pool.query<{ entry: object }>(
    'select entry from sessions where id = $1 and user_id = $2',
    [id, c.get('userId')],
  );
  return rows[0] ? c.json(rows[0].entry) : c.json({ error: 'Not found' }, 404);
});

/** Stores a session once; repeating the upload is a no-op, so the app can retry freely. */
app.put('/sessions/:id', async (c) => {
  const id = c.req.param('id');
  if (!UUID.test(id)) return c.json({ error: 'Bad session id' }, 400);
  if (Number(c.req.header('content-length') ?? 0) > MAX_BODY_BYTES) return c.json({ error: 'Too large' }, 413);
  const text = await c.req.text();
  if (text.length > MAX_BODY_BYTES) return c.json({ error: 'Too large' }, 413);
  const [entry] = parseHistory(`[${text}]`);
  if (!entry || entry.id !== id) return c.json({ error: 'Invalid session' }, 400);
  const userId = c.get('userId');
  const inserted = await pool.query(
    `insert into sessions (id, user_id, played_at, entry) values ($1, $2, $3, $4)
     on conflict (id) do nothing returning id`,
    [id, userId, entry.date, JSON.stringify(entry)],
  );
  if (inserted.rowCount) return c.json({ id }, 201);
  const existing = await pool.query('select 1 from sessions where id = $1 and user_id = $2', [id, userId]);
  return existing.rowCount ? c.json({ id }, 200) : c.json({ error: 'Conflict' }, 409);
});

app.delete('/sessions/:id', async (c) => {
  const id = c.req.param('id');
  if (!UUID.test(id)) return c.json({ error: 'Bad session id' }, 400);
  const result = await pool.query('delete from sessions where id = $1 and user_id = $2', [id, c.get('userId')]);
  return c.json({ deleted: result.rowCount ?? 0 });
});

app.delete('/sessions', async (c) => {
  const result = await pool.query('delete from sessions where user_id = $1', [c.get('userId')]);
  return c.json({ deleted: result.rowCount ?? 0 });
});

/** The caller's lesson plans. */
app.get('/plans', async (c) => {
  const { rows } = await pool.query<{ plan: object }>(
    'select plan from plans where user_id = $1 order by updated_at desc',
    [c.get('userId')],
  );
  return c.json(rows.map((r) => r.plan));
});

/**
 * Creates or replaces a plan. A copy older than the stored one is ignored (200), so a
 * device coming back online can't overwrite a newer edit; another user's id is a 409.
 */
app.put('/plans/:id', async (c) => {
  const id = c.req.param('id');
  if (!UUID.test(id)) return c.json({ error: 'Bad plan id' }, 400);
  if (Number(c.req.header('content-length') ?? 0) > MAX_BODY_BYTES) return c.json({ error: 'Too large' }, 413);
  const text = await c.req.text();
  if (text.length > MAX_BODY_BYTES) return c.json({ error: 'Too large' }, 413);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return c.json({ error: 'Invalid plan' }, 400);
  }
  const plan = parsePlan(data);
  if (!plan || plan.id !== id) return c.json({ error: 'Invalid plan' }, 400);
  const userId = c.get('userId');
  const saved = await pool.query(
    `insert into plans (id, user_id, updated_at, plan) values ($1, $2, $3, $4)
     on conflict (id) do update set updated_at = excluded.updated_at, plan = excluded.plan
     where plans.user_id = excluded.user_id and plans.updated_at <= excluded.updated_at
     returning id`,
    [id, userId, plan.updatedAt, JSON.stringify(plan)],
  );
  if (saved.rowCount) return c.json({ id }, 200);
  const existing = await pool.query('select 1 from plans where id = $1 and user_id = $2', [id, userId]);
  return existing.rowCount ? c.json({ id, stale: true }, 200) : c.json({ error: 'Conflict' }, 409);
});

app.delete('/plans/:id', async (c) => {
  const id = c.req.param('id');
  if (!UUID.test(id)) return c.json({ error: 'Bad plan id' }, 400);
  const result = await pool.query('delete from plans where id = $1 and user_id = $2', [id, c.get('userId')]);
  return c.json({ deleted: result.rowCount ?? 0 });
});

export default app;
