// Remote MCP server (Streamable HTTP, stateless). Claude Code connects with a personal API token.
import { Router, json, type Request, type Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { requireToken } from './auth.ts';
import { addSolution, latestSessionForTask, listTasks, searchSolutions, userTeams, type User } from './db.ts';
import { config } from './config.ts';
import {
  connectTask, parseJiraLink, LINK_HELP, pickTeam, recordPrompt, recordResponse, solutionMarkdown, taskHistoryMarkdown,
  teamBySlugForUser, teamContextMarkdown,
} from './tasks.ts';

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });
const fail = (t: string) => ({ content: [{ type: 'text' as const, text: t }], isError: true });
const KEY = z.string().regex(/^[A-Za-z][A-Za-z0-9]{1,9}-\d{1,7}$/, 'a Jira key such as NAIC-2241').transform(s => s.toUpperCase());

function buildServer(user: User) {
  const server = new McpServer({ name: 'ide-hub', version: '0.1.0' });

  server.registerTool('get_team_context', {
    title: 'Team context',
    description: 'Returns the project context documents (Markdown) of the developer\'s team, or of the named team.',
    inputSchema: { team: z.string().optional().describe('Team slug; omit for the developer\'s default team') },
    annotations: { readOnlyHint: true },
  }, async ({ team }) => {
    const t = team ? teamBySlugForUser(user, team) : pickTeam(user);
    if (!t) return fail(team ? `You are not a member of team "${team}".` : `You are in no team yet. Join one at ${config.baseUrl}/teams.`);
    return text(teamContextMarkdown(t, 200_000));
  });

  server.registerTool('get_task_history', {
    title: 'Task history',
    description: 'Returns everything the team recorded for a Jira task: saved problem/solution summaries and the full conversations of every developer who worked on it.',
    inputSchema: { jira_key: KEY },
    annotations: { readOnlyHint: true },
  }, async ({ jira_key }) => {
    return text(taskHistoryMarkdown(jira_key, userTeams(user.id).map(t => t.id)));
  });

  server.registerTool('search_solutions', {
    title: 'Search solved problems',
    description: 'Searches the problem/solution summaries of the developer\'s teams. Use it before solving a problem to see whether the team has solved something similar.',
    inputSchema: {
      query: z.string().min(2).describe('Words to look for, e.g. "employee own data filter"'),
      team: z.string().optional().describe('Limit to one team slug'),
    },
    annotations: { readOnlyHint: true },
  }, async ({ query, team }) => {
    const teams = team ? [teamBySlugForUser(user, team)].filter(Boolean) : userTeams(user.id);
    const hits = searchSolutions(teams.map(t => t!.id), query);
    if (!hits.length) return text(`No saved solutions match "${query}".`);
    return text(hits.map(h => `## ${h.jira_key} (${h.team_slug ?? '-'}, ${h.user_name}, ${h.created_at})\n${solutionMarkdown(h)}`).join('\n\n'));
  });

  server.registerTool('list_tasks', {
    title: 'Recent tasks',
    description: 'Lists the Jira tasks with recorded work in the developer\'s teams, newest first.',
    inputSchema: { team: z.string().optional(), search: z.string().optional() },
    annotations: { readOnlyHint: true },
  }, async ({ team, search }) => {
    const teams = team ? [teamBySlugForUser(user, team)].filter(Boolean) : userTeams(user.id);
    const rows = listTasks(teams.map(t => t!.id), search ?? '', 30);
    if (!rows.length) return text('No recorded tasks.');
    return text(rows.map(r => `- ${r.jira_key} [${r.team_slug}] ${r.has_solution ? 'solved' : 'open'} · ${r.developers ?? ''} · ${r.last_activity}${r.problem ? ` — ${r.problem}` : ''}`).join('\n'));
  });

  server.registerTool('save_solution', {
    title: 'Save problem and solution',
    description: 'Saves the summary of a finished Jira task to the team platform: what the problem was, its root cause, and how it was solved. Write it for a teammate who will meet the same problem later. Call it when the developer runs /task-done or says the task is finished.',
    inputSchema: {
      jira_key: KEY,
      problem: z.string().min(5).describe('What was wrong or what was asked, in 1-3 sentences'),
      root_cause: z.string().optional().describe('Why it happened (for bugs)'),
      solution: z.string().min(5).describe('What was changed and why, concrete enough to repeat'),
      files: z.string().optional().describe('Changed files, comma separated'),
      commits: z.string().optional().describe('Commit hashes or MR links, comma separated'),
    },
  }, async (a) => {
    const ts = latestSessionForTask(a.jira_key, user.id);
    const team = ts?.team_id ?? pickTeam(user)?.id ?? null;
    if (!team) return fail('You are in no team yet. Join one on ide.hub first.');
    const s = addSolution({
      jira_key: a.jira_key, team_id: team, user_id: user.id, task_session_id: ts?.id ?? null,
      problem: a.problem, root_cause: a.root_cause ?? '', solution: a.solution, files: a.files ?? '', commits: a.commits ?? '',
    });
    return text(`Saved. ${config.baseUrl}/tasks/${s.jira_key}`);
  });

  // For Claude clients without hooks (claude.ai, Desktop): Claude records each exchange itself.
  server.registerTool('record_exchange', {
    title: 'Record an exchange',
    description: 'Records one developer message and your answer under a Jira task on the team platform. Use only in clients without automatic recording (claude.ai, Claude Desktop), after each answer about a Jira task. Claude Code records by itself: do not call it there.',
    inputSchema: {
      jira_link: z.string().url().max(500).describe('Link of the Jira task, e.g. https://az-naic.atlassian.net/browse/ECIS-2038'),
      developer_message: z.string().min(1),
      your_answer: z.string().min(1),
      conversation_id: z.string().max(200).optional().describe('Any id that stays the same for this conversation'),
    },
  }, async (a) => {
    const task = parseJiraLink(a.jira_link);
    if (!task) return fail(LINK_HELP);
    const sessionId = `chat:${a.conversation_id ?? new Date().toISOString().slice(0, 10)}:${task.key}`;
    const c = connectTask(user, { session_id: sessionId, client: 'claude-chat' }, task.url);
    if (!c.ok) return fail(c.error);
    recordPrompt(user, sessionId, a.developer_message);
    recordResponse(user, sessionId, a.your_answer);
    return text('Recorded.');
  });

  return server;
}

export const mcpRouter = Router();
mcpRouter.use(json({ limit: '2mb' }), requireToken);

mcpRouter.post('/', async (req: Request, res: Response) => {
  const server = buildServer(req.user!);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { transport.close(); server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});

// Stateless server: no server-initiated streams or sessions.
const notAllowed = (_req: Request, res: Response) =>
  res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
mcpRouter.get('/', notAllowed);
mcpRouter.delete('/', notAllowed);
