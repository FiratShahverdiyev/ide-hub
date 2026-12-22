// ide.hub: progressive enhancements. Every feature works on the existing server-rendered markup
// and degrades to the plain HTML behaviour when JS is off.
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const typing = el => el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

  // 0. Theme: light / dark switch. Starts from the system setting; a choice is kept in this browser.
  const THEME_KEY = 'idehub-theme';
  const root = document.documentElement;
  const media = matchMedia('(prefers-color-scheme: dark)');
  const stored = () => { try { return localStorage.getItem(THEME_KEY); } catch { return null; } };
  const isDark = () => (root.dataset.theme || (media.matches ? 'dark' : 'light')) === 'dark';
  if (stored()) root.dataset.theme = stored();
  const me = $('.top .me');
  if (me) {
    const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'theme-toggle' });
    const sync = () => {
      const dark = isDark();
      btn.setAttribute('aria-pressed', String(dark));
      btn.setAttribute('aria-label', dark ? 'İşıqlı temaya keç' : 'Qaranlıq temaya keç');
      btn.title = btn.getAttribute('aria-label');
    };
    btn.addEventListener('click', () => {
      const next = isDark() ? 'light' : 'dark';
      root.dataset.theme = next;
      try { localStorage.setItem(THEME_KEY, next); } catch {}
      sync();
    });
    media.addEventListener?.('change', sync);
    me.prepend(btn);
    sync();
  }

  // 1. Remember form fields (the local project folder) in this browser only. [original behaviour]
  const remember = scope => $$('[data-remember]', scope).forEach(el => {
    const key = el.dataset.remember;
    if (!el.value) el.value = localStorage.getItem(key) || '';
    el.form?.addEventListener('submit', () => localStorage.setItem(key, el.value.trim()));
  });
  // Tells the server whether this browser (≈ this computer) already ran the ide.hub setup.
  const SETUP_FLAG = 'idehub-setup-done';
  const setupFlag = scope => $$('[data-setup-flag]', scope).forEach(el => { el.value = localStorage.getItem(SETUP_FLAG) || ''; });
  remember(document);
  setupFlag(document);

  // 2. Open Claude Code links automatically. [original behaviour]
  const auto = $('a[data-autoopen]');
  if (auto) window.location.href = auto.href;

  // Setup page: wait until the setup command reports success, then open the task session.
  // One request at a time; the "open session" button also appears, in case the browser blocks the second link.
  const setup = $('[data-setup-status]');
  if (setup) {
    const state = $('[data-state]', setup);
    const poll = async () => {
      const st = await fetch(setup.dataset.setupStatus, { cache: 'no-store' }).then(r => r.json()).catch(() => ({}));
      if (st.done) {
        localStorage.setItem(SETUP_FLAG, '1');
        state.textContent = 'Qurulum bitdi. Taskın sessiyası açılır, orada Enter basın. Açılmasa, aşağıdakı düyməyə basın.';
        state.classList.add('ok');
        $('[data-setup-open]', setup)?.setAttribute('hidden', '');
        $('[data-session-open]', setup)?.removeAttribute('hidden');
        window.location.href = setup.dataset.next;
        return;
      }
      if (st.expired || st.missing) {
        state.textContent = 'Qurulum bitmədi və kodun vaxtı keçdi. Claude-da xəta varsa düzəldin, sonra yeni sessiyanı yenidən açın.';
        state.classList.add('bad');
        return;
      }
      if (st.claimed) state.textContent = 'Qurulur…';
      setTimeout(poll, 2000);
    };
    setTimeout(poll, 2000);
  }

  // 3. Active navigation item.
  const path = location.pathname.replace(/\/+$/, '') || '/';
  $$('.top nav a[href^="/"]').forEach(a => {
    const href = a.getAttribute('href').replace(/\/+$/, '') || '/';
    const active = href === '/' ? path === '/' || path.startsWith('/tasks') : path === href || path.startsWith(href + '/');
    if (active) a.setAttribute('aria-current', 'page');
  });

  // 4. Confirm destructive forms in a dialog: explicit data-confirm, or any ".../leave" action.
  const make = (tag, props, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };
  const ask = (heading, note, ok, done) => {
    const no = make('button', { type: 'button', className: 'secondary', textContent: 'Ləğv et' });
    const yes = make('button', { type: 'button', className: 'danger', textContent: ok });
    const d = make('dialog', { className: 'sheet' },
      make('div', { className: 'sheet-head' }, make('h2', { id: 'ask-title', textContent: heading })),
      make('div', { className: 'form' }, ...(note ? [make('p', { textContent: note })] : []), make('div', { className: 'actions' }, no, yes)));
    d.setAttribute('aria-labelledby', 'ask-title');
    no.addEventListener('click', () => d.close());
    yes.addEventListener('click', () => { d.close(); done(); });
    d.addEventListener('close', () => d.remove());
    document.body.append(d);
    d.showModal();
  };
  $$('form').forEach(form => {
    const leave = /\/leave$/.test(form.getAttribute('action') || '');
    if (!leave && !form.dataset.confirm) return;
    form.addEventListener('submit', e => {
      e.preventDefault();
      if (leave) ask('Komandadan ayrılırsınız?', 'Bu komandanın taskları siyahınızdan çıxacaq.', 'Ayrıl', () => form.submit());
      else ask(form.dataset.confirm, form.dataset.confirmNote, form.dataset.confirmOk || 'Bəli', () => form.submit());
    });
  });

  // 5. Copy buttons on code blocks and one-click-select tokens.
  const copyText = async (text, btn) => {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const t = Object.assign(document.createElement('textarea'), { value: text });
      document.body.append(t); t.select(); document.execCommand('copy'); t.remove();
    }
    btn.dataset.state = 'done'; btn.textContent = 'Kopyalandı';
    clearTimeout(btn._t);
    btn._t = setTimeout(() => { delete btn.dataset.state; btn.textContent = 'Kopyala'; }, 1600);
  };
  const addCopy = (host, getText) => {
    const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'copy-btn', textContent: 'Kopyala' });
    btn.setAttribute('aria-label', 'Mətni kopyala');
    btn.addEventListener('click', () => copyText(getText(), btn));
    host.append(btn);
  };
  $$('main pre').forEach(pre => { const text = pre.textContent.trim(); addCopy(pre, () => text); });
  $$('main code.copy').forEach(code => {
    const wrap = document.createElement('span');
    wrap.className = 'copyable';
    code.replaceWith(wrap); wrap.append(code);
    addCopy(wrap, () => code.textContent.trim());
  });

  // 6. Whole task row is clickable when it contains a link.
  $$('table.tasks tbody tr').forEach(tr => {
    const link = $('a[href]', tr);
    if (!link) return;
    tr.dataset.href = link.href;
    tr.addEventListener('click', e => {
      if (e.target.closest('a, button, input, select, form') || getSelection().toString()) return;
      if (e.metaKey || e.ctrlKey) window.open(link.href, '_blank'); else location.href = link.href;
    });
  });

  // 7. Keyboard: "/" focuses search, Esc clears it, "C" starts a new session.
  const search = $('.search input[name="q"]');
  if (search) {
    const field = document.createElement('span');
    field.className = 'field';
    search.replaceWith(field); field.append(search);
    search.setAttribute('aria-keyshortcuts', '/');
    search.addEventListener('keydown', e => {
      if (e.key === 'Escape') { if (search.value) { search.value = ''; } else { search.blur(); } }
    });
  }
  const newSession = $('a.btn[href="/sessions/new"]');
  if (newSession) newSession.setAttribute('aria-keyshortcuts', 'C');
  // 8. Sidebar: plain link labels, and a "new session" button above them.
  const goKeys = { t: '/', k: '/teams', q: '/settings' };
  const nav = $('.top nav');
  if (nav) {
    $$('a', nav).forEach(a => {
      const label = a.textContent.replace('↗', '').trim();
      a.textContent = label;
      a.setAttribute('aria-label', label);
    });
  }
  if (nav) {
    const add = Object.assign(document.createElement('a'), { href: '/sessions/new', className: 'new', textContent: 'Yeni sessiya' });
    add.setAttribute('aria-label', 'Yeni sessiya');
    add.setAttribute('aria-keyshortcuts', 'C');
    nav.before(add);
    document.body.classList.add('has-new');
  }
  // The column scrolls inside the frame; focusing it lets Space and the arrow keys scroll straight away.
  const main = $('main');
  if (main && !location.hash) { main.tabIndex = -1; main.focus({ preventScroll: true }); }

  // Task list heading: a greeting, or what the list was narrowed to.
  const params = new URLSearchParams(location.search);
  const query = (params.get('q') || '').trim();
  const filtered = !!(query || params.get('team'));
  const title = $('main > .head:has(> .search) > h1');
  const who = $('.top .me > span')?.textContent.trim().split(/\s+/)[0];
  if (title && (who || filtered)) {
    const count = $$('main table.tasks tbody tr').length;
    const team = $('.search select')?.selectedOptions[0]?.textContent.trim();
    if (!filtered) title.textContent = `Salam, ${who}!`;
    const sub = !filtered ? 'Hansı taska baxırıq?' : query ? `“${query}” üzrə ${count} nəticə` : `${team} komandasında ${count} task`;
    title.append(Object.assign(document.createElement('small'), { textContent: sub }));
  }

  // 9. Status filters in the table header, built from the statuses actually on the page.
  const table = $('main table.tasks');
  const rows = table ? $$('tbody tr', table) : [];
  const statusOf = r => $('.tag', r)?.textContent.trim() || '';
  const statuses = [...new Set(rows.map(statusOf).filter(Boolean))];
  if (statuses.length > 1) {
    let wrap = table.closest('.table-wrap');
    if (!wrap) {
      wrap = Object.assign(document.createElement('div'), { className: 'table-wrap' });
      table.replaceWith(wrap);
      wrap.append(table);
    }
    const strip = Object.assign(document.createElement('div'), { className: 'filters' });
    const bar = document.createElement('div');
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Statusa görə filtr');
    const apply = status => {
      rows.forEach(r => { r.hidden = !!status && statusOf(r) !== status; });
      $$('button', bar).forEach(b => b.setAttribute('aria-pressed', String(b.dataset.status === status)));
      const url = new URL(location.href);
      if (status) url.searchParams.set('status', status); else url.searchParams.delete('status');
      history.replaceState(null, '', url);
    };
    ['', ...statuses].forEach(status => {
      const b = Object.assign(document.createElement('button'), { type: 'button' });
      b.dataset.status = status;
      const label = document.createElement('span');
      label.textContent = status || 'Hamısı';
      const n = document.createElement('b');
      n.textContent = status ? rows.filter(r => statusOf(r) === status).length : rows.length;
      b.append(label, n);
      b.addEventListener('click', () => apply(status));
      bar.append(b);
    });
    // Cards or rows. Long lists start as rows; a choice is kept in this browser.
    const views = Object.assign(document.createElement('div'), { className: 'views' });
    views.setAttribute('role', 'group');
    views.setAttribute('aria-label', 'Görünüş');
    const setView = view => {
      wrap.dataset.view = view;
      $$('button', views).forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
    };
    [['cards', 'Kartlar'], ['list', 'Siyahı']].forEach(([view, label]) => {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: label, title: label });
      b.dataset.view = view;
      b.addEventListener('click', () => { setView(view); try { localStorage.setItem('idehub-view', view); } catch {} });
      views.append(b);
    });
    let savedView = null;
    try { savedView = localStorage.getItem('idehub-view'); } catch {}
    setView(savedView === 'cards' || savedView === 'list' ? savedView : rows.length > 12 ? 'list' : 'cards');
    strip.append(bar, views);
    wrap.prepend(strip);
    const initial = new URLSearchParams(location.search).get('status') || '';
    apply(statuses.includes(initial) ? initial : '');
  }

  // 10. Choosing a team filters at once. The search box looks like one field, so a click anywhere in it focuses the input.
  $('.search select')?.addEventListener('change', e => e.target.form.requestSubmit());
  search?.closest('.search').addEventListener('click', e => {
    if (!e.target.closest('input, select, button')) search.focus();
  });

  // Side panel, on every page: unfinished tasks (active session, or no summary yet).
  // Always read from the unfiltered list. The last result is kept for this tab, so the panel does not blink between pages.
  const SIDE_KEY = 'idehub-side';
  const readOpen = source => $$('table.tasks tbody tr', source).filter(r => $('.tag.live, .tag.warn', r) && $('.problem a', r)).map(r => ({
    href: $('.problem a', r).getAttribute('href'),
    title: $('.problem a', r).textContent.trim(),
    status: $('.tag', r).textContent.trim(),
    live: $('.tag', r).classList.contains('live'),
    when: r.cells[r.cells.length - 1].textContent.trim(),
  }));
  const el = (tag, className, textContent) => Object.assign(document.createElement(tag), { className, textContent });
  const renderSide = items => {
    const aside = el('aside', 'side', '');
    aside.setAttribute('aria-labelledby', 'side-title');
    const heading = el('h2', '', 'Davam edənlər');
    heading.id = 'side-title';
    aside.append(heading, el('p', '', items.length ? 'Sessiyası açıq olan və ya xülasəsi yazılmamış tasklar.' : 'Açıq sessiya və ya xülasə gözləyən task yoxdur.'));
    const list = el('ul', '', '');
    items.forEach(item => {
      const a = el('a', '', item.title);
      a.href = item.href;
      if (item.href === path) a.setAttribute('aria-current', 'page');
      const row = el('span', 'row', '');
      row.append(el('span', item.live ? 'tag live' : 'tag warn', item.status), el('span', '', item.when));
      a.append(row);
      const li = el('li', '', '');
      li.append(a);
      list.append(li);
    });
    if (items.length) aside.append(list);
    const old = $('body > .side');
    if (old) old.replaceWith(aside); else document.body.append(aside);
  };
  const buildSide = async () => {
    let shown = null;
    try { shown = sessionStorage.getItem(SIDE_KEY); } catch {}
    if (shown) renderSide(JSON.parse(shown));
    let source = document;
    if (path !== '/' || filtered) {
      const res = await fetch('/', { credentials: 'same-origin' });
      if (!res.ok || res.redirected) return;
      source = new DOMParser().parseFromString(await res.text(), 'text/html');
    }
    const fresh = JSON.stringify(readOpen(source));
    if (fresh === shown) return;
    renderSide(JSON.parse(fresh));
    try { sessionStorage.setItem(SIDE_KEY, fresh); } catch {}
  };
  if (me) buildSide().catch(() => {});
  else { try { sessionStorage.removeItem(SIDE_KEY); } catch {} }

  // 11. "New session" opens as a dialog over the current page. The form is read from /sessions/new, so the
  // server stays the only source of its fields. Without JS, or if that fails, the link opens the page.
  const NEW_URL = '/sessions/new';
  let dialog = null;
  let loading = false;
  const buildDialog = async () => {
    const res = await fetch(NEW_URL, { credentials: 'same-origin' });
    if (!res.ok || res.redirected) throw new Error('unavailable');
    const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
    const form = $('main form[method="post"]', doc);
    if (!form) throw new Error('no form');
    if (!form.getAttribute('action')) form.setAttribute('action', NEW_URL);
    form.classList.remove('card');
    const d = Object.assign(document.createElement('dialog'), { className: 'sheet' });
    d.setAttribute('aria-labelledby', 'sheet-title');
    const top = Object.assign(document.createElement('div'), { className: 'sheet-head' });
    const title = Object.assign(document.createElement('h2'), { id: 'sheet-title', textContent: $('main h1', doc)?.textContent || 'Yeni sessiya' });
    const close = Object.assign(document.createElement('button'), { type: 'button', className: 'sheet-close', textContent: 'Bağla' });
    close.addEventListener('click', () => d.close());
    top.append(title, close);
    d.append(top, document.adoptNode(form));
    // Close on a press that starts on the backdrop, not when a text selection ends there.
    d.addEventListener('mousedown', e => {
      if (e.target !== d) return;
      const b = d.getBoundingClientRect();
      if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) d.close();
    });
    document.body.append(d);
    remember(d);
    setupFlag(d);
    return d;
  };
  const openNew = async () => {
    // The setup and "session ready" pages share this address but have no form, so they get the dialog too.
    const field = path === NEW_URL && $('main form input');
    if (field) { field.focus(); return; }
    if (loading || dialog?.open) return;
    loading = true;
    try {
      dialog = dialog || await buildDialog();
      dialog.showModal();
      $('input, select, textarea', dialog)?.focus();
    } catch { location.href = NEW_URL; }
    finally { loading = false; }
  };
  if (window.HTMLDialogElement) {
    document.addEventListener('click', e => {
      const a = e.target.closest(`a[href="${NEW_URL}"]`);
      if (!a || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      openNew();
    });
  }

  let gPressed = 0;
  document.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey || $('dialog[open]') || typing(document.activeElement)) return;
    const key = e.key.toLowerCase();
    if (gPressed && Date.now() - gPressed < 1200 && goKeys[key]) { e.preventDefault(); gPressed = 0; location.href = goKeys[key]; return; }
    gPressed = key === 'g' ? Date.now() : 0;
    if (e.key === '/' && search) { e.preventDefault(); search.focus(); search.select(); }
    else if (key === 'c') { e.preventDefault(); openNew(); }
  });
})();
