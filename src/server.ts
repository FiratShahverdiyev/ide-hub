import express from 'express';
import { fileURLToPath } from 'node:url';
import cookieSession from 'cookie-session';
import { config } from './config.ts';
import { loadUser, mountAuthRoutes } from './auth.ts';
import { apiRouter } from './api.ts';
import { mcpRouter } from './mcp.ts';
import { setupRouter } from './setup.ts';
import { webRouter } from './web.ts';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // behind nginx / a load balancer that terminates TLS

app.get('/healthz', (_req, res) => res.json({ ok: true }));
// Browsers ask for /favicon.ico on their own; answer with the SVG icon.
app.get('/favicon.ico', (_req, res) => res.redirect(301, '/static/favicon.svg'));

// Token-authenticated endpoints for Claude Code: no cookies involved.
app.use(setupRouter); // before /api: the setup endpoints work without a token
app.use('/api', apiRouter);
app.use('/mcp', mcpRouter);

app.use('/static', express.static(fileURLToPath(new URL('../public', import.meta.url)), { maxAge: '1h', fallthrough: false }));
app.use(cookieSession({
  name: 'idehub',
  secret: config.sessionSecret,
  httpOnly: true,
  sameSite: 'lax',
  secure: config.baseUrl.startsWith('https://'),
  maxAge: 30 * 24 * 3600 * 1000,
}));
app.use(express.urlencoded({ extended: false, limit: '2mb' }));
// Cookie-authenticated, state-changing requests must come from this site (defence in depth over sameSite=lax,
// which does not stop requests from sibling *.naic.az sites).
app.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const site = req.get('sec-fetch-site');
  const origin = req.get('origin');
  const ok = site ? site === 'same-origin' || site === 'none' : !origin || origin === new URL(config.baseUrl).origin;
  if (!ok) return res.status(403).send('Cross-site request blocked.');
  next();
});
app.use((_req, res, next) => {
  res.set({
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' https://*.googleusercontent.com; style-src 'self'; script-src 'self' 'unsafe-inline'; form-action 'self' https://accounts.google.com",
  });
  next();
});
app.use(loadUser);

const authRoutes = express.Router();
mountAuthRoutes(authRoutes);
app.use(authRoutes);
app.use(webRouter);

app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(err);
  if (!res.headersSent) res.status(500).send('Server error.');
});

app.listen(config.port, () => {
  console.log(`ide.hub listening on :${config.port} (${config.baseUrl})`);
});
