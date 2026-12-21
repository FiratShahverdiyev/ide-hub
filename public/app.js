// Remembers form fields (the local project folder) in this browser only, and opens Claude Code links.
document.querySelectorAll('[data-remember]').forEach(el => {
  const key = el.dataset.remember;
  if (!el.value) el.value = localStorage.getItem(key) || '';
  el.form?.addEventListener('submit', () => localStorage.setItem(key, el.value.trim()));
});
const auto = document.querySelector('a[data-autoopen]');
if (auto) window.location.href = auto.href;
