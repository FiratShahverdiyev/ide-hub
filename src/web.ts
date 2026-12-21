// Browser pages: teams, team context, tasks and their history, personal setup.
import { Router, urlencoded, type Request, type Response, type NextFunction } from 'express';
import { config, isAdmin } from './config.ts';
import { newToken, requireLogin } from './auth.ts';
import { parseJiraLink } from './tasks.ts';
import { newSetupCode } from './setup.ts';
import {
  createContext, createTeam, createToken, hasRecentToken, setupStatus, deleteContext, getContext, getTeamBySlug, isMember, joinTeam, leaveTeam,
  requestJoin, deleteJoinRequest, pendingTeamIds, joinRequests, pendingCounts, approveJoin,
  listTasks, listTeams, revokeToken, sessionMessages, sessionsForTask, setDefaultTeam, solutionsForTask, taskTeamIds,
  teamContexts, teamMembers, updateContext, updateTeam, userTeams, userTokens, getUser, type Team,
} from './db.ts';
import { ago, html, jiraLink, md, page, raw } from './views.ts';

export const webRouter = Router();
webRouter.use(urlencoded({ extended: false, limit: '2mb' }));

const send = (res: Response, title: string, req: Request, body: ReturnType<typeof html>) => {
  const flash = req.session?.flash;
  if (flash) req.session!.flash = undefined;
  res.send(page(title, req.user, body, flash));
};
const flashTo = (req: Request, res: Response, url: string, msg: string) => { req.session!.flash = msg; res.redirect(url); };

function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (req.user && isAdmin(req.user.email)) return next();
  res.status(403).send(page('İcazə yoxdur', req.user, html`<p>Bu əməliyyat yalnız adminlər üçündür.</p>`));
}

// ---------- login ----------
webRouter.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  res.send(page('Giriş', undefined, html`
    <section class="login">
      <h1>ide<span>.hub</span></h1>
      <p>Komandaların AI ilə həll etdiyi taskların ortaq tarixçəsi.</p>
      <a class="btn" href="/auth/google">Google ilə daxil ol</a>
      <p class="muted">Yalnız @${config.allowedDomains.join(', @')} hesabları ilə.</p>
    </section>`));
});

webRouter.use(requireLogin);

// ---------- tasks (home) ----------
webRouter.get('/', (req, res) => {
  const user = req.user!;
  const teams = userTeams(user.id);
  const q = String(req.query.q ?? '').trim();
  const teamSlug = String(req.query.team ?? '');
  const filtered = teamSlug ? teams.filter(t => t.slug === teamSlug) : teams;
  const rows = listTasks(filtered.map(t => t.id), q);

  if (!teams.length) {
    return send(res, 'Tasklar', req, html`
      <h1>Xoş gəldiniz</h1>
      <div class="card empty">
        <p>Hələ heç bir komandada deyilsiniz. Komandaya qoşulun, sonra Claude Code-u qoşun.</p>
        <a class="btn" href="/teams">Komandalara bax</a>
      </div>`);
  }

  send(res, 'Tasklar', req, html`
    <div class="head">
      <h1>Tasklar</h1>
      <form class="search" method="get">
        <select name="team" onchange="this.form.submit()">
          <option value="">Bütün komandalarım</option>
          ${teams.map(t => html`<option value="${t.slug}" ${t.slug === teamSlug ? raw('selected') : ''}>${t.name}</option>`)}
        </select>
        <input name="q" value="${q}" placeholder="Açar, problem və ya söz axtar…">
        <button>Axtar</button>
      </form>
      <a class="btn" href="/sessions/new">+ Yeni sessiya</a>
    </div>
    ${rows.length ? html`
      <table class="tasks">
        <thead><tr><th>Task</th><th>Problem</th><th>Developer</th><th>Komanda</th><th>Son aktivlik</th></tr></thead>
        <tbody>
        ${rows.map(r => html`
          <tr>
            <td><a class="key" href="/tasks/${r.jira_key}">${r.jira_key}</a>
              ${r.has_solution ? html`<span class="tag ok">həll olunub</span>` : html`<span class="tag">davam edir</span>`}</td>
            <td class="problem">${r.problem ?? html`<span class="muted">${r.message_count} mesaj, xülasə yoxdur</span>`}</td>
            <td>${r.developers ?? ''}</td>
            <td><a href="/teams/${r.team_slug}">${r.team_slug}</a></td>
            <td class="muted">${ago(r.last_activity)}</td>
          </tr>`)}
        </tbody>
      </table>` : html`<div class="card empty"><p>${q ? 'Axtarışa uyğun task tapılmadı.' : 'Hələ qeydə alınmış task yoxdur. "+ Yeni sessiya" ilə başlayın, ya da Claude Code-da /connect https://az-naic.atlassian.net/browse/ECIS-2038 yazın.'}</p></div>`}
  `);
});

