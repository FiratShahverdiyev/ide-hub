import { createHash, randomBytes } from 'node:crypto';
import type { Request, Response, NextFunction, Router } from 'express';
import { config } from './config.ts';
import { getUser, upsertUser, userByTokenHash, type User } from './db.ts';
import { html, page } from './views.ts';

declare global {
  namespace Express {
    interface Request { user?: User }
  }
}

const domainOf = (email: string) => email.split('@')[1]?.toLowerCase() ?? '';
const allowed = (email: string) => config.allowedDomains.includes(domainOf(email));

// ---------- browser sessions (Google sign-in) ----------
export function loadUser(req: Request, _res: Response, next: NextFunction) {
  const id = req.session?.userId;
  if (typeof id === 'number') req.user = getUser(id);
  next();
}

export function requireLogin(req: Request, res: Response, next: NextFunction) {
  if (req.user) return next();
  // Remember only page visits, so sign-in returns to the page and not to some asset or form post.
  if (req.method === 'GET' && req.accepts('html')) req.session!.returnTo = req.originalUrl;
  res.redirect('/login');
}

export function mountAuthRoutes(r: Router) {
  r.get('/auth/google', (req, res) => {
    const state = randomBytes(16).toString('hex');
    req.session!.oauthState = state;
    const p = new URLSearchParams({
      client_id: config.google.clientId,
      redirect_uri: `${config.baseUrl}/auth/google/callback`,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      prompt: 'select_account',
    });
    // Hint Google to show only accounts of our domain (still checked below).
    if (config.allowedDomains.length === 1) p.set('hd', config.allowedDomains[0]);
    res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${p}`);
  });

  r.get('/auth/google/callback', async (req, res) => {
    const { code, state } = req.query as Record<string, string>;
    if (req.query.error) return res.redirect('/login'); // the person closed Google's window or said no
    if (!code || !state || state !== req.session!.oauthState) return loginError(res, 400, 'Giriş vaxtı bitib və ya pozulub. Yenidən cəhd edin.');
    req.session!.oauthState = undefined;

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: config.google.clientId,
        client_secret: config.google.clientSecret,
        redirect_uri: `${config.baseUrl}/auth/google/callback`,
        grant_type: 'authorization_code',
      }),
    });
    if (!tokenRes.ok) return loginError(res, 502, 'Google girişi alınmadı. Bir az sonra yenidən cəhd edin.');
    const { id_token } = await tokenRes.json() as { id_token?: string };
    if (typeof id_token !== 'string') return loginError(res, 502, 'Google girişi alınmadı. Bir az sonra yenidən cəhd edin.');

    // The ID token came straight from Google over TLS, so its signature need not be re-checked here;
    // its audience, issuer and domain still are.
    const claims = JSON.parse(Buffer.from(id_token.split('.')[1], 'base64url').toString()) as GoogleClaims;
    const reason = rejectReason(claims);
    if (reason) return loginError(res, 403, reason);
    signIn(req, res, claims.email!, claims.name ?? claims.email!, claims.picture ?? null);
  });

  r.post('/logout', (req, res) => { req.session = null; res.redirect('/login'); });
}

export type GoogleClaims = {
  iss?: string; aud?: string; email?: string; email_verified?: boolean;
  hd?: string; name?: string; picture?: string;
};

/** Why Google's answer may not sign anyone in, or null when it may. */
export function rejectReason(c: GoogleClaims): string | null {
  const issOk = c.iss === 'https://accounts.google.com' || c.iss === 'accounts.google.com';
  if (!issOk || c.aud !== config.google.clientId || typeof c.email !== 'string') return 'Google-un cavabı yoxlamadan keçmədi.';
  if (!c.email_verified) return 'Bu Google hesabının e-poçtu təsdiqlənməyib.';
  // `hd` is set by Google only for Workspace accounts of that domain; a personal Google account
  // registered with a company e-mail address has none and must not get in.
  if (!allowed(c.email) || !config.allowedDomains.includes(String(c.hd ?? '').toLowerCase())) {
    return `Yalnız şirkət hesabı ilə daxil olmaq olar (@${config.allowedDomains.join(', @')}).`;
  }
  return null;
}

function loginError(res: Response, status: number, message: string) {
  res.status(status).send(page('Giriş alınmadı', undefined, html`
    <section class="login">
      <h1>ide<span>.hub</span></h1>
      <p class="error">${message}</p>
      <a class="btn big" href="/auth/google">Başqa hesabla daxil ol</a>
    </section>`));
}

function signIn(req: Request, res: Response, email: string, name: string, picture: string | null) {
  const user = upsertUser(email.toLowerCase(), name, picture);
  const returnTo = req.session!.returnTo;
  req.session!.userId = user.id;
  req.session!.returnTo = undefined;
  // Same-site path only: "//host" and "/\\host" would send the user to another site.
  res.redirect(typeof returnTo === 'string' && /^\/(?![/\\])/.test(returnTo) ? returnTo : '/');
}

// ---------- personal API tokens (Claude Code hooks and MCP) ----------
export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');
export function newToken() {
  const token = `ideh_${randomBytes(24).toString('base64url')}`;
  return { token, hash: hashToken(token), prefix: token.slice(0, 10) };
}

export function requireToken(req: Request, res: Response, next: NextFunction) {
  const h = req.headers.authorization ?? '';
  const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  const user = token ? userByTokenHash(hashToken(token)) : undefined;
  if (!user) return res.status(401).json({ error: 'invalid or missing token' });
  req.user = user;
  next();
}
