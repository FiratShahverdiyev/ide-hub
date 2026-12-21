// Endpoints the Claude Code hooks call. Each needs a personal API token.
import { Router, json } from 'express';
import { z } from 'zod';
import { requireToken } from './auth.ts';
import { connectTask, disconnectTask, recordPrompt, recordResponse, sessionStartContext } from './tasks.ts';

const MAX = 200_000; // characters kept per message

const base = z.object({
  session_id: z.string().min(1).max(200),
  cwd: z.string().max(1000).nullish(),
  branch: z.string().max(300).nullish(),
  team: z.string().max(100).nullish(),
  client: z.string().max(50).optional(),
});

export const apiRouter = Router();
apiRouter.use(json({ limit: '2mb' }), requireToken);

apiRouter.get('/me', (req, res) => res.json({ email: req.user!.email, name: req.user!.name }));

apiRouter.post('/hooks/session-start', (req, res) => {
  const input = base.safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: input.error.issues });
  res.json({ additionalContext: sessionStartContext(req.user!, input.data) });
});

apiRouter.post('/hooks/prompt', (req, res) => {
  const input = base.extend({ prompt: z.string().min(1) }).safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: input.error.issues });
  res.json({ jira_key: recordPrompt(req.user!, input.data.session_id, input.data.prompt.slice(0, MAX)) });
});

apiRouter.post('/hooks/connect', (req, res) => {
  const input = base.extend({ task: z.string().max(300) }).safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: input.error.issues });
  const r = connectTask(req.user!, input.data, input.data.task);
  res.json(r.ok ? { ok: true, jira_key: r.jira_key, additionalContext: r.note } : { ok: false, error: r.error });
});

apiRouter.post('/hooks/disconnect', (req, res) => {
  const input = base.safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: input.error.issues });
  res.json({ jira_key: disconnectTask(req.user!, input.data.session_id) });
});

apiRouter.post('/hooks/response', (req, res) => {
  const input = base.extend({ text: z.string() }).safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: input.error.issues });
  res.json({ recorded: recordResponse(req.user!, input.data.session_id, input.data.text.slice(0, MAX)) });
});
