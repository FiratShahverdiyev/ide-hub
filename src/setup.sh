#!/bin/sh
# ide.hub — one-time setup of this computer for Claude Code / Claude Desktop.
# Usage (the "Open in Claude" button prepares it): curl -fsSL __HUB__/setup.sh | sh -s -- <one-time code>
# What it does, nothing else:
#   1. trades the one-time code (valid 15 minutes, once) for a personal ide.hub token;
#   2. writes IDE_HUB_URL and IDE_HUB_TOKEN to the "env" of ~/.claude/settings.json (a backup is kept);
#   3. adds the ide-hub plugin marketplace and enables the plugin there, and installs it with the claude CLI if found;
#   4. tells ide.hub that the setup finished, so the web page can open the task session.
set -e
HUB="__HUB__"
CODE="$1"
if [ -z "$CODE" ]; then echo "ide.hub: one-time code missing. Open the session again from ide.hub." >&2; exit 1; fi
if ! command -v node >/dev/null 2>&1; then
  echo "ide.hub: Node.js is required (https://nodejs.org). Install it, then open the session again from ide.hub." >&2
  exit 1
fi

node --input-type=module - "$HUB" "$CODE" "$2" <<'JS'
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync, readdirSync, chmodSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const [hub, code, flag] = process.argv.slice(2);
const fail = (msg) => { console.error(`ide.hub: ${msg}`); process.exit(1); };

// Check ~/.claude/settings.json before the one-time code is used up.
const dir = join(homedir(), '.claude');
const file = join(dir, 'settings.json');
let settings = {};
if (existsSync(file)) {
  try { settings = JSON.parse(readFileSync(file, 'utf8')); }
  catch { fail(`${file} is not valid JSON; fix it and open the session again from ide.hub.`); }
}

// 1. One-time code -> personal token.
const res = await fetch(`${hub}/api/setup/claim`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, host: hostname() }), redirect: 'error',
}).catch(e => fail(`cannot reach ${hub}: ${e.message}`));
const claim = await res.json().catch(() => ({}));
if (!res.ok) fail(claim.error ?? `setup refused (${res.status}). Open the session again from ide.hub.`);
const { token, url, email, marketplace, marketplaceName, plugin } = claim;
console.log(`ide.hub: setting up ide.hub for ${email}.`);

// Never silently switch this computer to another person's account (a code someone else sent you).
const old = settings.env?.IDE_HUB_TOKEN;
if (old && old !== token && flag !== '--force') {
  const me = await fetch(`${settings.env.IDE_HUB_URL || url}/api/me`, { headers: { authorization: `Bearer ${old}` }, redirect: 'error' })
    .then(r => r.ok ? r.json() : null).catch(() => null);
  if (me?.email && me.email.toLowerCase() !== String(email).toLowerCase()) {
    fail(`this computer is set up for ${me.email}, but the code belongs to ${email}. Nothing was changed. `
      + 'If that is really you, run the command again with --force at the end.');
  }
}

// 2 + 3. ~/.claude/settings.json: env, marketplace, enabled plugin.
mkdirSync(dir, { recursive: true, mode: 0o700 });
if (existsSync(file)) copyFileSync(file, `${file}.bak-ide-hub`);
settings.env = { ...settings.env, IDE_HUB_URL: url, IDE_HUB_TOKEN: token };
settings.extraKnownMarketplaces = { ...settings.extraKnownMarketplaces, [marketplaceName]: { source: marketplace } };
settings.enabledPlugins = { ...settings.enabledPlugins, [`${plugin}@${marketplaceName}`]: true };
writeFileSync(file, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600 });
chmodSync(file, 0o600); // it now holds the token
if (existsSync(`${file}.bak-ide-hub`)) chmodSync(`${file}.bak-ide-hub`, 0o600);
console.log(`ide.hub: ${file} updated (backup: settings.json.bak-ide-hub).`);

// Install now when a claude CLI is around, so the next session has the plugin at once;
// otherwise Claude Code installs it from the settings above when the next session starts.
const candidates = ['claude', join(homedir(), '.local/bin/claude'), join(homedir(), '.claude/local/claude')];
// Claude Desktop on macOS keeps its own Claude Code: claude-code/<version>/<build>/claude.app/Contents/MacOS/claude
const desktop = join(homedir(), 'Library/Application Support/Claude/claude-code');
const byVersion = (a, b) => b.localeCompare(a, undefined, { numeric: true });
if (existsSync(desktop)) for (const v of readdirSync(desktop).sort(byVersion)) {
  const vdir = join(desktop, v);
  try { for (const b of readdirSync(vdir)) candidates.push(join(vdir, b, 'claude.app/Contents/MacOS/claude')); } catch { /* not a folder */ }
}
const cli = candidates.find(c => spawnSync(c, ['--version'], { stdio: 'ignore' }).status === 0);
if (cli) {
  const src = marketplace.source === 'github' ? marketplace.repo : marketplace.url;
  const run = (...args) => spawnSync(cli, args, { encoding: 'utf8' });
  const a = run('plugin', 'marketplace', 'add', src, '--scope', 'user');
  const b = run('plugin', 'install', `${plugin}@${marketplaceName}`, '--scope', 'user');
  console.log(b.status === 0 ? 'ide.hub: plugin installed.' : `ide.hub: plugin will be installed by Claude Code on the next session (${(a.stderr || b.stderr || '').trim().split('\n').pop()}).`);
} else {
  console.log('ide.hub: Claude Code will install the plugin when the next session starts.');
}

// 4. Done.
await fetch(`${hub}/api/setup/done`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, redirect: 'error' }).catch(() => {});
console.log('ide.hub: setup finished. Go back to the ide.hub page: it opens your task session in a new Claude session.');
JS
