// Browser pages: teams, team context, tasks and their history, personal setup.
import { Router, urlencoded, type Request, type Response, type NextFunction } from 'express';
import { config, isAdmin } from './config.ts';
import { newToken, requireLogin } from './auth.ts';
import { parseJiraLink } from './tasks.ts';
import { newSetupCode } from './setup.ts';
import {
  createContext, createTeam, createToken, hasRecentToken, setupStatus, deleteContext, getContext, getTeamBySlug, isMember, joinTeam, leaveTeam,
  requestJoin, deleteJoinRequest, pendingTeamIds, joinRequests, pendingCounts, approveJoin,
  listTasks, listTeams, revokeToken, sessionMessages, sessionsForTask, setDefaultTeam, solutionsForTask, taskStatus, taskTeamIds,
  teamContexts, teamMembers, updateContext, updateTeam, userTeams, userTokens, getUser, type TaskRow, type Team,
} from './db.ts';
import { ago, avatar, day, FLASH, html, jiraLink, md, page, raw, time } from './views.ts';

export const webRouter = Router();
webRouter.use(urlencoded({ extended: false, limit: '2mb' }));

const send = (res: Response, title: string, req: Request, body: ReturnType<typeof html>) => {
  const flash = req.session?.flash;
  if (flash) req.session!.flash = undefined;
  res.send(page(title, req.user, body, flash));
};
const flashTo = (req: Request, res: Response, url: string, msg: string) => { req.session!.flash = msg; res.redirect(url); };

const notice = (title: string, text: string) => html`<h1>${title}</h1><p class="muted">${text}</p>`;

function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (req.user && isAdmin(req.user.email)) return next();
  res.status(403).send(page('İcazə yoxdur', req.user, notice('İcazə yoxdur', 'Bu əməliyyat yalnız adminlər üçündür.')));
}

// ---------- login ----------
webRouter.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  res.send(page('Giriş', undefined, html`
    <section class="login">
      <h1>ide<span>.hub</span></h1>
      <p>Komandaların AI ilə həll etdiyi taskların ortaq tarixçəsi.</p>
      <a class="btn big" href="/auth/google">Google ilə daxil ol</a>
      <p class="muted">Yalnız @${config.allowedDomains.join(', @')} hesabları ilə.</p>
    </section>`));
});

webRouter.use(requireLogin);

