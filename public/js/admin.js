'use strict';
(() => {
  // ================= helpers =================
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const view = $('[data-view]');
  const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
  const STATUS = { pending: 'ממתין לאישור', confirmed: 'מאושר', cancelled: 'בוטל', completed: 'הושלם', no_show: 'לא הגיעה' };
  const fmtDate = (d, o = { weekday: 'long', day: 'numeric', month: 'long' }) => new Intl.DateTimeFormat('he-IL', { ...o, timeZone: 'UTC' }).format(new Date(d + 'T00:00:00Z'));
  const shortDate = (d) => fmtDate(d, { weekday: 'short', day: 'numeric', month: 'numeric' });
  const money = (n) => '₪' + Number(n || 0).toLocaleString('he-IL');
  const phoneFmt = (p) => (p && p.length === 10 ? `${p.slice(0, 3)}-${p.slice(3)}` : p || '');
  const waTo = (phone, text) => `https://wa.me/972${String(phone).replace(/^0/, '')}${text ? '?text=' + encodeURIComponent(text) : ''}`;
  const todayStr = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  let settings = null;
  let servicesCache = null;

  async function api(url, opts = {}) {
    const isForm = opts.body instanceof FormData;
    const res = await fetch('/api/admin' + url, {
      ...opts,
      headers: isForm ? {} : { 'Content-Type': 'application/json' },
      body: opts.body && !isForm ? JSON.stringify(opts.body) : opts.body,
    });
    if (res.status === 401) { location.href = '/admin/login'; throw new Error('נדרשת התחברות'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || 'משהו השתבש.'), { status: res.status, code: data.code });
    return data;
  }

  let toastTimer;
  function toast(msg, isError) {
    const t = $('[data-toast]');
    t.textContent = msg; t.classList.toggle('err', !!isError); t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
  }

  // ---------- modal ----------
  const dlg = $('[data-modal]');
  let modalSubmit = null;
  function modal({ title, body, actions = [], onSubmit, wide }) {
    $('[data-modal-title]').textContent = title;
    $('[data-modal-body]').innerHTML = body;
    $('[data-modal-error]').hidden = true;
    dlg.classList.toggle('wide', !!wide);
    const foot = $('[data-modal-foot]');
    foot.innerHTML = actions.map((a, i) => `<button type="${a.submit ? 'submit' : 'button'}" class="btn ${a.cls || 'btn-line'}" data-act="${i}">${esc(a.label)}</button>`).join('');
    actions.forEach((a, i) => { if (!a.submit) foot.querySelector(`[data-act="${i}"]`).onclick = () => (a.onClick ? a.onClick() : closeModal()); });
    modalSubmit = onSubmit || null;
    if (!dlg.open) dlg.showModal();
    const first = $('[data-modal-body] input:not([type=hidden]), [data-modal-body] select, [data-modal-body] textarea');
    if (first && window.innerWidth > 700) first.focus();
    return $('[data-modal-body]');
  }
  function closeModal() { if (dlg.open) dlg.close(); }
  function modalError(msg) { const e = $('[data-modal-error]'); e.textContent = msg; e.hidden = !msg; }
  $('[data-modal-close]').onclick = closeModal;
  dlg.addEventListener('click', (e) => { if (e.target === dlg) closeModal(); });
  $('[data-modal-form]').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!modalSubmit) return closeModal();
    const btn = e.submitter; if (btn) btn.disabled = true;
    try { await modalSubmit(new FormData(e.target)); }
    catch (err) { modalError(err.message); }
    finally { if (btn) btn.disabled = false; }
  });
  function confirmBox(title, text, label = 'אישור', cls = 'btn-ink') {
    return new Promise((resolve) => {
      modal({ title, body: `<p>${esc(text)}</p>`, actions: [
        { label: 'חזרה', onClick: () => { closeModal(); resolve(false); } },
        { label, cls, submit: true },
      ], onSubmit: async () => { closeModal(); resolve(true); } });
      dlg.addEventListener('close', () => resolve(false), { once: true });
    });
  }

  // ================= router =================
  const routes = { overview, bookings, customers, services, gallery, availability, testimonials, settings: settingsView };
  async function route() {
    const name = (location.hash || '#overview').slice(1).split('?')[0];
    const fn = routes[name] || overview;
    $$('[data-nav] a').forEach((a) => a.toggleAttribute('aria-current', a.getAttribute('href') === '#' + (routes[name] ? name : 'overview')));
    view.innerHTML = '<div class="loading-line"></div>';
    try { await fn(); } catch (err) { view.innerHTML = `<p class="form-error">${esc(err.message)}</p>`; }
    refreshPending();
  }
  window.addEventListener('hashchange', () => { route(); window.scrollTo(0, 0); });
  async function refreshPending() {
    try {
      const { bookings: b } = await api('/bookings?scope=upcoming&status=pending');
      const pill = $('[data-pending-count]');
      pill.textContent = b.length; pill.hidden = !b.length;
    } catch { /* ignore */ }
  }
  async function getServices(force) { if (!servicesCache || force) servicesCache = await api('/services'); return servicesCache; }

  // ================= booking rows (shared) =================
  function bookingRow(b, { showDate } = {}) {
    const actions = [];
    if (b.status === 'pending') actions.push(`<button class="mini ok" data-b-act="confirmed">אישור</button>`);
    if (['pending', 'confirmed'].includes(b.status)) actions.push(`<button class="mini" data-b-act="cancelled">ביטול</button>`);
    return `<article class="brow st-${b.status}" data-id="${b.id}">
      <div class="brow-time"><strong>${b.time}</strong><span>${b.end}</span>${showDate ? `<em>${esc(shortDate(b.date))}</em>` : ''}</div>
      <div class="brow-main">
        <div class="brow-name">${esc(b.customer_name)} <span class="badge b-${b.status}">${STATUS[b.status]}</span>${b.source === 'online' ? '<span class="src">מהאתר</span>' : ''}</div>
        <div class="brow-sub">${esc(b.service_name)} · ${money(b.price)} · <a href="tel:${esc(b.phone)}" dir="ltr">${esc(phoneFmt(b.phone))}</a></div>
        ${b.notes ? `<div class="brow-notes">${esc(b.notes)}</div>` : ''}
      </div>
      <div class="brow-acts">${actions.join('')}<button class="mini" data-b-open>פרטים</button></div>
    </article>`;
  }
  function bindBookingRows(root, list, reload) {
    root.addEventListener('click', async (e) => {
      const row = e.target.closest('.brow'); if (!row) return;
      const b = list().find((x) => x.id === Number(row.dataset.id)); if (!b) return;
      const act = e.target.closest('[data-b-act]');
      if (act) {
        const st = act.dataset.bAct;
        if (st === 'cancelled' && !(await confirmBox('ביטול תור', `לבטל את התור של ${b.customer_name} ב${fmtDate(b.date)} בשעה ${b.time}? השעה תתפנה להזמנות חדשות.`, 'ביטול התור', 'btn-danger'))) return;
        try { await api(`/bookings/${b.id}`, { method: 'PATCH', body: { status: st } }); toast(st === 'confirmed' ? 'התור אושר' : 'התור בוטל'); reload(); }
        catch (err) { toast(err.message, true); }
        return;
      }
      if (e.target.closest('[data-b-open]') || e.target.closest('.brow-main')) {
        if (e.target.closest('a')) return;
        openBooking(b, reload);
      }
    });
  }

  function statusMsg(b) {
    return `היי ${b.customer_name}, התור שלך ל${b.service_name} ב${fmtDate(b.date)} בשעה ${b.time} ${b.status === 'cancelled' ? 'בוטל' : 'מאושר'}. ${settings?.business_name || ''}`;
  }

  async function openBooking(b, reload) {
    await ensureSettings();
    const statusBtns = Object.entries(STATUS).map(([k, v]) => `<button type="button" class="chip" aria-pressed="${k === b.status}" data-st="${k}">${v}</button>`).join('');
    const body = modal({
      title: `${b.customer_name}`, wide: true,
      body: `
        <div class="detail-top">
          <div><span class="muted">מועד</span><strong>${esc(fmtDate(b.date))}, ${b.time}–${b.end}</strong></div>
          <div><span class="muted">טיפול</span><strong>${esc(b.service_name)}</strong></div>
          <div><span class="muted">מספר הזמנה</span><strong dir="ltr">${esc(b.ref)}</strong></div>
          <div><span class="muted">נוצר</span><strong>${b.source === 'online' ? 'מהאתר' : 'ידנית'}, ${esc(b.created_at.slice(0, 10).split('-').reverse().join('.'))}</strong></div>
        </div>
        <div class="chips-row" data-statuses>${statusBtns}</div>
        <div class="quick-links">
          <a class="btn btn-line sm" href="${waTo(b.phone, statusMsg(b))}" target="_blank" rel="noopener">שליחת ${b.status === 'cancelled' ? 'הודעת ביטול' : 'אישור'} ב-WhatsApp</a>
          <a class="btn btn-line sm" href="tel:${esc(b.phone)}">התקשרות</a>
          <button type="button" class="btn btn-line sm" data-history>היסטוריית לקוחה</button>
        </div>
        <h3 class="sub">שינוי מועד</h3>
        <div class="grid3">
          <label class="field"><span>תאריך</span><input type="date" name="r_date" value="${b.date}"></label>
          <label class="field"><span>משך (דק׳)</span><input type="number" name="r_duration" min="5" step="5" value="${b.duration_min}"></label>
          <label class="field"><span>שעה</span><input type="time" name="r_time" step="300" value="${b.time}"></label>
        </div>
        <div class="free-times" data-free></div>
        <label class="check"><input type="checkbox" name="r_force"> לקבוע גם מחוץ לשעות הפעילות או בזמן חסום</label>
        <button type="button" class="btn btn-ink sm" data-resched>שמירת המועד החדש</button>
        <h3 class="sub">פרטים</h3>
        <div class="grid2">
          <label class="field"><span>שם</span><input name="customer_name" value="${esc(b.customer_name)}" maxlength="60"></label>
          <label class="field"><span>טלפון</span><input name="phone" value="${esc(phoneFmt(b.phone))}" dir="ltr" maxlength="20"></label>
          <label class="field"><span>מחיר (₪)</span><input name="price" type="number" min="0" value="${b.price}"></label>
          <label class="field span2"><span>הערות</span><textarea name="notes" rows="2" maxlength="500">${esc(b.notes)}</textarea></label>
        </div>`,
      actions: [{ label: 'סגירה' }, { label: 'שמירת פרטים', cls: 'btn-ink', submit: true }],
      onSubmit: async (fd) => {
        await api(`/bookings/${b.id}`, { method: 'PATCH', body: { customer_name: fd.get('customer_name'), phone: fd.get('phone'), price: fd.get('price'), notes: fd.get('notes') } });
        toast('הפרטים נשמרו'); closeModal(); reload();
      },
    });
    body.querySelector('[data-statuses]').onclick = async (e) => {
      const c = e.target.closest('[data-st]'); if (!c || c.dataset.st === b.status) return;
      try {
        const upd = await api(`/bookings/${b.id}`, { method: 'PATCH', body: { status: c.dataset.st } });
        toast(`הסטטוס עודכן: ${STATUS[upd.status]}`); closeModal(); reload();
      } catch (err) { modalError(err.message); }
    };
    body.querySelector('[data-history]').onclick = () => openCustomer(b.phone);
    const loadFree = async () => {
      const d = body.querySelector('[name=r_date]').value, dur = body.querySelector('[name=r_duration]').value;
      const box = body.querySelector('[data-free]');
      if (!d) { box.innerHTML = ''; return; }
      try {
        const r = await api(`/availability?date=${d}&duration_min=${dur}&ignore=${b.id}&service_id=${b.service_id || ''}`);
        box.innerHTML = r.open
          ? (r.times.length ? `<span class="muted">שעות פנויות:</span> ${r.times.map((t) => `<button type="button" class="tchip" data-t="${t}">${t}</button>`).join('')}` : '<span class="muted">אין שעות פנויות ביום הזה במשך הזה.</span>')
          : '<span class="muted">הסטודיו סגור או חסום ביום הזה.</span>';
      } catch (err) { box.textContent = err.message; }
    };
    body.querySelector('[data-free]').onclick = (e) => { const t = e.target.closest('[data-t]'); if (t) body.querySelector('[name=r_time]').value = t.dataset.t; };
    body.querySelector('[name=r_date]').onchange = loadFree;
    body.querySelector('[name=r_duration]').onchange = loadFree;
    loadFree();
    body.querySelector('[data-resched]').onclick = async () => {
      modalError('');
      try {
        await api(`/bookings/${b.id}`, { method: 'PATCH', body: { date: body.querySelector('[name=r_date]').value, time: body.querySelector('[name=r_time]').value, duration_min: body.querySelector('[name=r_duration]').value, force: body.querySelector('[name=r_force]').checked } });
        toast('המועד עודכן'); closeModal(); reload();
      } catch (err) { modalError(err.message); }
    };
  }

  async function newBooking(reload, preset = {}) {
    const svcs = await getServices();
    const body = modal({
      title: 'תור חדש', wide: true,
      body: `
        <div class="grid2">
          <label class="field span2"><span>טיפול</span><select name="service_id" required>${svcs.map((s) => `<option value="${s.id}" data-d="${s.duration_min}" data-p="${s.price}">${esc(s.name)} (${s.duration_min} דק׳, ${money(s.price)})${s.active ? '' : ' - מוסתר באתר'}</option>`).join('')}</select></label>
          <label class="field"><span>תאריך</span><input type="date" name="date" required value="${preset.date || todayStr()}"></label>
          <label class="field"><span>שעה</span><input type="time" name="time" step="300" required></label>
          <div class="free-times span2" data-free></div>
          <label class="field"><span>משך (דק׳)</span><input type="number" name="duration_min" min="5" step="5"></label>
          <label class="field"><span>מחיר (₪)</span><input type="number" name="price" min="0"></label>
          <label class="field"><span>שם הלקוחה</span><input name="customer_name" required maxlength="60" value="${esc(preset.name || '')}"></label>
          <label class="field"><span>טלפון</span><input name="phone" required dir="ltr" maxlength="20" value="${esc(preset.phone ? phoneFmt(preset.phone) : '')}"></label>
          <label class="field span2"><span>הערות</span><textarea name="notes" rows="2" maxlength="500"></textarea></label>
        </div>
        <label class="check"><input type="checkbox" name="force"> לקבוע גם מחוץ לשעות הפעילות או בזמן חסום</label>`,
      actions: [{ label: 'ביטול' }, { label: 'קביעת התור', cls: 'btn-ink', submit: true }],
      onSubmit: async (fd) => {
        const o = Object.fromEntries(fd); o.force = fd.get('force') === 'on';
        const b = await api('/bookings', { method: 'POST', body: o });
        toast(`התור נקבע ל${fmtDate(b.date)} ב-${b.time}`); closeModal(); reload();
      },
    });
    const sel = body.querySelector('[name=service_id]');
    const syncSvc = () => { const o = sel.selectedOptions[0]; body.querySelector('[name=duration_min]').value = o.dataset.d; body.querySelector('[name=price]').value = o.dataset.p; loadFree(); };
    const loadFree = async () => {
      const d = body.querySelector('[name=date]').value, box = body.querySelector('[data-free]');
      if (!d) return;
      try {
        const r = await api(`/availability?date=${d}&service_id=${sel.value}&duration_min=${body.querySelector('[name=duration_min]').value}`);
        box.innerHTML = r.open ? (r.times.length ? `<span class="muted">שעות פנויות:</span> ${r.times.map((t) => `<button type="button" class="tchip" data-t="${t}">${t}</button>`).join('')}` : '<span class="muted">אין שעות פנויות ביום הזה.</span>') : '<span class="muted">הסטודיו סגור או חסום ביום הזה.</span>';
      } catch (err) { box.textContent = err.message; }
    };
    body.querySelector('[data-free]').onclick = (e) => {
      const t = e.target.closest('[data-t]'); if (!t) return;
      body.querySelector('[name=time]').value = t.dataset.t;
      $$('.tchip', body).forEach((x) => x.classList.toggle('on', x === t));
    };
    sel.onchange = syncSvc;
    body.querySelector('[name=date]').onchange = loadFree;
    body.querySelector('[name=duration_min]').onchange = loadFree;
    syncSvc();
  }

  // ================= overview =================
  async function overview() {
    const [st, up] = await Promise.all([api('/stats'), api('/bookings?scope=upcoming&status=active')]);
    const todays = up.bookings.filter((b) => b.date === up.today);
    const pending = up.bookings.filter((b) => b.status === 'pending');
    const nextUp = up.bookings.filter((b) => b.date !== up.today).slice(0, 6);
    const maxWd = Math.max(1, ...st.byWeekday.map((x) => x.n));
    const wd = DAYS.map((d, i) => ({ d, n: st.byWeekday.find((x) => x.wd === i)?.n || 0 }));
    const maxSvc = Math.max(1, ...st.topServices.map((x) => x.n));
    const delta = st.prevMonth.revenue ? Math.round(((st.month.revenue - st.prevMonth.revenue) / st.prevMonth.revenue) * 100) : null;
    view.innerHTML = `
      <header class="vhead"><div><h1>${esc(fmtDate(st.today))}</h1><p class="muted">${todays.length ? `${todays.length} תורים היום` : 'אין תורים היום'}${pending.length ? `, ${pending.length} ממתינים לאישור` : ''}</p></div>
        <button class="btn btn-ink" data-new>תור חדש</button></header>
      <section class="kpis">
        <div class="kpi"><span>הכנסה צפויה החודש</span><strong>${money(st.month.revenue)}</strong><em>${delta === null ? 'אין נתונים לחודש הקודם' : `${delta >= 0 ? '+' : ''}${delta}% מהחודש הקודם`}</em></div>
        <div class="kpi"><span>תורים החודש</span><strong>${st.month.n}</strong><em>${st.prevMonth.n} בחודש הקודם</em></div>
        <div class="kpi"><span>השבוע הקרוב</span><strong>${st.weekCount}</strong><em>תורים פעילים בשבעת הימים הקרובים</em></div>
        <div class="kpi"><span>לקוחות</span><strong>${st.customers}</strong><em>${st.newCustomersMonth} חדשות החודש</em></div>
      </section>
      ${pending.length ? `<section class="card"><h2>ממתינים לאישור</h2><div data-list="pending">${pending.map((b) => bookingRow(b, { showDate: true })).join('')}</div></section>` : ''}
      <div class="two-col">
        <section class="card"><h2>היום</h2><div data-list="today">${todays.length ? todays.map((b) => bookingRow(b)).join('') : '<p class="empty">אין תורים היום. אפשר להוסיף תור ידנית בכפתור "תור חדש".</p>'}</div></section>
        <section class="card"><h2>הבאים בתור</h2><div data-list="next">${nextUp.length ? nextUp.map((b) => bookingRow(b, { showDate: true })).join('') : '<p class="empty">אין תורים עתידיים עדיין.</p>'}</div>
          <a class="link-quiet" href="#bookings">לכל התורים</a></section>
      </div>
      <div class="two-col">
        <section class="card"><h2>טיפולים פופולריים</h2><p class="muted small">90 הימים האחרונים</p>
          ${st.topServices.length ? `<ul class="bars">${st.topServices.map((s) => `<li><span>${esc(s.name)}</span><div class="bar"><i style="width:${(s.n / maxSvc) * 100}%"></i></div><b>${s.n}</b></li>`).join('')}</ul>` : '<p class="empty">עוד אין נתונים.</p>'}</section>
        <section class="card"><h2>עומס לפי יום בשבוע</h2><p class="muted small">90 הימים האחרונים. ביטולים: ${st.cancelRate}%. הזמנות מהאתר: ${st.online.total ? Math.round((st.online.online / st.online.total) * 100) : 0}%</p>
          <div class="cols">${wd.map((x) => `<div class="colbar"><div class="colfill" style="height:${(x.n / maxWd) * 100}%"><b>${x.n || ''}</b></div><span>${'אבגדהוש'[DAYS.indexOf(x.d)]}׳</span></div>`).join('')}</div></section>
      </div>`;
    const all = [...up.bookings];
    $$('[data-list]', view).forEach((el) => bindBookingRows(el, () => all, overview));
    $('[data-new]', view).onclick = () => newBooking(overview);
  }

  // ================= bookings =================
  const bState = { scope: 'upcoming', status: 'active', q: '', from: '', to: '' };
  async function bookings() {
    view.innerHTML = `
      <header class="vhead"><div><h1>תורים</h1></div><button class="btn btn-ink" data-new>תור חדש</button></header>
      <div class="toolbar">
        <div class="seg" data-scope>
          <button data-v="upcoming">קרובים</button><button data-v="past">עברו</button><button data-v="all">הכול</button>
        </div>
        <select data-status aria-label="סטטוס">
          <option value="active">פעילים</option><option value="">כל הסטטוסים</option>
          ${Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}
        </select>
        <input type="date" data-from aria-label="מתאריך"> <input type="date" data-to aria-label="עד תאריך">
        <input type="search" data-q placeholder="חיפוש שם, טלפון או מספר הזמנה" aria-label="חיפוש">
      </div>
      <div data-blist></div>`;
    const scopeEl = $('[data-scope]', view), statusEl = $('[data-status]', view), q = $('[data-q]', view), from = $('[data-from]', view), to = $('[data-to]', view);
    statusEl.value = bState.status; q.value = bState.q; from.value = bState.from; to.value = bState.to;
    const syncSeg = () => $$('button', scopeEl).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === bState.scope)));
    syncSeg();
    let list = [];
    const load = async () => {
      const p = new URLSearchParams({ scope: bState.scope === 'all' ? '' : bState.scope, status: bState.status, q: bState.q, from: bState.from, to: bState.to });
      const r = await api('/bookings?' + p);
      list = r.bookings;
      const box = $('[data-blist]', view);
      if (!list.length) { box.innerHTML = '<p class="empty card">לא נמצאו תורים בסינון הזה.</p>'; return; }
      const groups = {};
      list.forEach((b) => (groups[b.date] ||= []).push(b));
      box.innerHTML = Object.entries(groups).map(([d, arr]) => `<section class="day-group"><h2>${esc(fmtDate(d))}${d === r.today ? ' <span class="badge b-today">היום</span>' : ''}<span class="muted small"> ${arr.length} תורים</span></h2>${arr.map((b) => bookingRow(b)).join('')}</section>`).join('');
    };
    bindBookingRows($('[data-blist]', view), () => list, load);
    scopeEl.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; bState.scope = b.dataset.v; syncSeg(); load(); };
    statusEl.onchange = () => { bState.status = statusEl.value; load(); };
    from.onchange = () => { bState.from = from.value; load(); };
    to.onchange = () => { bState.to = to.value; load(); };
    let t; q.oninput = () => { clearTimeout(t); t = setTimeout(() => { bState.q = q.value.trim(); load(); }, 250); };
    $('[data-new]', view).onclick = () => newBooking(load);
    await load();
  }

  // ================= customers =================
  async function customers() {
    const rows = await api('/customers');
    view.innerHTML = `
      <header class="vhead"><div><h1>לקוחות</h1><p class="muted">${rows.length} לקוחות, לפי מספר טלפון</p></div></header>
      <div class="toolbar"><input type="search" data-q placeholder="חיפוש לפי שם או טלפון" aria-label="חיפוש"></div>
      <div class="table-wrap"><table class="tbl">
        <thead><tr><th>שם</th><th>טלפון</th><th>תורים</th><th>ביטולים</th><th>סה״כ שולם</th><th>תור אחרון</th><th></th></tr></thead>
        <tbody data-rows></tbody></table></div>`;
    const tbody = $('[data-rows]', view);
    const render = (f = '') => {
      const fl = f.replace(/[\s-]/g, '');
      const shown = rows.filter((r) => !f || (r.name || '').includes(f) || r.phone.includes(fl));
      tbody.innerHTML = shown.length ? shown.map((r) => `<tr data-phone="${esc(r.phone)}">
        <td><strong>${esc(r.name)}</strong></td><td dir="ltr" class="ltr">${esc(phoneFmt(r.phone))}</td><td>${r.total}</td><td>${r.cancelled}</td><td>${money(r.spent)}</td><td>${esc(shortDate(r.last_date))}</td>
        <td class="acts"><a class="mini" href="${waTo(r.phone)}" target="_blank" rel="noopener">WhatsApp</a><button class="mini" data-open>היסטוריה</button></td></tr>`).join('')
        : '<tr><td colspan="7" class="empty">אין לקוחות שתואמות לחיפוש.</td></tr>';
    };
    render();
    $('[data-q]', view).oninput = (e) => render(e.target.value.trim());
    tbody.onclick = (e) => { const tr = e.target.closest('tr[data-phone]'); if (tr && e.target.closest('[data-open]')) openCustomer(tr.dataset.phone); };
  }
  async function openCustomer(phone) {
    const list = await api('/customers/' + encodeURIComponent(phone));
    const name = list[0]?.customer_name || phone;
    const spent = list.filter((b) => b.status === 'completed').reduce((a, b) => a + b.price, 0);
    modal({
      title: name, wide: true,
      body: `<p class="muted"><a href="tel:${esc(phone)}" dir="ltr">${esc(phoneFmt(phone))}</a> · ${list.length} תורים · ${money(spent)} בטיפולים שהושלמו</p>
        <div class="table-wrap"><table class="tbl"><thead><tr><th>תאריך</th><th>שעה</th><th>טיפול</th><th>מחיר</th><th>סטטוס</th><th>הערות</th></tr></thead><tbody>
        ${list.map((b) => `<tr><td>${esc(shortDate(b.date))}</td><td>${b.time}</td><td>${esc(b.service_name)}</td><td>${money(b.price)}</td><td><span class="badge b-${b.status}">${STATUS[b.status]}</span></td><td>${esc(b.notes)}</td></tr>`).join('')}
        </tbody></table></div>`,
      actions: [{ label: 'סגירה' }, { label: 'תור חדש ללקוחה', cls: 'btn-ink', onClick: () => newBooking(() => route(), { name, phone }) }],
    });
  }

  // ================= services =================
  async function services() {
    const list = await getServices(true);
    view.innerHTML = `
      <header class="vhead"><div><h1>טיפולים ומחירון</h1><p class="muted">השינויים מופיעים באתר מיד. משך הטיפול קובע כמה זמן נחסם ביומן.</p></div><button class="btn btn-ink" data-new>טיפול חדש</button></header>
      <div class="card"><ul class="svc-admin" data-list>${list.map((s, i) => `
        <li data-id="${s.id}" class="${s.active ? '' : 'off'}">
          <div class="order"><button class="mini" data-up ${i === 0 ? 'disabled' : ''} aria-label="למעלה">▲</button><button class="mini" data-down ${i === list.length - 1 ? 'disabled' : ''} aria-label="למטה">▼</button></div>
          <div class="grow"><strong>${esc(s.name)}</strong>${s.active ? '' : ' <span class="badge b-cancelled">מוסתר</span>'}${s.featured ? ' <span class="badge b-confirmed">מוצג בעמוד הבית</span>' : ''}<p class="muted small">${esc(s.description)}</p></div>
          <div class="nums"><b>${s.price_from ? 'החל מ-' : ''}${money(s.price)}</b><span>${s.duration_min} דק׳</span></div>
          <div class="acts"><button class="mini" data-edit>עריכה</button><button class="mini danger" data-del>מחיקה</button></div>
        </li>`).join('')}</ul>${list.length ? '' : '<p class="empty">עוד אין טיפולים. הוסיפי את הראשון.</p>'}</div>`;
    $('[data-new]', view).onclick = () => editService();
    $('[data-list]', view).onclick = async (e) => {
      const li = e.target.closest('li'); if (!li) return;
      const s = list.find((x) => x.id === Number(li.dataset.id));
      if (e.target.closest('[data-edit]')) editService(s);
      if (e.target.closest('[data-del]') && await confirmBox('מחיקת טיפול', `למחוק את "${s.name}"? תורים קיימים יישמרו עם שם הטיפול. אפשר גם רק להסתיר אותו מהאתר בעריכה.`, 'מחיקה', 'btn-danger')) {
        await api(`/services/${s.id}`, { method: 'DELETE' }); toast('הטיפול נמחק'); services();
      }
      const dir = e.target.closest('[data-up]') ? -1 : e.target.closest('[data-down]') ? 1 : 0;
      if (dir) {
        const ids = list.map((x) => x.id); const i = ids.indexOf(s.id);
        [ids[i], ids[i + dir]] = [ids[i + dir], ids[i]];
        await api('/services/order', { method: 'POST', body: { ids } }); services();
      }
    };
  }
  function editService(s = {}) {
    modal({
      title: s.id ? 'עריכת טיפול' : 'טיפול חדש',
      body: `<div class="grid2">
        <label class="field span2"><span>שם הטיפול</span><input name="name" required maxlength="60" value="${esc(s.name)}"></label>
        <label class="field span2"><span>תיאור קצר</span><textarea name="description" rows="3" maxlength="300">${esc(s.description)}</textarea></label>
        <label class="field"><span>מחיר (₪)</span><input name="price" type="number" min="0" required value="${s.price ?? ''}"></label>
        <label class="field"><span>משך (דקות, בקפיצות של 5)</span><input name="duration_min" type="number" min="5" step="5" required value="${s.duration_min ?? 60}"></label>
      </div>
      <label class="check"><input type="checkbox" name="price_from" ${s.price_from ? 'checked' : ''}> להציג "החל מ-" לפני המחיר</label>
      <label class="check"><input type="checkbox" name="featured" ${s.featured ? 'checked' : ''}> טיפול מוביל (משמש ל"תור הפנוי הבא" בעמוד הבית)</label>
      <label class="check"><input type="checkbox" name="active" ${s.id && !s.active ? '' : 'checked'}> מוצג באתר וזמין להזמנה</label>`,
      actions: [{ label: 'ביטול' }, { label: 'שמירה', cls: 'btn-ink', submit: true }],
      onSubmit: async (fd) => {
        const body = { name: fd.get('name'), description: fd.get('description'), price: fd.get('price'), duration_min: fd.get('duration_min'), price_from: fd.get('price_from') === 'on', featured: fd.get('featured') === 'on', active: fd.get('active') === 'on' };
        await api(s.id ? `/services/${s.id}` : '/services', { method: s.id ? 'PUT' : 'POST', body });
        toast('הטיפול נשמר'); closeModal(); servicesCache = null; services();
      },
    });
  }

  // ================= gallery =================
  async function gallery() {
    const list = await api('/gallery');
    const cats = [...new Set(['לק ג׳ל', 'בנייה', 'מילוי', 'עיצובים', 'פרנץ׳', 'מניקור', ...list.map((g) => g.category).filter(Boolean)])];
    view.innerHTML = `
      <header class="vhead"><div><h1>גלריה</h1><p class="muted">${list.length} תמונות. תמונות מסומנות בכוכב מוצגות בעמוד הבית.</p></div></header>
      <form class="card upload" data-upload>
        <label class="drop" data-drop><input type="file" name="photos" accept="image/*" multiple hidden>
          <strong>גררי תמונות לכאן או לחצי לבחירה</strong><span class="muted small">JPG, PNG, WEBP או HEIC. עד 20 תמונות, 12MB לכל אחת. התמונות מוקטנות אוטומטית לטעינה מהירה.</span>
          <span class="picked" data-picked></span></label>
        <div class="grid3">
          <label class="field"><span>קטגוריה (לסינון)</span><input name="category" list="cats" maxlength="40" placeholder="למשל: בנייה"></label>
          <label class="field"><span>כיתוב (לא חובה)</span><input name="title" maxlength="80"></label>
          <div class="field"><span>&nbsp;</span><button class="btn btn-ink" type="submit">העלאה</button></div>
        </div>
        <datalist id="cats">${cats.map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
      </form>
      <div class="g-admin" data-grid>${list.map((g, i) => `
        <figure data-id="${g.id}">
          <img src="${esc(g.thumb || g.src)}" alt="${esc(g.title)}" loading="lazy">
          <figcaption><span>${esc(g.title || 'ללא כיתוב')}</span><em>${esc(g.category || 'ללא קטגוריה')}</em></figcaption>
          <div class="g-acts">
            <button class="mini ${g.featured ? 'on' : ''}" data-star aria-pressed="${!!g.featured}" title="הצגה בעמוד הבית">★</button>
            <button class="mini" data-left ${i === 0 ? 'disabled' : ''} aria-label="הזזה קדימה">→</button>
            <button class="mini" data-right ${i === list.length - 1 ? 'disabled' : ''} aria-label="הזזה אחורה">←</button>
            <button class="mini" data-edit>עריכה</button>
            <button class="mini danger" data-del>מחיקה</button>
          </div>
        </figure>`).join('')}</div>${list.length ? '' : '<p class="empty">הגלריה ריקה. העלי את התמונות הראשונות.</p>'}`;
    const form = $('[data-upload]', view), input = form.photos, drop = $('[data-drop]', view), picked = $('[data-picked]', view);
    const showPicked = () => { picked.textContent = input.files.length ? `נבחרו ${input.files.length} תמונות` : ''; };
    input.onchange = showPicked;
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', (e) => { input.files = e.dataTransfer.files; showPicked(); });
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (!input.files.length) return toast('צריך לבחור תמונות קודם', true);
      const btn = form.querySelector('[type=submit]'); btn.disabled = true; btn.textContent = 'מעלה…';
      try { const r = await api('/gallery', { method: 'POST', body: new FormData(form) }); toast(`הועלו ${r.length} תמונות`); gallery(); }
      catch (err) { toast(err.message, true); btn.disabled = false; btn.textContent = 'העלאה'; }
    };
    $('[data-grid]', view).onclick = async (e) => {
      const fig = e.target.closest('figure'); if (!fig) return;
      const g = list.find((x) => x.id === Number(fig.dataset.id));
      if (e.target.closest('[data-star]')) { await api(`/gallery/${g.id}`, { method: 'PUT', body: { title: g.title, category: g.category, featured: !g.featured } }); gallery(); }
      if (e.target.closest('[data-del]') && await confirmBox('מחיקת תמונה', 'למחוק את התמונה מהגלריה? אי אפשר לשחזר אותה.', 'מחיקה', 'btn-danger')) { await api(`/gallery/${g.id}`, { method: 'DELETE' }); toast('התמונה נמחקה'); gallery(); }
      const dir = e.target.closest('[data-left]') ? -1 : e.target.closest('[data-right]') ? 1 : 0;
      if (dir) { const ids = list.map((x) => x.id); const i = ids.indexOf(g.id); [ids[i], ids[i + dir]] = [ids[i + dir], ids[i]]; await api('/gallery/order', { method: 'POST', body: { ids } }); gallery(); }
      if (e.target.closest('[data-edit]')) {
        modal({ title: 'עריכת תמונה', body: `<img class="edit-thumb" src="${esc(g.thumb || g.src)}" alt="">
          <label class="field"><span>כיתוב</span><input name="title" maxlength="80" value="${esc(g.title)}"></label>
          <label class="field"><span>קטגוריה</span><input name="category" list="cats" maxlength="40" value="${esc(g.category)}"></label>`,
          actions: [{ label: 'ביטול' }, { label: 'שמירה', cls: 'btn-ink', submit: true }],
          onSubmit: async (fd) => { await api(`/gallery/${g.id}`, { method: 'PUT', body: { title: fd.get('title'), category: fd.get('category'), featured: !!g.featured } }); closeModal(); toast('נשמר'); gallery(); } });
      }
    };
  }

  // ================= availability: hours & blocks =================
  async function availability() {
    const [hours, blocks] = await Promise.all([api('/hours'), api('/blocks')]);
    view.innerHTML = `
      <header class="vhead"><div><h1>שעות פעילות וחסימות</h1><p class="muted">לקוחות יכולות להזמין רק בתוך שעות הפעילות, ולא בזמנים חסומים.</p></div></header>
      <div class="two-col">
        <form class="card" data-hours>
          <h2>שעות פעילות קבועות</h2>
          ${hours.map((h) => `<div class="hour-row" data-wd="${h.weekday}">
            <label class="switch"><input type="checkbox" name="open" ${h.is_open ? 'checked' : ''}><span>יום ${DAYS[h.weekday]}</span></label>
            <input type="time" name="o" value="${h.open}" step="900" aria-label="פתיחה ביום ${DAYS[h.weekday]}"> <span class="muted">עד</span>
            <input type="time" name="c" value="${h.close}" step="900" aria-label="סגירה ביום ${DAYS[h.weekday]}">
          </div>`).join('')}
          <button class="btn btn-ink" type="submit">שמירת שעות</button>
        </form>
        <div class="card">
          <h2>חסימת תאריכים ושעות</h2>
          <form data-block class="block-form">
            <div class="grid2">
              <label class="field"><span>מתאריך</span><input type="date" name="date" required min="${todayStr()}"></label>
              <label class="field"><span>עד תאריך (לא חובה)</span><input type="date" name="end_date" min="${todayStr()}"></label>
            </div>
            <label class="check"><input type="checkbox" name="full_day" checked data-fullday> כל היום</label>
            <div class="grid2" data-times hidden>
              <label class="field"><span>משעה</span><input type="time" name="start" step="900" value="12:00"></label>
              <label class="field"><span>עד שעה</span><input type="time" name="end" step="900" value="14:00"></label>
            </div>
            <label class="field"><span>סיבה (רק את רואה)</span><input name="reason" maxlength="80" placeholder="חופשה, השתלמות, תור פרטי…"></label>
            <button class="btn btn-ink" type="submit">חסימה</button>
          </form>
          <h3 class="sub">חסימות קרובות</h3>
          <ul class="blocks" data-blocks>${blocks.length ? blocks.map((b) => `<li data-id="${b.id}"><div><strong>${esc(fmtDate(b.date))}</strong><span>${b.start ? `${b.start}–${b.end}` : 'כל היום'}${b.reason ? ` · ${esc(b.reason)}` : ''}</span></div><button class="mini danger" data-del>הסרה</button></li>`).join('') : '<li class="empty">אין חסימות עתידיות.</li>'}</ul>
        </div>
      </div>`;
    $('[data-hours]', view).onsubmit = async (e) => {
      e.preventDefault();
      const rows = $$('.hour-row', view).map((r) => ({ weekday: Number(r.dataset.wd), is_open: r.querySelector('[name=open]').checked, open: r.querySelector('[name=o]').value, close: r.querySelector('[name=c]').value }));
      try { await api('/hours', { method: 'PUT', body: rows }); toast('שעות הפעילות נשמרו'); } catch (err) { toast(err.message, true); }
    };
    const bf = $('[data-block]', view);
    $('[data-fullday]', view).onchange = (e) => { $('[data-times]', view).hidden = e.target.checked; };
    bf.onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(bf);
      try {
        const r = await api('/blocks', { method: 'POST', body: { date: fd.get('date'), end_date: fd.get('end_date'), full_day: fd.get('full_day') === 'on', start: fd.get('start'), end: fd.get('end'), reason: fd.get('reason') } });
        if (r.clashes.length) {
          modal({ title: 'שימו לב: יש תורים בזמן שנחסם', body: `<p>החסימה נשמרה. התורים האלה לא בוטלו אוטומטית, וכדאי לתאם איתן מועד חדש:</p>${r.clashes.map((b) => bookingRow(b, { showDate: true })).join('')}`, actions: [{ label: 'הבנתי' }], wide: true });
          bindBookingRows($('[data-modal-body]'), () => r.clashes, () => { closeModal(); availability(); });
        } else toast('הזמן נחסם');
        if (!r.clashes.length) availability(); else dlg.addEventListener('close', availability, { once: true });
      } catch (err) { toast(err.message, true); }
    };
    $('[data-blocks]', view).onclick = async (e) => {
      const li = e.target.closest('li[data-id]'); if (!li || !e.target.closest('[data-del]')) return;
      await api(`/blocks/${li.dataset.id}`, { method: 'DELETE' }); toast('החסימה הוסרה'); availability();
    };
  }

  // ================= testimonials =================
  async function testimonials() {
    const list = await api('/testimonials');
    view.innerHTML = `
      <header class="vhead"><div><h1>המלצות</h1><p class="muted">ההמלצות מוצגות בעמוד הבית.</p></div><button class="btn btn-ink" data-new>המלצה חדשה</button></header>
      <div class="card"><ul class="svc-admin" data-list>${list.map((t) => `<li data-id="${t.id}" class="${t.active ? '' : 'off'}">
        <div class="grow"><strong>${esc(t.name)}</strong> <span class="muted small">${esc(t.detail)}</span>${t.active ? '' : ' <span class="badge b-cancelled">מוסתרת</span>'}<p class="small">${esc(t.text)}</p></div>
        <div class="acts"><button class="mini" data-edit>עריכה</button><button class="mini danger" data-del>מחיקה</button></div></li>`).join('')}</ul>${list.length ? '' : '<p class="empty">עוד אין המלצות.</p>'}</div>`;
    const edit = (t = {}) => modal({
      title: t.id ? 'עריכת המלצה' : 'המלצה חדשה',
      body: `<div class="grid2"><label class="field"><span>שם</span><input name="name" required maxlength="40" value="${esc(t.name)}"></label>
        <label class="field"><span>פרט קטן (לא חובה)</span><input name="detail" maxlength="60" value="${esc(t.detail)}" placeholder="לקוחה קבועה"></label>
        <label class="field span2"><span>ההמלצה</span><textarea name="text" rows="4" required maxlength="600">${esc(t.text)}</textarea></label></div>
        <label class="check"><input type="checkbox" name="active" ${t.id && !t.active ? '' : 'checked'}> מוצגת באתר</label>`,
      actions: [{ label: 'ביטול' }, { label: 'שמירה', cls: 'btn-ink', submit: true }],
      onSubmit: async (fd) => { await api(t.id ? `/testimonials/${t.id}` : '/testimonials', { method: t.id ? 'PUT' : 'POST', body: { name: fd.get('name'), detail: fd.get('detail'), text: fd.get('text'), active: fd.get('active') === 'on' } }); closeModal(); toast('נשמר'); testimonials(); },
    });
    $('[data-new]', view).onclick = () => edit();
    $('[data-list]', view).onclick = async (e) => {
      const li = e.target.closest('li'); if (!li) return;
      const t = list.find((x) => x.id === Number(li.dataset.id));
      if (e.target.closest('[data-edit]')) edit(t);
      if (e.target.closest('[data-del]') && await confirmBox('מחיקת המלצה', `למחוק את ההמלצה של ${t.name}?`, 'מחיקה', 'btn-danger')) { await api(`/testimonials/${t.id}`, { method: 'DELETE' }); toast('נמחקה'); testimonials(); }
    };
  }

  // ================= settings =================
  async function ensureSettings() { if (!settings) settings = await api('/settings'); return settings; }
  async function settingsView() {
    settings = await api('/settings');
    const s = settings;
    const f = (k, label, attrs = '') => `<label class="field"><span>${label}</span><input name="${k}" value="${esc(s[k])}" ${attrs}></label>`;
    const ta = (k, label, max = 600) => `<label class="field span2"><span>${label}</span><textarea name="${k}" rows="3" maxlength="${max}">${esc(s[k])}</textarea></label>`;
    view.innerHTML = `
      <header class="vhead"><div><h1>הגדרות</h1></div></header>
      <form class="card" data-settings>
        <h2>פרטי העסק</h2>
        <div class="grid2">
          ${f('business_name', 'שם העסק (לוגו)', 'maxlength="60"')}${f('owner_name', 'שם בעלת העסק', 'maxlength="40"')}
          ${f('tagline', 'שורת תיאור', 'maxlength="80"')}${f('phone', 'טלפון להצגה', 'dir="ltr" maxlength="20"')}
          ${f('whatsapp', 'מספר WhatsApp', `dir="ltr" maxlength="20" value="0${esc(String(s.whatsapp).replace(/^972/, ''))}"`).replace(`value="${esc(s.whatsapp)}" `, '')}${f('instagram', 'שם משתמש באינסטגרם', 'dir="ltr" maxlength="60"')}
          ${f('address', 'כתובת או אזור', 'maxlength="120"')}${f('cancellation_policy', 'מדיניות ביטול', 'maxlength="160"')}
          ${ta('area_note', 'הערה על ההגעה', 160)}
        </div>
        <h2>טקסטים באתר</h2>
        <div class="grid2">
          ${f('hero_title', 'כותרת ראשית', 'maxlength="80"')}${f('about_title', 'כותרת "עליי"', 'maxlength="80"')}
          ${ta('hero_subtitle', 'משפט פתיחה')}${ta('about_text', 'טקסט "עליי"')}
        </div>
        <h2>כללי הזמנה</h2>
        <div class="grid3">
          <label class="field"><span>תחילת תור כל (דקות)</span><select name="booking_step">${[10, 15, 20, 30, 60].map((n) => `<option ${n === s.booking_step ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
          ${f('buffer_min', 'הפסקה אחרי כל תור (דקות)', 'type="number" min="0" max="120" step="5"')}
          ${f('min_notice_min', 'הזמנה לפחות X דקות מראש', 'type="number" min="0" max="1440" step="5"')}
          ${f('horizon_days', 'אפשר להזמין עד X ימים קדימה', 'type="number" min="1" max="365"')}
          ${f('max_active_per_phone', 'מקסימום תורים פעילים ללקוחה', 'type="number" min="1" max="20"')}
        </div>
        <label class="check"><input type="checkbox" name="auto_confirm" ${s.auto_confirm ? 'checked' : ''}> אישור אוטומטי לתורים מהאתר (בלי שלב "ממתין לאישור")</label>
        <button class="btn btn-ink" type="submit">שמירת הגדרות</button>
      </form>
      <div class="two-col">
        <div class="card"><h2>תמונות בעמוד הבית</h2>
          <div class="img-set">
            ${['hero_image', 'about_image'].map((k) => `<form data-img="${k}"><img src="${esc(s[k])}" alt=""><strong>${k === 'hero_image' ? 'תמונה ראשית' : 'תמונת "עליי"'}</strong>
              <label class="btn btn-line sm">החלפה<input type="file" name="photo" accept="image/*" hidden></label></form>`).join('')}
          </div></div>
        <form class="card" data-pass><h2>החלפת סיסמה</h2>
          <label class="field"><span>סיסמה נוכחית</span><input type="password" name="current" autocomplete="current-password" required></label>
          <label class="field"><span>סיסמה חדשה (8 תווים לפחות)</span><input type="password" name="next" autocomplete="new-password" minlength="8" required></label>
          <button class="btn btn-ink" type="submit">החלפת סיסמה</button></form>
      </div>`;
    $('[data-settings]', view).onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target); const body = Object.fromEntries(fd); body.auto_confirm = fd.get('auto_confirm') === 'on';
      try { await api('/settings', { method: 'PUT', body }); toast('ההגדרות נשמרו'); settings = null; } catch (err) { toast(err.message, true); }
    };
    $$('[data-img]', view).forEach((frm) => {
      frm.photo.onchange = async () => {
        if (!frm.photo.files.length) return;
        try { const r = await api(`/site-image/${frm.dataset.img}`, { method: 'POST', body: new FormData(frm) }); frm.querySelector('img').src = r.src; toast('התמונה הוחלפה'); }
        catch (err) { toast(err.message, true); }
      };
    });
    $('[data-pass]', view).onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try { await api('/password', { method: 'POST', body: { current: fd.get('current'), next: fd.get('next') } }); toast('הסיסמה הוחלפה. צריך להתחבר מחדש.'); setTimeout(() => { location.href = '/admin/login'; }, 1200); }
      catch (err) { toast(err.message, true); }
    };
  }

  $('[data-logout]').onclick = async () => { await fetch('/api/admin/logout', { method: 'POST' }); location.href = '/admin/login'; };
  ensureSettings().catch(() => {});
  route();
})();
