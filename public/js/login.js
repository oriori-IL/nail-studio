'use strict';
document.querySelector('[data-login]').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget, err = f.querySelector('[data-error]'), btn = f.querySelector('button');
  if (!f.password.value) { err.textContent = 'יש להזין סיסמה.'; err.hidden = false; return; }
  btn.disabled = true;
  try {
    const r = await fetch('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: f.password.value }) });
    if (r.ok) { location.href = '/admin'; return; }
    const d = await r.json().catch(() => ({}));
    err.textContent = d.error || 'ההתחברות נכשלה.'; err.hidden = false;
    f.password.select();
  } catch { err.textContent = 'אין חיבור לשרת. אפשר לנסות שוב.'; err.hidden = false; }
  finally { btn.disabled = false; }
});