// ---------- tasks (home) ----------
const STATUS = {
  ok: 'Həll edildi',
  live: 'Sessiya aktivdir',
  warn: 'Xülasə gözlənilir',
} as const;
const statusTag = (t: { has_solution: number; live: number }) => {
  const st = t.live ? 'live' : t.has_solution ? 'ok' : 'warn';
  return html`<span class="tag ${st}">${STATUS[st]}</span>`;
};
/** What a task is called in lists: the session title, else the problem, else the first thing the developer wrote. */
const taskTitle = (r: Pick<TaskRow, 'title' | 'problem' | 'first_message' | 'jira_key'>) => {
  const text = (r.title || r.problem || r.first_message || r.jira_key).replace(/[`*#]/g, '').replace(/\s+/g, ' ').trim();
  return text.length > 140 ? `${text.slice(0, 139).trimEnd()}…` : text || r.jira_key;
};

webRouter.get('/', (req, res) => {
  const user = req.user!;
  const teams = userTeams(user.id);
  const q = String(req.query.q ?? '').trim();
  const teamSlug = String(req.query.team ?? '');
  const filtered = teamSlug ? teams.filter(t => t.slug === teamSlug) : teams;
  const rows = listTasks(filtered.map(t => t.id), q);

  const empty = (title: string, text: ReturnType<typeof html> | string, action: ReturnType<typeof html>) =>
    html`<div class="card empty"><h2>${title}</h2><p>${text}</p><div class="actions">${action}</div></div>`;

  send(res, 'Tasklar', req, html`
    <div class="head">
      <h1>Tasklar</h1>
      <form class="search" method="get" action="/">
        <select name="team" aria-label="Komanda">
          <option value="">Bütün komandalarım</option>
          ${teams.map(t => html`<option value="${t.slug}" ${t.slug === teamSlug ? raw('selected') : ''}>${t.name}</option>`)}
        </select>
        <input name="q" value="${q}" placeholder="Açar, problem və ya söz axtar…" aria-label="Axtarış">
        <button>Axtar</button>
      </form>
      <a class="btn" href="/sessions/new">+ Yeni sessiya</a>
    </div>
    ${FLASH}
    ${rows.length ? html`
      <div class="table-wrap"><table class="tasks">
        <thead><tr><th>Açar</th><th>Problem</th><th>Komanda</th><th>Status</th><th>Yeniləndi</th></tr></thead>
        <tbody>
        ${rows.map(r => html`
          <tr>
            <td><a class="key" href="/tasks/${r.jira_key}">${r.jira_key}</a></td>
            <td class="problem"><a href="/tasks/${r.jira_key}">${taskTitle(r)}</a></td>
            <td class="muted">${r.team_name}</td>
            <td>${statusTag(r)}</td>
            <td class="muted">${ago(r.last_activity)}</td>
          </tr>`)}
        </tbody>
      </table></div>`
    : !teams.length ? empty('Hələ komandanız yoxdur', 'Taskları görmək üçün bir komandaya qoşulun.', html`<a class="btn" href="/teams">Komandalara bax</a>`)
    : q || teamSlug ? empty('Nəticə tapılmadı', 'Başqa söz yoxlayın və ya filtri təmizləyin.', html`<a class="btn secondary" href="/">Filtri təmizlə</a>`)
    : empty('Hələ task yoxdur', html`Yeni sessiya açın və ya Claude Code-da <code>/connect</code> ilə taska qoşulun.`, html`<a class="btn" href="/sessions/new">Yeni sessiya</a>`)}
  `);
});

// ---------- task detail ----------
webRouter.get('/tasks/:key', (req, res) => {
  const user = req.user!;
  const key = req.params.key.toUpperCase();
  const owners = taskTeamIds(key);
  const teams = userTeams(user.id);
  const mine = new Set(teams.map(t => t.id));
  if (owners.length && !owners.some(id => mine.has(id))) {
    return res.status(403).send(page(key, user, notice(key, 'Bu task üzvü olmadığınız komandaya aiddir.')));
  }
  const sols = solutionsForTask(key, [...mine]);
  const sessions = sessionsForTask(key, [...mine]);
  const jiraUrl = [...sessions].reverse().find(s => s.jira_url)?.jira_url ?? '';
  const status = taskStatus(key, [...mine]);
  const chats = new Map(sessions.map(s => [s.id, sessionMessages(s.id)]));
  const firstMessage = [...chats.values()].flat().filter(m => m.role === 'user').sort((a, b) => a.id - b.id)[0]?.content ?? null;
  const title = taskTitle({
    jira_key: key, title: [...sessions].reverse().find(s => s.title)?.title ?? null, problem: sols[0]?.problem ?? null, first_message: firstMessage,
  });
  const pending = !sessions.length ? 'Bu task üzrə hələ sessiya yoxdur.'
    : html`${status.live ? 'Sessiya davam edir, həll hələ yazılmayıb.' : 'Xülasə hələ yazılmayıb.'} İş bitəndə developer Claude Code-da <code>/task-done</code> yazır.`;
  const files = (list: string) => list.split(/[\n,]+/).map(f => f.trim()).filter(Boolean).map(f => html`<code>${f}</code> `);

  send(res, key, req, html`
    <p class="meta"><a href="/">Tasklar</a> / ${teams.filter(t => owners.includes(t.id)).map(t => t.name).join(', ') || key}</p>
    <div class="head">
      <h1>${title}</h1>
      <div>${sessions.length || sols.length ? statusTag(status) : ''}${jiraLink(key, jiraUrl)}</div>
      ${jiraUrl ? html`<a class="btn secondary" href="/sessions/new?task=${encodeURIComponent(jiraUrl)}">Bu taskda yeni sessiya</a>` : ''}
    </div>
    ${FLASH}

    ${sols.length ? sols.map((s, i) => html`
      <article class="card solution ${i > 0 ? 'older' : ''}">
        ${i ? html`<p class="meta">Əvvəlki xülasə · ${s.user_name}, ${day(s.created_at)}</p>`
            : html`<h2>Həll</h2><p class="meta">${s.user_name} və Claude, ${day(s.created_at)}, ${time(s.created_at)}</p>`}
        <dl>
          <dt>Problem</dt><dd>${md(s.problem)}</dd>
          ${s.root_cause ? html`<dt>Səbəb</dt><dd>${md(s.root_cause)}</dd>` : ''}
          <dt>Həll</dt><dd>${md(s.solution)}</dd>
          ${s.files ? html`<dt>Fayllar</dt><dd>${files(s.files)}</dd>` : ''}
          ${s.commits ? html`<dt>Commit / MR</dt><dd>${files(s.commits)}</dd>` : ''}
        </dl>
      </article>`) : html`<div class="card solution"><h2>Həll</h2><p class="muted">${pending}</p></div>`}

    ${sessions.length ? html`<h2>Sessiyalar</h2>` : ''}
    ${[...sessions].reverse().map((s, i) => html`
      <details class="session" ${i ? '' : raw('open')}>
        <summary>${s.title || s.user_name} <span class="meta">${s.title ? `${s.user_name} · ` : ''}${day(s.started_at)} · ${s.message_count} mesaj</span></summary>
        <div class="chat">
          <p class="meta">${s.client === 'claude-code' ? 'Claude Code' : 'Claude chat'}${s.branch ? html` · <code>${s.branch}</code>` : ''}</p>
          ${chats.get(s.id)!.map(m => html`
            <div class="msg ${m.role}">
              <div class="who">${m.role === 'user' ? s.user_name : 'Claude'} <span class="muted">${day(m.created_at) === day(s.started_at) ? '' : `${day(m.created_at)}, `}${time(m.created_at)}</span></div>
              <div class="body">${md(m.content)}</div>
            </div>`)}
        </div>
      </details>`)}
  `);
});

// ---------- teams ----------
/** Join / cancel / leave button. Admins join at once; everyone else sends a request an admin approves. */
const membershipButton = (t: Team, member: boolean, pending: boolean, admin: boolean, withNote = false) =>
  member ? html`<form method="post" action="/teams/${t.slug}/leave"><button class="secondary">Ayrıl</button></form>`
  : pending ? html`<form method="post" action="/teams/${t.slug}/cancel-request"><span class="tag warn">Təsdiq gözləyir</span> <button class="link">Ləğv et</button></form>`
  : html`<form method="post" action="/teams/${t.slug}/join" class="join">${withNote && !admin ? html`<input name="note" maxlength="300" placeholder="Qeyd (istəyə görə)">` : ''}<button>${admin ? 'Qoşul' : 'Qoşulma sorğusu'}</button></form>`;

webRouter.get('/teams', (req, res) => {
  const user = req.user!;
  const mine = new Set(userTeams(user.id).map(t => t.id));
  const pending = pendingTeamIds(user.id);
  const admin = isAdmin(user.email);
  const counts = admin ? pendingCounts() : new Map<number, number>();
  send(res, 'Komandalar', req, html`
    <h1>Komandalar</h1>
    <p class="muted">Qoşulduğunuz komandaların taskları siyahınızda görünür.</p>
    ${FLASH}
    <div class="grid">
      ${listTeams().map(t => html`
        <div class="card team">
          <h3><a href="/teams/${t.slug}">${t.name}</a></h3>
          <p class="muted">${t.slug}</p>
          ${t.description ? html`<p class="desc">${t.description}</p>` : ''}
          <div class="row">
            <span class="muted">${t.member_count} üzv${counts.get(t.id) ? html` · <a href="/teams/${t.slug}#requests"><strong>${counts.get(t.id)} sorğu</strong></a>` : ''}</span>
            ${membershipButton(t, mine.has(t.id), pending.has(t.id), admin)}
          </div>
        </div>`)}
    </div>
    ${admin ? html`
      <h2>Yeni komanda</h2>
      <form method="post" action="/teams" class="card form">
        <label>Ad <input name="name" required placeholder="Backend"></label>
        <label>Qısa ad (URL) <input name="slug" required pattern="[a-z0-9-]+" placeholder="backend"></label>
        <label>Təsvir <input name="description" placeholder="Spring Boot API, HR modulu"></label>
        <button>Yarat</button>
      </form>` : ''}
  `);
});

webRouter.post('/teams', requireAdmin, (req, res) => {
  const { name, slug, description } = req.body as Record<string, string>;
  if (!/^[a-z0-9-]{2,40}$/.test(slug ?? '') || !name?.trim()) {
    return flashTo(req, res, '/teams', 'Ad və qısa ad (kiçik hərf, rəqəm, tire) düzgün olmalıdır.');
  }
  if (getTeamBySlug(slug)) return flashTo(req, res, '/teams', 'Bu qısa adla komanda artıq var.');
  const t = createTeam({ slug, name: name.trim(), description: (description ?? '').trim() }, req.user!.id);
  flashTo(req, res, `/teams/${t.slug}`, 'Komanda yaradıldı. İndi kontekst sənədlərini əlavə edin.');
});

const teamOr404 = (req: Request, res: Response): Team | undefined => {
  const t = getTeamBySlug(String(req.params.slug));
  if (!t) res.status(404).send(page('Tapılmadı', req.user, notice('Tapılmadı', 'Belə komanda yoxdur.')));
  return t;
};

webRouter.post('/teams/:slug/join', (req, res) => {
  const t = teamOr404(req, res); if (!t) return;
  const user = req.user!;
  if (isMember(t.id, user.id)) return res.redirect(`/teams/${t.slug}`);
  if (isAdmin(user.email)) {
    joinTeam(t.id, user);
    return flashTo(req, res, `/teams/${t.slug}`, `${t.name} komandasına qoşuldunuz.`);
  }
  requestJoin(t.id, user.id, String((req.body as Record<string, string>).note ?? '').trim().slice(0, 300));
  flashTo(req, res, `/teams/${t.slug}`, `Sorğu göndərildi. Admin təsdiqləyəndən sonra ${t.name} komandasının tasklarını görəcəksiniz.`);
});
webRouter.post('/teams/:slug/cancel-request', (req, res) => {
  const t = teamOr404(req, res); if (!t) return;
  deleteJoinRequest(t.id, req.user!.id);
  flashTo(req, res, `/teams/${t.slug}`, 'Sorğu ləğv olundu.');
});
webRouter.post('/teams/:slug/requests/:userId/approve', requireAdmin, (req, res) => {
  const t = teamOr404(req, res); if (!t) return;
  const ok = approveJoin(t.id, Number(req.params.userId));
  flashTo(req, res, `/teams/${t.slug}#requests`, ok ? 'Sorğu təsdiqləndi.' : 'Sorğu tapılmadı.');
});
webRouter.post('/teams/:slug/requests/:userId/reject', requireAdmin, (req, res) => {
  const t = teamOr404(req, res); if (!t) return;
  deleteJoinRequest(t.id, Number(req.params.userId));
  flashTo(req, res, `/teams/${t.slug}#requests`, 'Sorğu rədd edildi.');
});
webRouter.post('/teams/:slug/members/:userId/remove', requireAdmin, (req, res) => {
  const t = teamOr404(req, res); if (!t) return;
  const u = getUser(Number(req.params.userId));
  if (u) leaveTeam(t.id, u);
  flashTo(req, res, `/teams/${t.slug}`, u ? `${u.name} komandadan çıxarıldı.` : 'İstifadəçi tapılmadı.');
});
webRouter.post('/teams/:slug/leave', (req, res) => {
  const t = teamOr404(req, res); if (!t) return;
  leaveTeam(t.id, req.user!);
  flashTo(req, res, '/teams', `${t.name} komandasından ayrıldınız.`);
});

webRouter.get('/teams/:slug', (req, res) => {
  const t = teamOr404(req, res); if (!t) return;
  const user = req.user!;
  const member = isMember(t.id, user.id);
  const admin = isAdmin(user.email);
  const pending = pendingTeamIds(user.id).has(t.id);
  const requests = admin ? joinRequests(t.id) : [];
  const docs = teamContexts(t.id);
  send(res, t.name, req, html`
    <p class="meta"><a href="/teams">Komandalar</a></p>
    <div class="head">
      <h1>${t.name}</h1>
      ${t.description ? html`<p class="muted">${t.description}</p>` : ''}
      ${membershipButton(t, member, pending, admin, true)}
      ${member ? html`<a href="/?team=${t.slug}">Bu komandanın taskları</a>` : ''}
    </div>
    ${FLASH}

    ${requests.length ? html`
      <h2 id="requests">Qoşulma sorğuları</h2>
      ${requests.map(r => html`
        <div class="card request">
          ${avatar(r.picture)}
          <div><strong>${r.name}</strong> <span class="muted">${r.email} · ${ago(r.requested_at)}</span>${r.note ? html`<p>${r.note}</p>` : ''}</div>
          <div class="actions">
            <form method="post" action="/teams/${t.slug}/requests/${r.id}/reject"><button class="secondary">Rədd et</button></form>
            <form method="post" action="/teams/${t.slug}/requests/${r.id}/approve"><button>Təsdiqlə</button></form>
          </div>
        </div>`)}` : ''}

    <h2>Komanda konteksti</h2>
    <p class="muted">Bu sənədlər hər sessiyada Claude-a verilir.</p>
    ${docs.length ? docs.map((d, i) => html`
      <details class="doc" ${i ? '' : raw('open')}>
        <summary>${d.title} ${admin ? html`<a class="edit" href="/teams/${t.slug}/contexts/${d.id}">Redaktə et</a>` : ''}</summary>
        <div class="body"><p class="meta">Yeniləndi: ${ago(d.updated_at)}</p>${member || admin ? md(d.content) : html`<p class="muted">Məzmunu görmək üçün komandaya qoşulun.</p>`}</div>
      </details>`) : html`<div class="card"><p class="muted">Hələ sənəd yoxdur.</p></div>`}
    ${admin ? html`<p><a class="btn secondary" href="/teams/${t.slug}/contexts/new">Sənəd əlavə et</a></p>` : ''}

    <h2>Üzvlər</h2>
    <ul class="members">
      ${teamMembers(t.id).map(m => html`<li>${avatar(m.picture)} <span>${m.name} <span class="muted">${m.email}${isAdmin(m.email) ? ' · admin' : ''}</span></span>
        ${admin ? html`<form class="inline" method="post" action="/teams/${t.slug}/members/${m.id}/remove" data-confirm="${m.name} komandadan çıxarılsın?" data-confirm-note="${m.email}" data-confirm-ok="Çıxar"><button class="link danger">Çıxar</button></form>` : ''}</li>`)}
    </ul>

    ${admin ? html`
      <h2>Komanda ayarları</h2>
      <form method="post" action="/teams/${t.slug}" class="card form">
        <label>Ad <input name="name" value="${t.name}" required></label>
        <label>Təsvir <input name="description" value="${t.description}"></label>
        <button>Yadda saxla</button>
      </form>` : ''}
  `);
});

webRouter.post('/teams/:slug', requireAdmin, (req, res) => {
  const t = teamOr404(req, res); if (!t) return;
  const { name, description } = req.body as Record<string, string>;
  if (!name?.trim()) return flashTo(req, res, `/teams/${t.slug}`, 'Ad boş ola bilməz.');
  updateTeam(t.id, { name: name.trim(), description: (description ?? '').trim() });
  flashTo(req, res, `/teams/${t.slug}`, 'Yadda saxlanıldı.');
});

// ---------- context documents (admin) ----------
const contextForm = (t: Team, d?: { id: number; title: string; content: string; position: number }) => html`
  <p class="meta"><a href="/teams">Komandalar</a> / <a href="/teams/${t.slug}">${t.name}</a></p>
  <div class="head"><h1>${d ? d.title : 'Yeni sənəd'}</h1></div>
  ${FLASH}
  <form method="post" action="/teams/${t.slug}/contexts${d ? `/${d.id}` : ''}" class="card form">
    <label>Başlıq <input name="title" value="${d?.title ?? ''}" required placeholder="Arxitektura, kod qaydaları, CLAUDE.md…"></label>
    <label>Mətn (Markdown)
      <textarea name="content" rows="20" required placeholder="Layihənin .md faylının məzmununu bura yapışdırın">${d?.content ?? ''}</textarea></label>
    <label>Sıra <input name="position" type="number" value="${d?.position ?? 0}"><small>Kiçik rəqəm əvvəl gəlir.</small></label>
    <div class="row"><a class="btn secondary" href="/teams/${t.slug}">Ləğv et</a><button>Yadda saxla</button></div>
  </form>
  ${d ? html`<form method="post" action="/teams/${t.slug}/contexts/${d.id}/delete" class="delete" data-confirm="Sənəd silinsin?" data-confirm-ok="Sil">
    <button class="link danger">Sənədi sil</button></form>` : ''}`;

webRouter.get('/teams/:slug/contexts/new', requireAdmin, (req, res) => {
  const t = teamOr404(req, res); if (!t) return;
  send(res, 'Yeni sənəd', req, contextForm(t));
});
webRouter.post('/teams/:slug/contexts', requireAdmin, (req, res) => {
  const t = teamOr404(req, res); if (!t) return;
  const { title, content, position } = req.body as Record<string, string>;
  if (!title?.trim() || !content?.trim()) return flashTo(req, res, `/teams/${t.slug}/contexts/new`, 'Başlıq və məzmun lazımdır.');
  createContext(t.id, title.trim(), content, Number(position) || 0, req.user!.id);
  flashTo(req, res, `/teams/${t.slug}`, 'Sənəd əlavə olundu.');
});
webRouter.get('/teams/:slug/contexts/:id', requireAdmin, (req, res) => {
  const t = teamOr404(req, res); if (!t) return;
  const d = getContext(Number(req.params.id));
  if (!d || d.team_id !== t.id) return res.status(404).send(page('Tapılmadı', req.user, notice('Tapılmadı', 'Belə sənəd yoxdur.')));
  send(res, d.title, req, contextForm(t, d));
});
webRouter.post('/teams/:slug/contexts/:id', requireAdmin, (req, res) => {
  const t = teamOr404(req, res); if (!t) return;
  const d = getContext(Number(req.params.id));
  if (!d || d.team_id !== t.id) return res.status(404).end();
  const { title, content, position } = req.body as Record<string, string>;
  if (!title?.trim() || !content?.trim()) return flashTo(req, res, `/teams/${t.slug}/contexts/${d.id}`, 'Başlıq və məzmun lazımdır.');
  updateContext(d.id, title.trim(), content, Number(position) || 0, req.user!.id);
  flashTo(req, res, `/teams/${t.slug}`, 'Sənəd yeniləndi.');
});
webRouter.post('/teams/:slug/contexts/:id/delete', requireAdmin, (req, res) => {
  const t = teamOr404(req, res); if (!t) return;
  const d = getContext(Number(req.params.id));
  if (d && d.team_id === t.id) deleteContext(d.id);
  flashTo(req, res, `/teams/${t.slug}`, 'Sənəd silindi.');
});

// ---------- personal setup: default team, tokens, install commands ----------
webRouter.get('/settings', (req, res) => renderSettings(req, res));

// A new token is shown once, in the response to the POST that made it; it is never stored in the cookie.
function renderSettings(req: Request, res: Response, newTok?: string) {
  const user = getUser(req.user!.id)!;
  const teams = userTeams(user.id);
  const tokens = userTokens(user.id);
  const tok = newTok ?? '<TOKEN>';
  const done = (ok: unknown) => (ok ? 'done' : '');

  send(res, 'Quraşdırma', req, html`
    <h1>Claude Code-u qoşmaq</h1>
    <p class="muted">Yeni sessiya açanda qurulum özü gedir. Əl ilə qurmaq istəsəniz, üç addım kifayətdir.</p>
    ${FLASH}
    ${newTok ? html`<div class="flash" role="status"><p>Token yaradıldı. Onu indi kopyalayın, bir daha göstərilməyəcək.</p></div>` : ''}

    <div class="steps">
      <section class="step ${done(teams.some(t => t.id === user.default_team_id))}">
        <h2>Əsas komanda</h2>
        <p class="muted"><code>/connect</code> sessiyanı bu komandaya yazır.</p>
        ${teams.length ? html`
          <form method="post" action="/settings/default-team" class="card form inline">
            <select name="team_id" aria-label="Əsas komanda">
              ${teams.map(t => html`<option value="${t.id}" ${t.id === user.default_team_id ? raw('selected') : ''}>${t.name}</option>`)}
            </select>
            <button>Yadda saxla</button>
          </form>` : html`<p>Əvvəlcə <a href="/teams">komandaya qoşulun</a>.</p>`}
      </section>

      <section class="step ${done(tokens.length)}">
        <h2>Şəxsi token</h2>
        <p class="muted">Hər kompüter üçün ayrıca token yaradın ki, lazım olanda birini ləğv edə biləsiniz.</p>
        ${tokens.map(t => html`
          <div class="card token">
            <div class="row">
              <p class="meta">${t.label} · <code>${t.prefix}…</code> · ${t.last_used_at ? `son istifadə: ${ago(t.last_used_at)}` : 'hələ istifadə olunmayıb'}</p>
              <form method="post" action="/settings/tokens/${t.id}/revoke" data-confirm="Token ləğv edilsin?" data-confirm-note="“${t.label}” tokeni olan kompüter ide.hub-a yaza bilməyəcək." data-confirm-ok="Tokeni ləğv et"><button class="link danger">Ləğv et</button></form>
            </div>
            ${newTok?.startsWith(t.prefix) ? html`<code class="copy">${newTok}</code>` : ''}
          </div>`)}
        <form method="post" action="/settings/tokens" class="card form inline">
          <input name="label" placeholder="Məs. İş laptopu" aria-label="Tokenin adı" required maxlength="60">
          <button class="secondary">Token yarat</button>
        </form>
      </section>

      <section class="step ${done(tokens.some(t => t.last_used_at))}">
        <h2>Claude Code-a quraşdırma</h2>
        <p>Tokeni shell profilinizə (<code>~/.zshrc</code> və ya <code>~/.bashrc</code>) əlavə edin:</p>
        <pre><code>export IDE_HUB_URL="${config.baseUrl}"
export IDE_HUB_TOKEN="${tok}"
# istəyə görə: bu repoda başqa komanda üçün işləyirsinizsə
# export IDE_HUB_TEAM="backend"</code></pre>
        <p>Sonra Claude Code-da plugin-i quraşdırın:</p>
        <pre><code>/plugin marketplace add ${config.pluginMarketplace}
/plugin install ide-hub@naic</code></pre>
      </section>
    </div>

    <div class="card">
      <h3>Gündəlik istifadə</h3>
      <p class="muted">Sessiya özü heç nə yazmır. Taska qoşulmaq üçün Claude Code-da <code>/connect &lt;Jira linki&gt;</code> yazın, ya da <a href="/sessions/new">Yeni sessiya</a> ilə hazır əmr alın. <code>/disconnect</code> yazmanı dayandırır, <code>/task-done</code> problemi və həlli xülasə edib bura yazır.</p>
    </div>
  `);
}

webRouter.post('/settings/default-team', (req, res) => {
  const id = Number((req.body as Record<string, string>).team_id);
  if (userTeams(req.user!.id).some(t => t.id === id)) setDefaultTeam(req.user!.id, id);
  flashTo(req, res, '/settings', 'Əsas komanda yadda saxlanıldı.');
});
webRouter.post('/settings/tokens', (req, res) => {
  const label = String((req.body as Record<string, string>).label ?? '').trim().slice(0, 60) || 'token';
  const t = newToken();
  createToken(req.user!.id, label, t.hash, t.prefix);
  renderSettings(req, res, t.token);
});
webRouter.post('/settings/tokens/:id/revoke', (req, res) => {
  revokeToken(req.user!.id, Number(req.params.id));
  flashTo(req, res, '/settings', 'Token ləğv olundu.');
});


// ---------- new session: the developer picks a task and a title, gets the command that opens Claude Code ----------
const shellSafe = (t: string) => t.replace(/["$`\\!\r\n]/g, '').trim().slice(0, 120);

const newSessionForm = (req: Request, task = '', title = '', teamId?: number) => {
  const teams = userTeams(req.user!.id);
  const def = teamId ?? getUser(req.user!.id)!.default_team_id;
  return html`
    <h1>Yeni sessiya</h1>
    <p class="muted">Claude Desktop seçdiyiniz qovluqda yeni sessiya açacaq, taska qoşulma əmri hazır yazılmış olacaq.</p>
    ${FLASH}
    <form method="post" action="/sessions/new" class="card form">
      <label>Jira task linki <input name="task" type="url" value="${task}" required maxlength="500" placeholder="https://az-naic.atlassian.net/browse/ECIS-2038"></label>
      <label>Sessiyanın adı <input name="title" value="${title}" maxlength="120" placeholder="Məs. İşçilər yalnız öz məlumatlarını görsün"><small>Task siyahıda bu adla görünür. Boş qala bilər.</small></label>
      <label>Layihə qovluğu (bu kompüterdə) <input name="cwd" data-remember="idehub-cwd" maxlength="500" placeholder="/Users/ad/code/hr-api"><small>Yalnız bu brauzerdə yadda saxlanılır.</small></label>
      <label>Komanda <select name="team_id">${teams.map(t => html`<option value="${t.id}" ${t.id === def ? raw('selected') : ''}>${t.name}</option>`)}</select></label>
      <input type="hidden" name="setup_done" data-setup-flag value="">
      <label class="check"><input type="checkbox" name="force_setup" value="1"> Bu kompüterdə qurulumu yenidən et</label>
      <button>Claude-da aç</button>
    </form>`;
};

webRouter.get('/sessions/new', (req, res) => {
  if (!userTeams(req.user!.id).length) return flashTo(req, res, '/teams', 'Əvvəlcə komandaya qoşulun.');
  send(res, 'Yeni sessiya', req, newSessionForm(req, String(req.query.task ?? '')));
});

webRouter.get('/sessions/setup/:id', (req, res) => {
  const st = setupStatus(Number(req.params.id), req.user!.id);
  res.set('Cache-Control', 'no-store').json(st ? { done: !!st.done_at, claimed: !!st.claimed_at, expired: !st.done_at && !!st.expired } : { missing: true });
});

webRouter.post('/sessions/new', (req, res) => {
  const b = req.body as Record<string, string>;
  const team = userTeams(req.user!.id).find(t => t.id === Number(b.team_id));
  const title = shellSafe(b.title ?? '');
  const found = parseJiraLink(b.task ?? '');
  if (!team || !found) {
    req.session!.flash = team ? 'Jira taskının linkini yazın, məs. https://az-naic.atlassian.net/browse/ECIS-2038' : 'Komanda seçin.';
    return send(res, 'Yeni sessiya', req, newSessionForm(req, b.task, title, team?.id));
  }
  const name = title ? `${found.key} · ${title}` : found.key;
  const prompt = `/ide-hub:connect ${found.url}${title ? ' ' + title : ''}`;
  const cwd = (b.cwd ?? '').trim();
  const cwdOk = /^(\/|~\/|[A-Za-z]:\\)/.test(cwd) && !/[\x00-\x1f]|(^|[\\/])\.\.([\\/]|$)/.test(cwd);
  // Claude Desktop (Code tab) opens a new session draft in the folder; claude-cli:// opens Claude Code in a terminal.
  const link = `claude://code/new?q=${encodeURIComponent(prompt)}${cwdOk ? `&folder=${encodeURIComponent(cwd)}` : ''}`;
  const cliLink = `claude-cli://open?q=${encodeURIComponent(prompt)}${cwdOk ? `&cwd=${encodeURIComponent(cwd)}` : ''}`;
  const cmd = `${cwdOk ? `cd "${shellSafe(cwd)}" && ` : ''}claude -n "${name}" "${prompt}"`;
  // A computer without ide.hub first gets the one-time setup; the page then opens the task session itself.
  // "Set up" is remembered per browser (≈ per computer), since one person may work on several machines.
  const setUp = hasRecentToken(req.user!.id) && b.setup_done === '1' && b.force_setup !== '1';
  if (!setUp) {
    const setup = newSetupCode(req.user!.id);
    const setupCmd = `curl -fsSL ${config.baseUrl}/setup.sh | sh -s -- ${setup.code}`;
    const setupPrompt = `ide.hub qurulumu: bu kompüterdə ide.hub-ı qur. Bu əmri işlət, nəticəsini qısa de və başqa heç nə etmə `
      + `(skript ${config.baseUrl}/setup.sh ünvanındadır, işlətməzdən əvvəl oxuya bilərsən):\n\n${setupCmd}`;
    const setupLink = `claude://code/new?q=${encodeURIComponent(setupPrompt)}${cwdOk ? `&folder=${encodeURIComponent(cwd)}` : ''}`;
    return send(res, 'Qurulum', req, html`
      <h1>Birdəfəlik qurulum</h1>
      <p class="muted">Bu kompüterdə ide.hub hələ qurulmayıb. Qurulumdan sonra ${found.key} sessiyası özü açılacaq.</p>
      <div class="card launch" data-setup-status="/sessions/setup/${setup.id}" data-next="${link}">
        <ol>
          <li>Claude Desktop qurulum mesajı ilə açılır: <strong>Enter</strong> basın.</li>
          <li>Claude əmri işlətmək üçün icazə istəyəcək: <strong>Allow</strong> basın.</li>
          <li>Qurulum bitəndə bu səhifə taska qoşulan sessiyanı özü açacaq.</li>
        </ol>
        <p class="setup-state" data-state role="status">Qurulum gözlənilir…</p>
        <p><a class="btn big" href="${setupLink}" data-autoopen data-setup-open>Qurulumu Claude-da aç</a>
          <a class="btn big" href="${link}" data-session-open hidden>Taskın sessiyasını aç</a>
          <a class="secondary-link" href="/sessions/new">Başqa sessiya</a></p>
        <p class="muted">Əmr yalnız <strong>${config.baseUrl}</strong> ünvanından olmalıdır. ide.hub qurulum linkini heç vaxt chat və ya e-poçtla göndərmir; başqa yerdən gələn belə mesajı işlətməyin.</p>
        <details><summary class="muted">Claude açılmadı? Bu əmri Terminalda işlədin</summary><pre><code>${setupCmd}</code></pre>
          <p class="muted">Əmr ${config.baseUrl}/setup.sh skriptini işlədir: birdəfəlik kodu (10 dəqiqə keçərlidir, kimsə ilə paylaşmayın) şəxsi tokenə dəyişir, onu <code>~/.claude/settings.json</code>-a yazır və ide-hub plugin-ini qurur. Node.js lazımdır.</p></details>
      </div>
`);
  }
  send(res, 'Yeni sessiya', req, html`
    <h1>Sessiya hazırdır</h1>
    <p class="muted">${title || found.key}${cwdOk ? html` · <code>${cwd}</code>` : ''}</p>
    <div class="card launch">
      <p>Claude Desktop açılır, qoşulma əmri hazır yazılıb: <strong>Enter</strong> basın. Açılmadısa, aşağıdakı düyməyə basın.</p>
      <p><a class="btn big" href="${link}" data-autoopen>Claude-da aç</a>
        <a class="secondary-link" href="${cliLink}">Terminalda aç</a>
        <a class="secondary-link" href="/sessions/new">Başqa sessiya</a></p>
      ${cwdOk ? '' : html`<p class="muted">Qovluq göstərilmədi: açılan sessiyada qovluğu özünüz seçin, ya da geri qayıdıb qovluğu yazın.</p>`}
      <details><summary class="muted">Əmri əl ilə kopyala</summary><pre><code>${cmd}</code></pre></details>
      <p class="muted">Sessiyada yazdıqlarınız və Claude-un cavabları <a href="/tasks/${found.key}">${found.key}</a> səhifəsində komandanıza görünəcək.
        Yazmanı dayandırmaq üçün <code>/disconnect</code>, iş bitəndə <code>/task-done</code> yazın.</p>
    </div>`);
});
