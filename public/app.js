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
const setup = document.querySelector('[data-setup-status]');
if (setup) {
  const state = setup.querySelector('[data-state]');
  const timer = setInterval(async () => {
    const st = await fetch(setup.dataset.setupStatus, { cache: 'no-store' }).then(r => r.json()).catch(() => ({}));
    if (st.done) {
      clearInterval(timer);
      localStorage.setItem(SETUP_FLAG, '1');
      state.textContent = 'Qurulum bitdi. Taska qoşulan sessiya açılır — orada Enter basın.';
      state.classList.add('ok');
      window.location.href = setup.dataset.next;
    } else if (st.claimed) {
      state.textContent = 'Qurulur…';
    } else if (st.expired || st.missing) {
      clearInterval(timer);
      state.textContent = 'Qurulum kodunun vaxtı bitdi. Səhifəni yenidən açın.';
      state.classList.add('bad');
    }
  }, 2000);
}
