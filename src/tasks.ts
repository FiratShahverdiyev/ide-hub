// Logic shared by the hook API and the MCP server: which team and Jira task a message belongs to,
// and what context Claude should be given.
import {
  addMessage, currentTaskSession, endTaskSessions, getTeam, getTeamBySlug, openTaskSession, sessionsForTask,
  sessionMessages, solutionsForTask, teamContexts, userTeams, type Team, type User,
} from './db.ts';


/** The team a user works in: the one named by IDE_HUB_TEAM on their machine, else their default team. */
export function pickTeam(user: User, teamSlug?: string | null): Team | undefined {
  const teams = userTeams(user.id);
  if (teamSlug) {
    const t = teams.find(t => t.slug === teamSlug);
    if (t) return t;
  }
  return teams.find(t => t.id === user.default_team_id) ?? teams[0];
}

const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,19}-\d{1,9}$/;

/**
 * Reads a Jira issue link (https://<site>/browse/NAIC-2241, or a board link with ?selectedIssue=…)
 * and returns its key and a clean link. Any Jira site and project is accepted: whether Claude can
 * open the issue is between the developer and Jira, not this platform.
 */
export function parseJiraLink(arg: string): { key: string; url: string } | null {
  let u: URL;
  try { u = new URL(arg.trim()); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const browse = u.pathname.match(/\/browse\/([^/]+)\/?$/)?.[1];
  const key = decodeURIComponent(browse ?? u.searchParams.get('selectedIssue') ?? '').toUpperCase();
  return ISSUE_KEY.test(key) ? { key, url: `${u.origin}/browse/${key}` } : null;
}

export const LINK_HELP = 'give the Jira task link, e.g. /connect https://az-naic.atlassian.net/browse/ECIS-2038';

export interface HookInput {
  session_id: string;
  cwd?: string | null;
  branch?: string | null;
  team?: string | null;
  client?: string;
}

/** /connect: from now on this Claude session is recorded under the given Jira task. */
export function connectTask(user: User, input: HookInput, arg: string):
  { ok: true; jira_key: string; note: string } | { ok: false; error: string } {
  const team = pickTeam(user, input.team);
  if (!team) return { ok: false, error: 'ide.hub: you are in no team yet. Join one on ide.hub first.' };
  // "/connect https://…/browse/NAIC-2241 Employees see only their own data": the link, then an optional title.
  const [linkArg = '', ...rest] = arg.trim().split(/\s+/);
  const title = rest.join(' ').slice(0, 200);
  const found = parseJiraLink(linkArg);
  if (!found) return { ok: false, error: `ide.hub: ${linkArg ? `"${linkArg}" is not a Jira task link; ` : ''}${LINK_HELP}` };
  const current = currentTaskSession(input.session_id, user.id);
  if (current?.jira_key === found.key) return { ok: true, jira_key: found.key, note: `[ide.hub] This session is already connected to ${found.key}.` };
  endTaskSessions(input.session_id, user.id);
  const ts = openTaskSession({
    jira_key: found.key, team_id: team.id, user_id: user.id, claude_session_id: input.session_id,
    client: input.client ?? 'claude-code', cwd: input.cwd ?? null, branch: input.branch ?? null, title, jira_url: found.url,
  });
  const note = `${taskHistoryNote(found.key, ts.id, userTeams(user.id).map(t => t.id))}\nJira issue: ${found.url}`;
  return { ok: true, jira_key: found.key, note };
}

/** /disconnect: stop recording this Claude session. */
export function disconnectTask(user: User, sessionId: string) {
  const current = currentTaskSession(sessionId, user.id);
  endTaskSessions(sessionId, user.id);
  return current?.jira_key ?? null;
}

/** Records a developer prompt, only when the session is connected to a task. */
export function recordPrompt(user: User, sessionId: string, prompt: string) {
  const ts = currentTaskSession(sessionId, user.id);
  if (!ts) return null;
  addMessage(ts.id, 'user', prompt);
  return ts.jira_key;
}

export function recordResponse(user: User, sessionId: string, text: string) {
  const ts = currentTaskSession(sessionId, user.id);
  if (!ts || !text.trim()) return false;
  addMessage(ts.id, 'assistant', text);
  return true;
}

/** A short note on what the team already did for this task, for Claude to read. */
function taskHistoryNote(key: string, excludeSessionId: number, teamIds: number[]): string {
  const sols = solutionsForTask(key, teamIds);
  const others = sessionsForTask(key, teamIds).filter(s => s.id !== excludeSessionId && s.message_count > 0);
  if (!sols.length && !others.length) {
    return `[ide.hub] This session is now connected to Jira task ${key} and recorded on the team platform. The task has no earlier history. When the work is done, the developer runs /task-done to save the problem and its solution.`;
  }
  const lines = [`[ide.hub] This session is now connected to Jira task ${key}. The task already has history on the team platform:`];
  for (const s of sols.slice(0, 3)) {
    lines.push(`- Solution by ${s.user_name} (${s.created_at}): problem: ${clip(s.problem, 300)} | solution: ${clip(s.solution, 500)}`);
  }
  if (others.length) {
    lines.push(`- ${others.length} earlier session(s) by ${[...new Set(others.map(o => o.user_name))].join(', ')}.`);
  }
  lines.push(`Call the ide-hub MCP tool get_task_history("${key}") for the full conversation before redoing work.`);
  return lines.join('\n');
}

/** The team's context documents, as one block of Markdown. */
export function teamContextMarkdown(team: Team, maxChars = 60_000): string {
  const docs = teamContexts(team.id);
  let out = `# Team context: ${team.name}\n`;
  if (team.description) out += `\n${team.description}\n`;
  for (const d of docs) {
    const block = `\n---\n## ${d.title}\n\n${d.content}\n`;
    if (out.length + block.length > maxChars) {
      out += `\n---\n(Further context documents were left out for length. Call get_team_context to read them.)\n`;
      break;
    }
    out += block;
  }
  return out;
}

export function sessionStartContext(user: User, input: HookInput): string | null {
  const team = pickTeam(user, input.team);
  if (!team) return null;
  return [
    teamContextMarkdown(team),
    '',
    '---',
    `[ide.hub] Team "${team.name}". Nothing of this session is recorded until the developer runs /connect <Jira task link> `
      + `(e.g. /connect https://az-naic.atlassian.net/browse/ECIS-2038); /disconnect stops recording, /task-done saves what the problem was and how it was solved. `
      + 'Before solving a problem, search_solutions on the ide-hub MCP server can show whether the team has solved something similar.',
  ].join('\n');
}

/** Full history of a task, as Markdown for Claude. */
export function taskHistoryMarkdown(key: string, teamIds: number[], maxChars = 80_000): string {
  const sols = solutionsForTask(key, teamIds);
  const sessions = sessionsForTask(key, teamIds);
  if (!sols.length && !sessions.length) return `No history for ${key} yet.`;
  let out = `# History of ${key}\n`;
  if (sols.length) {
    out += '\n## Saved solutions (newest first)\n';
    for (const s of sols) out += `\n### ${s.created_at} by ${s.user_name}\n${solutionMarkdown(s)}\n`;
  }
  for (const s of sessions) {
    out += `\n## Session ${s.id}: ${s.user_name}, ${s.started_at}${s.branch ? `, branch ${s.branch}` : ''}\n`;
    for (const m of sessionMessages(s.id)) {
      out += `\n**${m.role === 'user' ? s.user_name : 'Claude'}:** ${m.content}\n`;
      if (out.length > maxChars) return out + '\n\n(Cut for length.)';
    }
  }
  return out;
}

export function solutionMarkdown(s: { problem: string; root_cause: string; solution: string; files: string; commits: string }) {
  return [
    `**Problem:** ${s.problem}`,
    s.root_cause && `**Root cause:** ${s.root_cause}`,
    `**Solution:** ${s.solution}`,
    s.files && `**Files:** ${s.files}`,
    s.commits && `**Commits:** ${s.commits}`,
  ].filter(Boolean).join('\n');
}

export const teamById = (id: number | null) => (id ? getTeam(id) : undefined);
export const teamBySlugForUser = (user: User, slug: string) => {
  const t = getTeamBySlug(slug);
  return t && userTeams(user.id).some(x => x.id === t.id) ? t : undefined;
};

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
