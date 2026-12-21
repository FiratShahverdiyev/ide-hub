// Remembers form fields (the local project folder) in this browser only, and opens Claude Code links.
document.querySelectorAll('[data-remember]').forEach(el => {
  const key = el.dataset.remember;
  if (!el.value) el.value = localStorage.getItem(key) || '';
  el.form?.addEventListener('submit', () => localStorage.setItem(key, el.value.trim()));
});
const auto = document.querySelector('a[data-autoopen]');
if (auto) window.location.href = auto.href;

// New session: tell the server whether this browser (≈ this computer) already ran the ide.hub setup.
const SETUP_FLAG = 'idehub-setup-done';
document.querySelectorAll('[data-setup-flag]').forEach(el => { el.value = localStorage.getItem(SETUP_FLAG) || ''; });

// Setup page: wait until the setup command reports success, then open the task session.
// One request at a time; the "open session" button also appears, in case the browser blocks the second link.
const setup = document.querySelector('[data-setup-status]');
if (setup) {
  const state = setup.querySelector('[data-state]');
  const poll = async () => {
    const st = await fetch(setup.dataset.setupStatus, { cache: 'no-store' }).then(r => r.json()).catch(() => ({}));
    if (st.done) {
      localStorage.setItem(SETUP_FLAG, '1');
      state.textContent = 'Qurulum bitdi. Taskın sessiyası açılır — orada Enter basın. Açılmasa, aşağıdakı düyməni basın.';
      state.classList.add('ok');
      setup.querySelector('[data-setup-open]')?.setAttribute('hidden', '');
      setup.querySelector('[data-session-open]')?.removeAttribute('hidden');
      window.location.href = setup.dataset.next;
      return;
    }
    if (st.expired || st.missing) {
      state.textContent = 'Qurulum bitmədi və kodun vaxtı keçdi. Claude-da xəta varsa düzəldin, sonra bu səhifəni yenidən açın.';
      state.classList.add('bad');
      return;
    }
    if (st.claimed) state.textContent = 'Qurulur…';
    setTimeout(poll, 2000);
  };
  setTimeout(poll, 2000);
}