// ---------- task detail ----------
webRouter.get('/tasks/:key', (req, res) => {
  const user = req.user!;
  const key = req.params.key.toUpperCase();
  const owners = taskTeamIds(key);
  const mine = new Set(userTeams(user.id).map(t => t.id));
  if (owners.length && !owners.some(id => mine.has(id))) {
    return res.status(403).send(page(key, user, html`<p>Bu task üzvü olmadığınız komandaya aiddir.</p>`));
  }
  const sols = solutionsForTask(key, [...mine]);
  const sessions = sessionsForTask(key, [...mine]);
  const jiraUrl = [...sessions].reverse().find(s => s.jira_url)?.jira_url ?? '';

  send(res, key, req, html`
    <div class="head">
      <h1>${key} ${jiraLink(key, jiraUrl)}</h1>
      <span class="muted">${sessions.length} sessiya · ${[...new Set(sessions.map(s => s.user_name))].join(', ')}
        ${jiraUrl ? html`<a class="btn" href="/sessions/new?task=${encodeURIComponent(jiraUrl)}">+ Bu taskda yeni sessiya</a>` : ''}</span>
    </div>

    <h2>Xülasə</h2>
    ${sols.length ? sols.map((s, i) => html`
      <article class="card solution ${i > 0 ? raw('older') : ''}">
        <div class="meta">${s.user_name} · ${ago(s.created_at)}${i > 0 ? ' · köhnə xülasə' : ''}</div>
        <dl>
          <dt>Problem</dt><dd>${md(s.problem)}</dd>
          ${s.root_cause ? html`<dt>Səbəb</dt><dd>${md(s.root_cause)}</dd>` : ''}
          <dt>Həll</dt><dd>${md(s.solution)}</dd>
          ${s.files ? html`<dt>Fayllar</dt><dd><code>${s.files}</code></dd>` : ''}
          ${s.commits ? html`<dt>Commit / MR</dt><dd><code>${s.commits}</code></dd>` : ''}
        </dl>
      </article>`) : html`<div class="card empty"><p>Xülasə hələ yazılmayıb. Developer işi bitirəndə Claude Code-da <code>/task-done</code> yazmalıdır.</p></div>`}

    <h2>Söhbət</h2>
    ${sessions.map(s => html`
      <details class="session" ${s === sessions[sessions.length - 1] ? raw('open') : ''}>
        <summary>
          ${s.title ? html`<strong>${s.title}</strong> · ` : ''}<strong>${s.user_name}</strong> · ${ago(s.started_at)} · ${s.message_count} mesaj
          ${s.branch ? html`· <code>${s.branch}</code>` : ''}
          <span class="muted">${s.client === 'claude-code' ? 'Claude Code' : 'Claude chat'}</span>
        </summary>
        <div class="chat">
          ${sessionMessages(s.id).map(m => html`
            <div class="msg ${m.role}">
              <div class="who">${m.role === 'user' ? s.user_name : 'Claude'} <span class="muted">${ago(m.created_at)}</span></div>
              <div class="body">${md(m.content)}</div>
            </div>`)}
        </div>
      </details>`)}
    ${sessions.length ? '' : html`<p class="muted">Bu task üzrə söhbət qeydə alınmayıb.</p>`}
  `);
});

