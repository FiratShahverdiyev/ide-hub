// Automatic setup of a developer's computer, started by "Open in Claude" on ide.hub (see src/setup.sh).
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { Router, json } from 'express';
import { z } from 'zod';
import { config } from './config.ts';
import { hashToken, newToken } from './auth.ts';
import { SETUP_LABEL, attachSetupToken, claimSetupCode, createSetupCode, createToken, finishSetup, getUser } from './db.ts';

const codeHash = (c: string) => createHash('sha256').update(`setup:${c}`).digest('hex');

/** A one-time code for the setup command; only its hash is stored. */
export function newSetupCode(userId: number) {
  const code = randomBytes(24).toString('base64url');
  return { code, id: createSetupCode(userId, codeHash(code)) };
}

/** PLUGIN_MARKETPLACE as a Claude Code marketplace source: a GitHub repo, or any git URL. */
export function marketplaceSource() {
  const gh = config.pluginMarketplace.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/);
  return gh ? { source: 'github', repo: gh[1] } : { source: 'git', url: config.pluginMarketplace };
}

const script = readFileSync(new URL('./setup.sh', import.meta.url), 'utf8').replaceAll('__HUB__', config.baseUrl);

export const setupRouter = Router();

// The script itself holds nothing secret: anybody may read it before running it.
setupRouter.get('/setup.sh', (_req, res) => {
  res.type('text/plain; charset=utf-8').set('Cache-Control', 'no-store').send(script);
});

setupRouter.post('/api/setup/claim', json({ limit: '4kb' }), (req, res) => {
  const input = z.object({ code: z.string().min(20).max(100), host: z.string().max(100).optional() }).safeParse(req.body);
  const claim = input.success ? claimSetupCode(codeHash(input.data.code)) : undefined;
  if (!claim) return res.status(400).json({ error: 'This setup code is used or expired. Open the session again from ide.hub.' });
  const host = (input.data!.host ?? '').replace(/[^\w.-]/g, '').slice(0, 60) || 'naməlum';
  const t = newToken();
  const label = `${SETUP_LABEL} · ${host} · ${new Date().toISOString().slice(0, 10)}`;
  const tokenId = Number(createToken(claim.user_id, label, t.hash, t.prefix).lastInsertRowid);
  attachSetupToken(claim.id, tokenId);
  res.set('Cache-Control', 'no-store').json({
    token: t.token, url: config.baseUrl, email: getUser(claim.user_id)?.email ?? '',
    marketplace: marketplaceSource(), marketplaceName: 'naic', plugin: 'ide-hub',
  });
});

setupRouter.post('/api/setup/done', (req, res) => {
  const h = req.headers.authorization ?? '';
  const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  res.json({ ok: !!token && finishSetup(hashToken(token)) > 0 });
});
