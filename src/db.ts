import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from './config.ts';

mkdirSync(dirname(config.dbPath), { recursive: true });
export const db = new DatabaseSync(config.dbPath);

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY,
  email           TEXT NOT NULL UNIQUE,
  name            TEXT NOT NULL,
  picture         TEXT,
  default_team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS teams (
  id               INTEGER PRIMARY KEY,
  slug             TEXT NOT NULL UNIQUE,
  name             TEXT NOT NULL,
  jira_project_key TEXT NOT NULL,
  description      TEXT NOT NULL DEFAULT '',
  created_by       INTEGER REFERENCES users(id),
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS team_members (
  team_id   INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (team_id, user_id)
);

-- Pending requests to join a team; an admin approves (row moves to team_members) or rejects (row deleted).
CREATE TABLE IF NOT EXISTS join_requests (
  team_id    INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  note       TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (team_id, user_id)
);

CREATE TABLE IF NOT EXISTS team_contexts (
  id         INTEGER PRIMARY KEY,
  team_id    INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  content    TEXT NOT NULL,
  position   INTEGER NOT NULL DEFAULT 0,
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS api_tokens (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label        TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  prefix       TEXT NOT NULL,
  last_used_at TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row per (Claude session, Jira task). A Claude session that moves to another
-- task opens a new row; messages before any task key is seen sit in a row with
-- jira_key NULL until a key shows up.
CREATE TABLE IF NOT EXISTS task_sessions (
  id                INTEGER PRIMARY KEY,
  jira_key          TEXT,
  team_id           INTEGER REFERENCES teams(id) ON DELETE SET NULL,
  user_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  claude_session_id TEXT NOT NULL,
  client            TEXT NOT NULL DEFAULT 'claude-code',
  cwd               TEXT,
  branch            TEXT,
  started_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_task_sessions_key ON task_sessions(jira_key);
CREATE INDEX IF NOT EXISTS idx_task_sessions_claude ON task_sessions(claude_session_id, id);

CREATE TABLE IF NOT EXISTS messages (
  id              INTEGER PRIMARY KEY,
  task_session_id INTEGER NOT NULL REFERENCES task_sessions(id) ON DELETE CASCADE,
  role            TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content         TEXT NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(task_session_id, id);

CREATE TABLE IF NOT EXISTS solutions (
  id              INTEGER PRIMARY KEY,
  jira_key        TEXT NOT NULL,
  team_id         INTEGER REFERENCES teams(id) ON DELETE SET NULL,
  user_id         INTEGER NOT NULL REFERENCES users(id),
  task_session_id INTEGER REFERENCES task_sessions(id) ON DELETE SET NULL,
  problem         TEXT NOT NULL,
  root_cause      TEXT NOT NULL DEFAULT '',
  solution        TEXT NOT NULL,
  files           TEXT NOT NULL DEFAULT '',
  commits         TEXT NOT NULL DEFAULT '',
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_solutions_key ON solutions(jira_key);
`);

// One-time codes for the automatic setup that "Open in Claude" starts on a machine without ide.hub.
db.exec(`
CREATE TABLE IF NOT EXISTS setup_codes (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL UNIQUE,
  token_id   INTEGER REFERENCES api_tokens(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  claimed_at TEXT,
  done_at    TEXT
);`);

// Migration: sessions can be disconnected (/disconnect) without being deleted.
if (!(db.prepare('PRAGMA table_info(task_sessions)').all() as { name: string }[]).some(c => c.name === 'ended_at')) {
  db.exec('ALTER TABLE task_sessions ADD COLUMN ended_at TEXT');
}
if (!(db.prepare('PRAGMA table_info(task_sessions)').all() as { name: string }[]).some(c => c.name === 'title')) {
  db.exec("ALTER TABLE task_sessions ADD COLUMN title TEXT NOT NULL DEFAULT ''");
}
// Migration: the Jira link the developer connected with, so the task page can point to the right Jira.
if (!(db.prepare('PRAGMA table_info(task_sessions)').all() as { name: string }[]).some(c => c.name === 'jira_url')) {
  db.exec("ALTER TABLE task_sessions ADD COLUMN jira_url TEXT NOT NULL DEFAULT ''");
}

// ---------- row types ----------
export interface User { id: number; email: string; name: string; picture: string | null; default_team_id: number | null }
export interface Team { id: number; slug: string; name: string; jira_project_key: string; description: string }
export interface TeamContext { id: number; team_id: number; title: string; content: string; position: number; updated_at: string }
export interface TaskSession {
  id: number; jira_key: string | null; team_id: number | null; user_id: number; claude_session_id: string; jira_url?: string;
  client: string; cwd: string | null; branch: string | null; started_at: string; updated_at: string; title: string;
}
export interface Message { id: number; task_session_id: number; role: 'user' | 'assistant'; content: string; created_at: string }
export interface Solution {
  id: number; jira_key: string; team_id: number | null; user_id: number; task_session_id: number | null;
  problem: string; root_cause: string; solution: string; files: string; commits: string; created_at: string;
}

const one = <T>(sql: string, ...params: any[]) => db.prepare(sql).get(...params) as T | undefined;
const all = <T>(sql: string, ...params: any[]) => db.prepare(sql).all(...params) as T[];
const run = (sql: string, ...params: any[]) => db.prepare(sql).run(...params);

// ---------- users ----------
export function upsertUser(email: string, name: string, picture: string | null): User {
  run(
    `INSERT INTO users (email, name, picture) VALUES (?, ?, ?)
     ON CONFLICT(email) DO UPDATE SET name = excluded.name, picture = excluded.picture`,
    email, name, picture,
  );
  return one<User>('SELECT * FROM users WHERE email = ?', email)!;
}
export const getUser = (id: number) => one<User>('SELECT * FROM users WHERE id = ?', id);
export const setDefaultTeam = (userId: number, teamId: number | null) =>
  run('UPDATE users SET default_team_id = ? WHERE id = ?', teamId, userId);

// ---------- teams ----------
export const listTeams = () => all<Team & { member_count: number }>(
  `SELECT t.*, (SELECT COUNT(*) FROM team_members m WHERE m.team_id = t.id) AS member_count
   FROM teams t ORDER BY t.name`,
);
export const getTeamBySlug = (slug: string) => one<Team>('SELECT * FROM teams WHERE slug = ?', slug);
export const getTeam = (id: number) => one<Team>('SELECT * FROM teams WHERE id = ?', id);
export const userTeams = (userId: number) => all<Team>(
  `SELECT t.* FROM teams t JOIN team_members m ON m.team_id = t.id WHERE m.user_id = ? ORDER BY t.name`, userId,
);
export const isMember = (teamId: number, userId: number) =>
  !!one('SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ?', teamId, userId);
export const teamMembers = (teamId: number) => all<User & { joined_at: string }>(
  `SELECT u.*, m.joined_at FROM users u JOIN team_members m ON m.user_id = u.id WHERE m.team_id = ? ORDER BY u.name`, teamId,
);
export function createTeam(t: { slug: string; name: string; description: string }, by: number): Team {
  run(
    'INSERT INTO teams (slug, name, jira_project_key, description, created_by) VALUES (?, ?, ?, ?, ?)',
    t.slug, t.name, '', t.description, by, // jira_project_key: no longer used, any Jira task link is accepted
  );
  return getTeamBySlug(t.slug)!;
}
export const updateTeam = (id: number, t: { name: string; description: string }) =>
  run('UPDATE teams SET name = ?, description = ? WHERE id = ?', t.name, t.description, id);

export function joinTeam(teamId: number, user: User) {
  run('INSERT OR IGNORE INTO team_members (team_id, user_id) VALUES (?, ?)', teamId, user.id);
  if (!user.default_team_id) setDefaultTeam(user.id, teamId);
}
// ---------- join requests ----------
export const requestJoin = (teamId: number, userId: number, note: string) =>
  run('INSERT OR IGNORE INTO join_requests (team_id, user_id, note) VALUES (?, ?, ?)', teamId, userId, note);
export const deleteJoinRequest = (teamId: number, userId: number) =>
  run('DELETE FROM join_requests WHERE team_id = ? AND user_id = ?', teamId, userId);
export const pendingTeamIds = (userId: number) =>
  new Set(all<{ team_id: number }>('SELECT team_id FROM join_requests WHERE user_id = ?', userId).map(r => r.team_id));
export const joinRequests = (teamId: number) => all<User & { note: string; requested_at: string }>(
  `SELECT u.*, r.note, r.created_at AS requested_at FROM join_requests r JOIN users u ON u.id = r.user_id
   WHERE r.team_id = ? ORDER BY r.created_at`, teamId,
);
export const pendingCounts = () => new Map(
  all<{ team_id: number; n: number }>('SELECT team_id, COUNT(*) AS n FROM join_requests GROUP BY team_id').map(r => [r.team_id, r.n]),
);
export function approveJoin(teamId: number, userId: number): boolean {
  const user = getUser(userId);
  const pending = one('SELECT 1 FROM join_requests WHERE team_id = ? AND user_id = ?', teamId, userId);
  if (!user || !pending) return false;
  joinTeam(teamId, user);
  deleteJoinRequest(teamId, userId);
  return true;
}

export function leaveTeam(teamId: number, user: User) {
  run('DELETE FROM team_members WHERE team_id = ? AND user_id = ?', teamId, user.id);
  if (user.default_team_id === teamId) setDefaultTeam(user.id, userTeams(user.id)[0]?.id ?? null);
}

// ---------- contexts ----------
export const teamContexts = (teamId: number) =>
  all<TeamContext>('SELECT * FROM team_contexts WHERE team_id = ? ORDER BY position, id', teamId);
export const getContext = (id: number) => one<TeamContext>('SELECT * FROM team_contexts WHERE id = ?', id);
export const createContext = (teamId: number, title: string, content: string, position: number, by: number) =>
  run('INSERT INTO team_contexts (team_id, title, content, position, updated_by) VALUES (?, ?, ?, ?, ?)',
    teamId, title, content, position, by);
export const updateContext = (id: number, title: string, content: string, position: number, by: number) =>
  run(`UPDATE team_contexts SET title = ?, content = ?, position = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?`,
    title, content, position, by, id);
export const deleteContext = (id: number) => run('DELETE FROM team_contexts WHERE id = ?', id);

// ---------- API tokens ----------
export const createToken = (userId: number, label: string, hash: string, prefix: string) =>
  run('INSERT INTO api_tokens (user_id, label, token_hash, prefix) VALUES (?, ?, ?, ?)', userId, label, hash, prefix);
export const userTokens = (userId: number) => all<{ id: number; label: string; prefix: string; last_used_at: string | null; created_at: string }>(
  'SELECT id, label, prefix, last_used_at, created_at FROM api_tokens WHERE user_id = ? ORDER BY id DESC', userId,
);
export const revokeToken = (userId: number, id: number) => run('DELETE FROM api_tokens WHERE id = ? AND user_id = ?', id, userId);
export function userByTokenHash(hash: string): User | undefined {
  const row = one<{ id: number; user_id: number }>('SELECT id, user_id FROM api_tokens WHERE token_hash = ?', hash);
  if (!row) return undefined;
  run(`UPDATE api_tokens SET last_used_at = datetime('now') WHERE id = ?`, row.id);
  return getUser(row.user_id);
}

// ---------- task sessions & messages ----------
/** The task this Claude session is connected to now, if any. */
export const currentTaskSession = (claudeSessionId: string, userId: number) => one<TaskSession>(
  `SELECT * FROM task_sessions WHERE claude_session_id = ? AND user_id = ? AND ended_at IS NULL AND jira_key IS NOT NULL
   ORDER BY id DESC LIMIT 1`, claudeSessionId, userId,
);
export const endTaskSessions = (claudeSessionId: string, userId: number) =>
  run(`UPDATE task_sessions SET ended_at = datetime('now') WHERE claude_session_id = ? AND user_id = ? AND ended_at IS NULL`,
    claudeSessionId, userId).changes;
export function openTaskSession(s: {
  jira_key: string | null; team_id: number | null; user_id: number; claude_session_id: string;
  client: string; cwd: string | null; branch: string | null; title?: string; jira_url?: string;
}): TaskSession {
  const r = run(
    `INSERT INTO task_sessions (jira_key, team_id, user_id, claude_session_id, client, cwd, branch, title, jira_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    s.jira_key, s.team_id, s.user_id, s.claude_session_id, s.client, s.cwd, s.branch, s.title ?? '', s.jira_url ?? '',
  );
  return one<TaskSession>('SELECT * FROM task_sessions WHERE id = ?', r.lastInsertRowid)!;
}
export const assignTaskKey = (id: number, key: string, teamId: number | null) =>
  run(`UPDATE task_sessions SET jira_key = ?, team_id = COALESCE(?, team_id), updated_at = datetime('now') WHERE id = ?`, key, teamId, id);

export function addMessage(taskSessionId: number, role: 'user' | 'assistant', content: string) {
  run('INSERT INTO messages (task_session_id, role, content) VALUES (?, ?, ?)', taskSessionId, role, content);
  run(`UPDATE task_sessions SET updated_at = datetime('now') WHERE id = ?`, taskSessionId);
}
export const sessionMessages = (taskSessionId: number) =>
  all<Message>('SELECT * FROM messages WHERE task_session_id = ? ORDER BY id', taskSessionId);

const marksOf = (ids: number[]) => ids.map(() => '?').join(',');
/** Sessions of a task, only those filed under one of the given teams (the reader's own teams). */
export const sessionsForTask = (key: string, teamIds: number[]) => !teamIds.length ? [] : all<TaskSession & { user_name: string; message_count: number }>(
  `SELECT s.*, u.name AS user_name, (SELECT COUNT(*) FROM messages m WHERE m.task_session_id = s.id) AS message_count
   FROM task_sessions s JOIN users u ON u.id = s.user_id WHERE s.jira_key = ? AND s.team_id IN (${marksOf(teamIds)}) ORDER BY s.id`, key, ...teamIds,
);
export const latestSessionForTask = (key: string, userId: number) => one<TaskSession>(
  'SELECT * FROM task_sessions WHERE jira_key = ? AND user_id = ? ORDER BY updated_at DESC, id DESC LIMIT 1', key, userId,
);

/** Teams a task belongs to: from its sessions and solutions. */
export const taskTeamIds = (key: string) => all<{ team_id: number }>(
  `SELECT team_id FROM task_sessions WHERE jira_key = ? AND team_id IS NOT NULL
   UNION SELECT team_id FROM solutions WHERE jira_key = ? AND team_id IS NOT NULL`, key, key,
).map(r => r.team_id);

export interface TaskRow {
  jira_key: string; team_id: number; team_slug: string; team_name: string; developers: string;
  session_count: number; message_count: number; last_activity: string; has_solution: number; problem: string | null;
  title: string | null; first_message: string | null; live: number;
}
/** A session is live while it is connected, was used in the last hour and has no summary written since it began. */
const LIVE_SESSION = (key: string, team: string) => `EXISTS (
  SELECT 1 FROM task_sessions l WHERE l.jira_key = ${key} AND l.team_id = ${team} AND l.ended_at IS NULL AND l.updated_at > datetime('now', '-1 hour')
    AND NOT EXISTS (SELECT 1 FROM solutions y WHERE y.jira_key = l.jira_key AND y.team_id = l.team_id AND y.created_at >= l.started_at))`;
/** One row per Jira key in the given teams, newest activity first. */
export function listTasks(teamIds: number[], search = '', limit = 100): TaskRow[] {
  if (!teamIds.length) return [];
  const marks = teamIds.map(() => '?').join(',');
  const like = `%${search}%`;
  return all<TaskRow>(
    `WITH keys AS (
       SELECT jira_key, team_id FROM task_sessions WHERE jira_key IS NOT NULL AND team_id IN (${marks})
       UNION SELECT jira_key, team_id FROM solutions WHERE team_id IN (${marks})
     )
     SELECT k.jira_key, k.team_id, t.slug AS team_slug, t.name AS team_name,
       (SELECT title FROM task_sessions s WHERE s.jira_key = k.jira_key AND s.team_id = k.team_id AND s.title <> '' ORDER BY s.id DESC LIMIT 1) AS title,
       (SELECT substr(m.content, 1, 200) FROM messages m JOIN task_sessions s ON s.id = m.task_session_id
         WHERE s.jira_key = k.jira_key AND s.team_id = k.team_id AND m.role = 'user' ORDER BY m.id LIMIT 1) AS first_message,
       ${LIVE_SESSION('k.jira_key', 'k.team_id')} AS live,
       (SELECT GROUP_CONCAT(DISTINCT u.name) FROM task_sessions s JOIN users u ON u.id = s.user_id WHERE s.jira_key = k.jira_key AND s.team_id = k.team_id) AS developers,
       (SELECT COUNT(*) FROM task_sessions s WHERE s.jira_key = k.jira_key AND s.team_id = k.team_id) AS session_count,
       (SELECT COUNT(*) FROM messages m JOIN task_sessions s ON s.id = m.task_session_id WHERE s.jira_key = k.jira_key AND s.team_id = k.team_id) AS message_count,
       MAX(COALESCE((SELECT MAX(updated_at) FROM task_sessions s WHERE s.jira_key = k.jira_key AND s.team_id = k.team_id), ''),
           COALESCE((SELECT MAX(created_at) FROM solutions x WHERE x.jira_key = k.jira_key AND x.team_id = k.team_id), '')) AS last_activity,
       EXISTS (SELECT 1 FROM solutions x WHERE x.jira_key = k.jira_key AND x.team_id = k.team_id) AS has_solution,
       (SELECT problem FROM solutions x WHERE x.jira_key = k.jira_key AND x.team_id = k.team_id ORDER BY id DESC LIMIT 1) AS problem
     FROM keys k JOIN teams t ON t.id = k.team_id
     WHERE ? = '' OR k.jira_key LIKE ? OR EXISTS (
       SELECT 1 FROM solutions x WHERE x.jira_key = k.jira_key AND x.team_id = k.team_id AND (x.problem LIKE ? OR x.solution LIKE ? OR x.root_cause LIKE ?)
     ) OR EXISTS (
       SELECT 1 FROM task_sessions s WHERE s.jira_key = k.jira_key AND s.team_id = k.team_id AND s.title LIKE ?
     ) OR EXISTS (
       SELECT 1 FROM messages m JOIN task_sessions s ON s.id = m.task_session_id WHERE s.jira_key = k.jira_key AND s.team_id = k.team_id AND m.content LIKE ?
     )
     GROUP BY k.jira_key, k.team_id
     ORDER BY last_activity DESC
     LIMIT ?`,
    ...teamIds, ...teamIds, search, like, like, like, like, like, like, limit,
  );
}

/** Status of one task for a reader who is in the given teams. */
export const taskStatus = (key: string, teamIds: number[]) => {
  const rows = teamIds.length ? all<{ has_solution: number; live: number }>(
    `SELECT EXISTS (SELECT 1 FROM solutions x WHERE x.jira_key = ? AND x.team_id = t.id) AS has_solution, ${LIVE_SESSION('?', 't.id')} AS live
     FROM teams t WHERE t.id IN (${marksOf(teamIds)})`, key, key, ...teamIds,
  ) : [];
  return { has_solution: Number(rows.some(r => r.has_solution)), live: Number(rows.some(r => r.live)) };
};

// ---------- solutions ----------
export function addSolution(s: Omit<Solution, 'id' | 'created_at'>): Solution {
  const r = run(
    `INSERT INTO solutions (jira_key, team_id, user_id, task_session_id, problem, root_cause, solution, files, commits)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    s.jira_key, s.team_id, s.user_id, s.task_session_id, s.problem, s.root_cause, s.solution, s.files, s.commits,
  );
  return one<Solution>('SELECT * FROM solutions WHERE id = ?', r.lastInsertRowid)!;
}
export const solutionsForTask = (key: string, teamIds: number[]) => !teamIds.length ? [] : all<Solution & { user_name: string }>(
  `SELECT x.*, u.name AS user_name FROM solutions x JOIN users u ON u.id = x.user_id WHERE x.jira_key = ? AND x.team_id IN (${marksOf(teamIds)}) ORDER BY x.id DESC`, key, ...teamIds,
);
export function searchSolutions(teamIds: number[], query: string, limit = 10) {
  if (!teamIds.length) return [];
  const marks = teamIds.map(() => '?').join(',');
  const words = query.split(/\s+/).filter(Boolean).slice(0, 8);
  if (!words.length) return [];
  // Every word must appear somewhere in the solution's text.
  const cond = words.map(() => `(x.jira_key || ' ' || x.problem || ' ' || x.root_cause || ' ' || x.solution || ' ' || x.files) LIKE ?`).join(' AND ');
  return all<Solution & { user_name: string; team_slug: string }>(
    `SELECT x.*, u.name AS user_name, t.slug AS team_slug FROM solutions x
     JOIN users u ON u.id = x.user_id LEFT JOIN teams t ON t.id = x.team_id
     WHERE x.team_id IN (${marks}) AND ${cond} ORDER BY x.id DESC LIMIT ?`,
    ...teamIds, ...words.map(w => `%${w}%`), limit,
  );
}

// ---------- automatic setup ----------
export const SETUP_CODE_MINUTES = 10;
export const SETUP_LABEL = 'Avtomatik qurulum';
export const createSetupCode = (userId: number, codeHash: string) =>
  Number(run('INSERT INTO setup_codes (user_id, code_hash) VALUES (?, ?)', userId, codeHash).lastInsertRowid);

/** Marks an unused, fresh code as claimed and returns its owner; a code works once, for 15 minutes. */
export function claimSetupCode(codeHash: string): { id: number; user_id: number } | undefined {
  const row = one<{ id: number; user_id: number }>(
    `SELECT id, user_id FROM setup_codes WHERE code_hash = ? AND claimed_at IS NULL
       AND created_at > datetime('now', '-${SETUP_CODE_MINUTES} minutes')`, codeHash);
  if (!row) return undefined;
  const r = run(`UPDATE setup_codes SET claimed_at = datetime('now') WHERE id = ? AND claimed_at IS NULL`, row.id);
  return Number(r.changes) === 1 ? row : undefined;
}
export const attachSetupToken = (setupId: number, tokenId: number) =>
  run('UPDATE setup_codes SET token_id = ? WHERE id = ?', tokenId, setupId);
/**
 * The setup script reports success with the token it was given: the setup is done, the token counts as used
 * (so the next click goes straight to the session), and older setup tokens of the same computer are revoked.
 */
export function finishSetup(tokenHash: string): number {
  const tok = one<{ id: number; user_id: number; label: string }>('SELECT id, user_id, label FROM api_tokens WHERE token_hash = ?', tokenHash);
  if (!tok) return 0;
  const changed = Number(run(`UPDATE setup_codes SET done_at = datetime('now') WHERE done_at IS NULL AND token_id = ?`, tok.id).changes);
  if (!changed) return 0;
  run(`UPDATE api_tokens SET last_used_at = datetime('now') WHERE id = ?`, tok.id);
  const machine = tok.label.split(' · ').slice(0, 2).join(' · '); // "Avtomatik qurulum · <host>"
  if (machine.startsWith(SETUP_LABEL + ' · ')) {
    run(`DELETE FROM api_tokens WHERE user_id = ? AND id <> ? AND label LIKE ? ESCAPE '\\'`,
      tok.user_id, tok.id, machine.replace(/[\\%_]/g, '\\$&') + ' · %');
  }
  return changed;
}
export const setupStatus = (setupId: number, userId: number) =>
  one<{ claimed_at: string | null; done_at: string | null; expired: number }>(
    // Not done within the code's lifetime = failed (also when the script stopped after claiming the code).
    `SELECT claimed_at, done_at, created_at <= datetime('now', '-${SETUP_CODE_MINUTES} minutes') AS expired
       FROM setup_codes WHERE id = ? AND user_id = ?`, setupId, userId);
/** True when one of the user's tokens was used by Claude in the last 30 days, i.e. this person has ide.hub set up. */
export const hasRecentToken = (userId: number) =>
  !!one(`SELECT 1 FROM api_tokens WHERE user_id = ? AND last_used_at > datetime('now', '-30 days')`, userId);
