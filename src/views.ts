import { Marked, type Tokens } from 'marked';
import { config, isAdmin } from './config.ts';
import type { User } from './db.ts';

export const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** Tagged template that escapes every interpolated value unless it is wrapped in raw(). */
export class Raw {
  s: string;
  constructor(s: string) { this.s = s; }
}
export const raw = (s: string) => new Raw(s);
export function html(strings: TemplateStringsArray, ...values: unknown[]): Raw {
  let out = strings[0];
  values.forEach((v, i) => {
    const part = Array.isArray(v) ? v.map(x => (x instanceof Raw ? x.s : esc(x))).join('') : v instanceof Raw ? v.s : esc(v);
    out += part + strings[i + 1];
  });
  return new Raw(out);
}

// Markdown from developers and Claude: raw HTML is shown as text, links only to http(s)/mailto.
const marked = new Marked({ gfm: true, breaks: true });
marked.use({
  renderer: {
    html(token: Tokens.HTML | Tokens.Tag) { return esc(token.text); },
    link(token: Tokens.Link) {
      const href = /^(https?:|mailto:)/i.test(token.href) ? token.href : '#';
      return `<a href="${esc(href)}" rel="noopener noreferrer" target="_blank">${this.parser.parseInline(token.tokens)}</a>`;
    },
    image(token: Tokens.Image) { return esc(`![${token.text}](${token.href})`); },
  },
});
export const md = (s: string) => raw(marked.parse(s) as string);

/** Link to the issue: the one the developer connected with, else JIRA_BASE_URL. */
export const jiraLink = (key: string, url?: string) => {
  const href = url && /^https?:\/\//.test(url) ? url : config.jiraBaseUrl ? `${config.jiraBaseUrl}/browse/${key}` : '';
  return href ? html`<a class="jira" href="${href}" target="_blank" rel="noopener">${key} ↗</a>` : html`<span class="key">${key}</span>`;
};

// Dates are shown in Baku time, wherever the server runs.
const MONTHS = ['yan', 'fev', 'mar', 'apr', 'may', 'iyn', 'iyl', 'avq', 'sen', 'okt', 'noy', 'dek'];
const bakuParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Baku', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const parse = (sqlDate: string) => new Date(sqlDate.replace(' ', 'T') + 'Z');
const parts = (d: Date) => Object.fromEntries(bakuParts.formatToParts(d).map(p => [p.type, p.value]));

/** "21 dek", with the year when it is not the current one. */
export const day = (sqlDate: string) => {
  const p = parts(parse(sqlDate));
  return `${Number(p.day)} ${MONTHS[Number(p.month) - 1]}${p.year === parts(new Date()).year ? '' : ` ${p.year}`}`;
};
export const time = (sqlDate: string) => { const p = parts(parse(sqlDate)); return `${p.hour}:${p.minute}`; };

export const ago = (sqlDate: string | null) => {
  if (!sqlDate) return '';
  const s = Math.round((Date.now() - parse(sqlDate).getTime()) / 1000);
  if (s < 60) return 'indicə';
  if (s < 3600) return `${Math.floor(s / 60)} dəq əvvəl`;
  if (s < 86400) return `${Math.floor(s / 3600)} saat əvvəl`;
  const yesterday = new Date(Date.now() - 86400_000).toISOString().slice(0, 19).replace('T', ' ');
  return day(sqlDate) === day(yesterday) ? 'dünən' : day(sqlDate);
};

export const avatar = (picture: string | null) =>
  html`<img src="${picture || '/static/avatar.svg'}" alt="" referrerpolicy="no-referrer">`;

/** Marks where a page wants the flash message; the title has to stay the first element of <main>. */
export const FLASH = raw('<!--flash-->');

export function page(title: string, user: User | undefined, body: Raw, flash?: string): string {
  const note = flash ? `<div class="flash" role="status"><p>${esc(flash)}</p></div>` : '';
  const content = body.s.includes(FLASH.s) ? body.s.replace(FLASH.s, () => note) : note + body.s;
  return `<!DOCTYPE html>
<html lang="az">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · ide.hub</title>
<meta name="color-scheme" content="light dark">
<script>try { const t = localStorage.getItem('idehub-theme'); if (t) document.documentElement.dataset.theme = t; } catch {}</script>
<link rel="icon" href="/static/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/static/app.css">
<script src="/static/app.js" defer></script>
</head>
<body>
<header class="top">
  <a class="brand" href="/">ide<span>.hub</span></a>
  ${user ? html`
  <nav>
    <a href="/">Tasklar</a>
    <a href="/teams">Komandalar</a>
    <a href="/settings">Quraşdırma</a>
    <a href="${config.hubUrl}">hub.naic.az ↗</a>
  </nav>
  <div class="me">
    ${avatar(user.picture)}
    <span>${user.name}${isAdmin(user.email) ? html` <em>admin</em>` : ''}</span>
    <form method="post" action="/logout"><button class="link">Çıxış</button></form>
  </div>` .s : ''}
</header>
<main>
${content}
</main>
</body>
</html>`;
}