// ---------- teams ----------
/** Join / cancel / leave button. Admins join at once; everyone else sends a request an admin approves. */
const membershipButton = (t: Team, member: boolean, pending: boolean, admin: boolean, withNote = false) =>
  member ? html`<form method="post" action="/teams/${t.slug}/leave"><button class="secondary">Ayrıl</button></form>`
  : pending ? html`<form method="post" action="/teams/${t.slug}/cancel-request"><span class="tag">təsdiq gözləyir</span> <button class="link">Ləğv et</button></form>`
  : html`<form method="post" action="/teams/${t.slug}/join" class="join">${withNote && !admin ? html`<input name="note" maxlength="300" placeholder="Qeyd (istəyə görə)">` : ''}<button>${admin ? 'Qoşul' : 'Qoşulma sorğusu'}</button></form>`;

webRouter.get('/teams', (req, res) => {
  const user = req.user!;
  const mine = new Set(userTeams(user.id).map(t => t.id));
  const pending = pendingTeamIds(user.id);
  const admin = isAdmin(user.email);
  const counts = admin ? pendingCounts() : new Map<number, number>();
  send(res, 'Komandalar', req, html`
    <h1>Komandalar</h1>
    <div class="grid">
      ${listTeams().map(t => html`
        <div class="card team">
          <h3><a href="/teams/${t.slug}">${t.name}</a></h3>
          <p class="muted">${t.description || 'Təsvir yoxdur.'}</p>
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
  if (!t) res.status(404).send(page('Tapılmadı', req.user, html`<p>Komanda tapılmadı.</p>`));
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
    <div class="head">
      <h1>${t.name}</h1>
      ${membershipButton(t, member, pending, admin, true)}
    </div>
    <p class="muted">${t.description}</p>

    ${member ? html`<p><a href="/?team=${t.slug}">Bu komandanın taskları →</a></p>` : ''}

    <h2>Kontekst sənədləri</h2>
    <p class="muted">Claude Code sessiyası açılanda bu sənədlər Claude-a avtomatik verilir.</p>
    ${docs.length ? docs.map(d => html`
      <details class="card doc">
        <summary><strong>${d.title}</strong> <span class="muted">${d.content.length.toLocaleString()} simvol · ${ago(d.updated_at)}</span>
          ${admin ? html`<a class="edit" href="/teams/${t.slug}/contexts/${d.id}">Redaktə</a>` : ''}</summary>
        <div class="body">${member || admin ? md(d.content) : html`<p class="muted">Məzmunu görmək üçün komandaya qoşulun.</p>`}</div>
      </details>`) : html`<div class="card empty"><p>Kontekst sənədi yoxdur.</p></div>`}
    ${admin ? html`<p><a class="btn" href="/teams/${t.slug}/contexts/new">Sənəd əlavə et</a></p>` : ''}

    ${admin ? html`
      <h2>Komanda ayarları</h2>
      <form method="post" action="/teams/${t.slug}" class="card form">
        <label>Ad <input name="name" value="${t.name}" required></label>
        <label>Təsvir <input name="description" value="${t.description}"></label>
        <button>Yadda saxla</button>
      </form>` : ''}

    ${admin ? html`
      <h2 id="requests">Qoşulma sorğuları</h2>
      ${requests.length ? html`
        <table class="tasks">
          <thead><tr><th>İşçi</th><th>Qeyd</th><th>Tarix</th><th></th></tr></thead>
          <tbody>${requests.map(r => html`<tr>
            <td>${r.name} <span class="muted">${r.email}</span></td>
            <td>${r.note}</td>
            <td class="muted">${ago(r.requested_at)}</td>
            <td><div class="actions">
              <form method="post" action="/teams/${t.slug}/requests/${r.id}/approve"><button>Təsdiqlə</button></form>
              <form method="post" action="/teams/${t.slug}/requests/${r.id}/reject"><button class="secondary">Rədd et</button></form>
            </div></td>
          </tr>`)}</tbody>
        </table>` : html`<p class="muted">Gözləyən sorğu yoxdur.</p>`}` : ''}

    <h2>Üzvlər</h2>
    <ul class="members">
      ${teamMembers(t.id).map(m => html`<li>${m.name} <span class="muted">${m.email}</span>
        ${admin ? html`<form class="inline" method="post" action="/teams/${t.slug}/members/${m.id}/remove"><button class="link danger">Çıxar</button></form>` : ''}</li>`)}
    </ul>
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
  <h1>${t.name}: ${d ? 'sənədi redaktə et' : 'yeni kontekst sənədi'}</h1>
  <form method="post" action="/teams/${t.slug}/contexts${d ? `/${d.id}` : ''}" class="card form wide">
    <label>Başlıq <input name="title" value="${d?.title ?? ''}" required placeholder="Arxitektura, kod qaydaları, CLAUDE.md…"></label>
    <label>Sıra <input name="position" type="number" value="${d?.position ?? 0}"></label>
    <label>Məzmun (Markdown)
      <textarea name="content" rows="24" required placeholder="Layihənin .md faylının məzmununu bura yapışdırın">${d?.content ?? ''}</textarea></label>
    <div class="row">
      <button>Yadda saxla</button>
      <a href="/teams/${t.slug}">Ləğv et</a>
    </div>
  </form>
  ${d ? html`<form method="post" action="/teams/${t.slug}/contexts/${d.id}/delete" onsubmit="return confirm('Sənəd silinsin?')">
    <button class="danger">Sənədi sil</button></form>` : ''}`;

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
  if (!d || d.team_id !== t.id) return res.status(404).send(page('Tapılmadı', req.user, html`<p>Sənəd tapılmadı.</p>`));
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

  send(res, 'Qoşulma', req, html`
    <h1>Claude Code-u qoşmaq</h1>

    <h2>1. Əsas komanda</h2>
    <form method="post" action="/settings/default-team" class="card form inline">
      <select name="team_id">
        ${teams.map(t => html`<option value="${t.id}" ${t.id === user.default_team_id ? raw('selected') : ''}>${t.name}</option>`)}
      </select>
      <button>Yadda saxla</button>
      <span class="muted"><code>/connect</code> sessiyanı bu komandaya yazır.</span>
    </form>
    ${teams.length ? '' : html`<p class="muted">Əvvəlcə <a href="/teams">komandaya qoşulun</a>.</p>`}

    <h2>2. Şəxsi token</h2>
    ${newTok ? html`
      <div class="card token">
        <p><strong>Yeni token.</strong> Onu indi köçürün, sonra yenidən göstərilməyəcək.</p>
        <code class="copy">${newTok}</code>
      </div>` : ''}
    <form method="post" action="/settings/tokens" class="card form inline">
      <input name="label" placeholder="İş laptopu" required maxlength="60">
      <button>Token yarat</button>
    </form>
    ${tokens.length ? html`
      <table class="tasks">
        <thead><tr><th>Ad</th><th>Başlanğıc</th><th>Son istifadə</th><th></th></tr></thead>
        <tbody>${tokens.map(t => html`<tr>
          <td>${t.label}</td><td><code>${t.prefix}…</code></td><td class="muted">${t.last_used_at ? ago(t.last_used_at) : 'heç vaxt'}</td>
          <td><form method="post" action="/settings/tokens/${t.id}/revoke"><button class="link danger">Ləğv et</button></form></td>
        </tr>`)}</tbody>
      </table>` : ''}

    <h2>3. Claude Code-a quraşdırma</h2>
    <p>Tokeni shell profilinizə (<code>~/.zshrc</code> və ya <code>~/.bashrc</code>) əlavə edin:</p>
    <pre><code>export IDE_HUB_URL="${config.baseUrl}"
export IDE_HUB_TOKEN="${tok}"
# istəyə görə: bu repoda başqa komanda üçün işləyirsinizsə
# export IDE_HUB_TEAM="backend"</code></pre>
    <p>Sonra Claude Code-da plugin-i quraşdırın:</p>
    <pre><code>/plugin marketplace add ${config.pluginMarketplace}
/plugin install ide-hub@naic</code></pre>
    <p class="muted">Bundan sonra hər sessiyada komanda konteksti Claude-a verilir. Sessiya özü heç nə yazmır:
      taska qoşulmaq üçün Claude Code-da <code>/connect https://az-naic.atlassian.net/browse/ECIS-2038</code> yazın, ya da burada <a href="/sessions/new">"Yeni sessiya"</a> ilə hazır əmr alın.
      <code>/disconnect</code> yazmanı dayandırır, <code>/task-done</code> problemi və həlli xülasə edib bura yazır.</p>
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
    <p class="muted">Taskı, sessiyanın adını və layihənin kompüterinizdəki qovluğunu yazın. Claude Desktop həmin qovluqda yeni sessiya açacaq, taska qoşulmaq əmri hazır yazılmış olacaq. Qovluq yalnız brauzerinizdə yadda saxlanılır.</p>
    <form method="post" action="/sessions/new" class="card form">
      <label>Komanda <select name="team_id">${teams.map(t => html`<option value="${t.id}" ${t.id === def ? raw('selected') : ''}>${t.name}</option>`)}</select></label>
      <label>Jira task linki <input name="task" type="url" value="${task}" required maxlength="500" placeholder="https://az-naic.atlassian.net/browse/ECIS-2038"></label>
      <label>Sessiyanın adı <input name="title" value="${title}" maxlength="120" placeholder="İşçilər yalnız öz məlumatlarını görsün"></label>
      <label>Layihə qovluğu (bu kompüterdə) <input name="cwd" data-remember="idehub-cwd" maxlength="500" placeholder="/Users/ad/code/hr-api"></label>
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
      <h1>${found.key} ${jiraLink(found.key, found.url)}</h1>
      <div class="card launch" data-setup-status="/sessions/setup/${setup.id}" data-next="${link}">
        <h2>Bu kompüterdə ide.hub bir dəfə qurulmalıdır</h2>
        <ol class="steps">
          <li>Claude Desktop qurulum mesajı ilə açılır: <strong>Enter</strong> basın.</li>
          <li>Claude əmri işlətmək üçün icazə istəyəcək: <strong>Allow</strong> basın.</li>
          <li>Qurulum bitəndə bu səhifə taska qoşulan sessiyanı özü açacaq.</li>
        </ol>
        <p class="setup-state" data-state>Qurulum gözlənilir…</p>
        <p><a class="btn big" href="${setupLink}" data-autoopen data-setup-open>Qurulumu Claude-da aç</a>
          <a class="btn big" href="${link}" data-session-open hidden>Taskın sessiyasını aç</a></p>
        <p class="muted">Əmr yalnız <strong>${config.baseUrl}</strong> ünvanından olmalıdır. ide.hub qurulum linkini heç vaxt chat və ya e-poçtla göndərmir; başqa yerdən gələn belə mesajı işlətməyin.</p>
        <details><summary class="muted">Claude açılmadı? Bu əmri Terminalda işlədin</summary><pre><code class="copy">${setupCmd}</code></pre>
          <p class="muted">Əmr ${config.baseUrl}/setup.sh skriptini işlədir: birdəfəlik kodu (10 dəqiqə keçərlidir, kimsə ilə paylaşmayın) şəxsi tokenə dəyişir, onu <code>~/.claude/settings.json</code>-a yazır və ide-hub plugin-ini qurur. Node.js lazımdır.</p></details>
      </div>
      <p><a href="/sessions/new">← Başqa sessiya</a></p>`);
  }
  send(res, 'Yeni sessiya', req, html`
    <h1>${found.key} ${jiraLink(found.key, found.url)}</h1>
    <div class="card launch">
      <p>Claude Desktop açılır${cwdOk ? html` (<code>${cwd}</code>)` : ''}. Yeni sessiyada <code>${prompt}</code> mesajı hazır yazılmış olacaq: <strong>Enter</strong> basın.</p>
      <p><a class="btn big" href="${link}" data-autoopen>Claude Desktop-da aç</a>
        <a class="secondary-link" href="${cliLink}">Terminalda aç (Claude Code CLI)</a></p>
      ${cwdOk ? '' : html`<p class="muted">Qovluq göstərilmədi: açılan sessiyada qovluğu özünüz seçin, ya da geri qayıdıb qovluğu yazın.</p>`}
      <details><summary class="muted">Açılmadı? Terminalda bu əmri işlədin</summary><pre><code class="copy">${cmd}</code></pre></details>
      <p class="muted">Sessiyada yazdıqlarınız və Claude-un cavabları <a href="/tasks/${found.key}">${found.key}</a> səhifəsində komandanıza görünəcək.
        Yazmanı dayandırmaq üçün <code>/disconnect</code>, iş bitəndə <code>/task-done</code> yazın.</p>
    </div>
    <p><a href="/sessions/new">← Başqa sessiya</a></p>`);
});
