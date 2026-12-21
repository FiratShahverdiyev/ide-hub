#!/usr/bin/env node
// Claude Code hook for ide.hub. Usage: hub-hook.mjs session-start|prompt|response
// Reads the hook's JSON from stdin, posts it to ide.hub and, where Claude Code allows,
// prints context for Claude. It never blocks Claude Code: on any failure it exits 0 quietly.
import { readFileSync, writeFileSync, rmSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const event = process.argv[2];
const URL_BASE = (process.env.IDE_HUB_URL || 'https://ide.hub.naic.az').replace(/\/$/, '');
const TOKEN = process.env.IDE_HUB_TOKEN;
const TEAM = process.env.IDE_HUB_TEAM || null;
const MAX = 200_000;

if (!TOKEN || process.env.IDE_HUB_DISABLED === '1') process.exit(0);

let input;
try { input = JSON.parse(readFileSync(0, 'utf8')); } catch { process.exit(0); }

// Which task this session is connected to, kept on this machine, so that prompts of a session that
// was never connected (or was disconnected) are not sent anywhere.
const STATE_DIR = join(tmpdir(), 'ide-hub-sessions');
const stateFile = id => join(STATE_DIR, String(id).replace(/[^A-Za-z0-9_-]/g, '_') + '.json');
const connected = id => existsSync(stateFile(id));
const markConnected = (id, key) => { mkdirSync(STATE_DIR, { recursive: true }); writeFileSync(stateFile(id), JSON.stringify({ key })); };
const markDisconnected = id => rmSync(stateFile(id), { force: true });

// "/connect https://az-naic.atlassian.net/browse/ECIS-2038 [title]", "/ide-hub:connect …", "/disconnect" — as typed, or as the expanded command text.
const COMMAND = /^\s*\/(?:ide-hub:)?(connect|disconnect)\b[ \t]*([^\n]*)|<ide-hub-(connect|disconnect)>\s*([^<\n]*?)\s*<\/ide-hub-\3>/m;

function gitBranch(cwd) {
  try {
    return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 })
      .toString().trim() || null;
  } catch { return null; }
}

async function post(path, body) {
  const res = await fetch(`${URL_BASE}/api/hooks/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
    redirect: 'error', // never replay the bearer token to another address
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`ide.hub ${res.status}`);
  return res.json();
}

/**
 * The argument of /connect. Typed, it follows the command on the same line. From a Claude Desktop link it
 * arrives on its own, wrapped in a <pasted_content> block after the command: take its first non-empty line.
 */
function connectArg(prompt, cmd) {
  const inline = (cmd[2] ?? cmd[4] ?? '').trim();
  if (inline) return inline;
  const rest = prompt.slice(cmd.index + cmd[0].length).replace(/<\/?pasted_content[^>]*>/g, '\n');
  return rest.split('\n').map(l => l.trim()).find(Boolean) ?? '';
}

function block(reason) {
  process.stdout.write(JSON.stringify({ decision: 'block', reason }));
}

function emitContext(hookEventName, text) {
  if (!text) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext: text } }));
}

/** Text Claude wrote since the developer's last prompt, plus the files it changed. */
function lastAnswer(transcriptPath) {
  const lines = readFileSync(transcriptPath, 'utf8').trim().split('\n');
  const texts = [];
  const files = new Set();
  for (let i = lines.length - 1; i >= 0; i--) {
    let e;
    try { e = JSON.parse(lines[i]); } catch { continue; }
    const content = e.message?.content;
    if (e.type === 'user' && !e.isMeta) {
      const isToolResult = Array.isArray(content) && content.some(b => b?.type === 'tool_result');
      if (!isToolResult) break; // reached the developer's prompt
      continue;
    }
    if (e.type !== 'assistant' || !Array.isArray(content)) continue;
    for (let j = content.length - 1; j >= 0; j--) {
      const b = content[j];
      if (b?.type === 'text' && b.text?.trim()) texts.unshift(b.text.trim());
      if (b?.type === 'tool_use' && ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(b.name)) {
        const f = b.input?.file_path || b.input?.notebook_path;
        if (f) files.add(f);
      }
    }
  }
  let out = texts.join('\n\n');
  if (files.size) out += `\n\n_Changed files: ${[...files].map(f => '`' + f.replace(input.cwd + '/', '') + '`').join(', ')}_`;
  return out;
}

try {
  const base = { session_id: input.session_id, cwd: input.cwd ?? null, branch: gitBranch(input.cwd), team: TEAM, client: 'claude-code' };
  if (event === 'session-start') {
    const r = await post('session-start', base);
    emitContext('SessionStart', r.additionalContext);
  } else if (event === 'prompt') {
    const prompt = input.prompt ?? '';
    const cmd = prompt.match(COMMAND);
    const name = cmd?.[1] ?? cmd?.[3];
    if (name === 'connect') {
      const r = await post('connect', { ...base, task: connectArg(prompt, cmd) });
      if (!r.ok) block(r.error);
      else { markConnected(input.session_id, r.jira_key); emitContext('UserPromptSubmit', r.additionalContext); }
    } else if (name === 'disconnect') {
      const r = await post('disconnect', base);
      markDisconnected(input.session_id);
      emitContext('UserPromptSubmit', r.jira_key
        ? `[ide.hub] Disconnected from ${r.jira_key}. Nothing more of this session is recorded.`
        : '[ide.hub] This session was not connected to any task.');
    } else if (connected(input.session_id) && prompt.trim()) {
      await post('prompt', { ...base, prompt: prompt.slice(0, MAX) });
    }
  } else if (event === 'response') {
    if (!connected(input.session_id)) process.exit(0);
    const text = (typeof input.last_assistant_message === 'string' && input.last_assistant_message.trim())
      ? input.last_assistant_message
      : input.transcript_path ? lastAnswer(input.transcript_path) : '';
    if (text.trim()) await post('response', { ...base, text: text.slice(0, MAX) });
  }
} catch (err) {
  if (process.env.IDE_HUB_DEBUG === '1') process.stderr.write(`ide-hub hook: ${err?.message ?? err}\n`);
}
process.exit(0);
