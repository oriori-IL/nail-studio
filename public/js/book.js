'use strict';
(() => {
  const form = document.querySelector('[data-booking]');
  if (!form) return;
  const $ = (sel, root = document) => root.querySelector(sel);
  const steps = [1, 2, 3].map((n) => $(`[data-step="${n}"]`, form));
  const daysEl = $('[data-cal-days]', form);
  const titleEl = $('[data-cal-title]', form);
  const prevBtn = $('[data-cal-prev]', form);
  const nextBtn = $('[data-cal-next]', form);
  const timesEl = $('[data-times]', form);
  const timesTitle = $('[data-times-title]', form);
  const errEl = $('[data-error]', form);
  const submitBtn = $('[data-submit]', form);
  const sum = (k) => $(`[data-sum="${k}"]`);
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const state = { service: null, month: null, monthData: null, date: null, time: null, busy: false };
  const fmtLong = (d) => new Intl.DateTimeFormat('he-IL', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(d + 'T00:00:00Z'));
  const fmtMonth = (m) => new Intl.DateTimeFormat('he-IL', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(m + '-01T00:00:00Z'));
  const shiftMonth = (m, n) => { const d = new Date(m + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };
  const scrollTo = (el) => {
    const top = el.getBoundingClientRect().top + window.scrollY - 96;
    window.scrollTo({ top, behavior: reduceMotion ? 'auto' : 'smooth' });
  };

  async function api(url, opts) {
    const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
    let data = {};
    try { data = await res.json(); } catch { /* empty */ }
    if (!res.ok) { const e = new Error(data.error || 'משהו השתבש. אפשר לנסות שוב.'); e.status = res.status; e.data = data; throw e; }
    return data;
  }

  function showError(msg) { errEl.textContent = msg; errEl.hidden = !msg; }

  function updateSummary() {
    const s = state.service;
    sum('service').textContent = s ? s.name : 'טרם נבחר';
    sum('duration').textContent = s ? s.durationLabel : '-';
    sum('price').textContent = s ? `${s.from ? 'החל מ-' : ''}₪${s.price}` : '-';
    sum('when').textContent = state.date ? `${fmtLong(state.date)}${state.time ? `, ${state.time}` : ''}` : 'טרם נבחר';
    steps[0].classList.toggle('done', !!s);
    steps[1].classList.toggle('done', !!state.time);
  }

  // ---------- step 1: service ----------
  form.addEventListener('change', (e) => {
    if (e.target.name !== 'service_id') return;
    const i = e.target;
    state.service = { id: Number(i.value), name: i.dataset.name, price: Number(i.dataset.price), from: i.dataset.from === '1', duration: Number(i.dataset.duration), durationLabel: i.dataset.durationLabel };
    state.time = null;
    steps[1].disabled = false;
    steps[2].disabled = true;
    updateSummary();
    loadMonth(state.month || null, true).then(() => scrollTo(steps[1]));
  });

  // ---------- step 2: calendar ----------
  async function loadMonth(month, autoPick) {
    const today = state.monthData?.today;
    month = month || (today ? today.slice(0, 7) : new Date().toISOString().slice(0, 7));
    daysEl.classList.add('loading');
    try {
      let data = await api(`/api/availability/month?service_id=${state.service.id}&month=${month}`);
      // First visit near the end of a month with nothing left: jump to the next month
      if (autoPick && !Object.values(data.days).some(Boolean) && shiftMonth(month, 1) <= data.maxDate.slice(0, 7) && !state.monthTried) {
        state.monthTried = true;
        data = await api(`/api/availability/month?service_id=${state.service.id}&month=${shiftMonth(month, 1)}`);
      }
      state.month = data.month;
      state.monthData = data;
      renderCalendar();
      // keep the chosen date if it's still available for this service, otherwise pick the first free day
      if (state.date && data.days[state.date]) selectDate(state.date, false);
      else if (autoPick) {
        const first = Object.keys(data.days).find((d) => data.days[d] > 0);
        if (first) selectDate(first, false); else { state.date = null; renderNoDate(); }
      } else if (state.date && !(state.date in data.days)) { /* different month shown; keep selection */ }
      else { state.date = null; renderNoDate(); }
    } catch (err) {
      titleEl.textContent = '';
      daysEl.innerHTML = '';
      timesTitle.textContent = err.message;
    } finally {
      daysEl.classList.remove('loading');
    }
  }

  function renderNoDate() {
    timesEl.innerHTML = '';
    timesTitle.textContent = Object.values(state.monthData.days).some(Boolean) ? 'בחרו תאריך כדי לראות שעות פנויות' : 'אין שעות פנויות בחודש הזה. אפשר לעבור לחודש הבא.';
    updateSummary();
  }

  function renderCalendar() {
    const { month, days, today, maxDate } = state.monthData;
    titleEl.textContent = fmtMonth(month);
    prevBtn.disabled = month <= today.slice(0, 7);
    nextBtn.disabled = shiftMonth(month, 1) > maxDate.slice(0, 7);
    const lead = new Date(month + '-01T00:00:00Z').getUTCDay();
    const frag = document.createDocumentFragment();
    for (let i = 0; i < lead; i++) frag.appendChild(document.createElement('span'));
    Object.entries(days).forEach(([date, n]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cal-day' + (n ? ' has' : '') + (date === today ? ' today' : '');
      b.textContent = Number(date.slice(8));
      b.dataset.date = date;
      b.disabled = !n;
      b.setAttribute('aria-pressed', String(date === state.date));
      b.setAttribute('aria-label', `${fmtLong(date)}${n ? `, ${n} שעות פנויות` : ', אין שעות פנויות'}`);
      frag.appendChild(b);
    });
    daysEl.replaceChildren(frag);
  }

  daysEl.addEventListener('click', (e) => {
    const b = e.target.closest('.cal-day');
    if (b && !b.disabled) selectDate(b.dataset.date, true);
  });
  prevBtn.addEventListener('click', () => loadMonth(shiftMonth(state.month, -1), false));
  nextBtn.addEventListener('click', () => loadMonth(shiftMonth(state.month, 1), false));

  async function selectDate(date, userAction) {
    state.date = date;
    state.time = null;
    steps[2].disabled = true;
    daysEl.querySelectorAll('.cal-day').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.date === date)));
    updateSummary();
    timesTitle.textContent = 'טוען שעות פנויות…';
    timesEl.innerHTML = '';
    try {
      const data = await api(`/api/availability?service_id=${state.service.id}&date=${date}`);
      if (state.date !== date) return; // user moved on
      renderTimes(data.times);
      if (userAction && window.innerWidth < 960) scrollTo($('.times-wrap', form));
    } catch (err) {
      timesTitle.textContent = err.message;
    }
  }

  function renderTimes(times) {
    timesTitle.textContent = times.length ? `שעות פנויות ב${fmtLong(state.date)}` : `אין שעות פנויות ב${fmtLong(state.date)}`;
    if (!times.length) {
      timesEl.innerHTML = '<p class="times-empty">אפשר לבחור יום אחר בלוח.</p>';
      return;
    }
    const frag = document.createDocumentFragment();
    times.forEach((t) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'time'; b.textContent = t; b.dataset.time = t;
      b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(t === state.time));
      frag.appendChild(b);
    });
    timesEl.replaceChildren(frag);
  }

  timesEl.addEventListener('click', (e) => {
    const b = e.target.closest('.time');
    if (!b) return;
    state.time = b.dataset.time;
    timesEl.querySelectorAll('.time').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
    steps[2].disabled = false;
    showError('');
    updateSummary();
    scrollTo(steps[2]);
  });

  // ---------- step 3: details & submit ----------
  const phoneOk = (v) => {
    let d = v.replace(/[\s\-().]/g, '');
    if (d.startsWith('+972')) d = '0' + d.slice(4); else if (d.startsWith('972')) d = '0' + d.slice(3);
    return /^05\d{8}$/.test(d) || /^0[2-489]\d{7}$/.test(d) || /^07\d{8}$/.test(d);
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.busy) return;
    const name = form.customer_name.value.trim();
    const phone = form.phone.value.trim();
    form.customer_name.setAttribute('aria-invalid', String(name.length < 2));
    form.phone.setAttribute('aria-invalid', String(!phoneOk(phone)));
    if (!state.service || !state.date || !state.time) return showError('צריך לבחור טיפול, תאריך ושעה.');
    if (name.length < 2) { form.customer_name.focus(); return showError('יש להזין שם מלא.'); }
    if (!phoneOk(phone)) { form.phone.focus(); return showError('מספר הטלפון לא תקין. לדוגמה: 050-1234567'); }
    showError('');
    state.busy = true;
    submitBtn.setAttribute('aria-busy', 'true');
    submitBtn.textContent = 'קובעים את התור…';
    try {
      const r = await api('/api/bookings', {
        method: 'POST',
        body: JSON.stringify({ service_id: state.service.id, date: state.date, time: state.time, customer_name: name, phone, notes: form.notes.value.trim(), website: form.website.value }),
      });
      showSuccess(r);
    } catch (err) {
      showError(err.message);
      if (err.status === 409) {
        // the slot was just taken: refresh the times so the client sees what is really free
        state.time = null; steps[2].disabled = true; updateSummary();
        await selectDate(state.date, false);
        loadMonth(state.month, false);
        scrollTo(steps[1]);
        timesTitle.textContent = err.message;
      }
    } finally {
      state.busy = false;
      submitBtn.removeAttribute('aria-busy');
      submitBtn.textContent = 'אישור וקביעת התור';
    }
  });

  function showSuccess(r) {
    const box = $('[data-success]');
    const confirmed = r.status === 'confirmed';
    $('[data-success-title]').textContent = confirmed ? 'התור נקבע' : 'הבקשה התקבלה';
    $('[data-success-text]').textContent = confirmed
      ? `${r.name}, התור נשמר ביומן. נתראה בסטודיו!`
      : `${r.name}, השעה נשמרה. אישור סופי יישלח בהודעה בהקדם.`;
    const rows = [['טיפול', r.service], ['מועד', `${fmtLong(r.date)}, ${r.time}`], ['מחיר', `₪${r.price}`], ['מספר הזמנה', r.ref]];
    const dl = $('[data-success-details]');
    dl.replaceChildren(...rows.map(([k, v]) => { const d = document.createElement('div'); const dt = document.createElement('dt'); const dd = document.createElement('dd'); dt.textContent = k; dd.textContent = v; d.append(dt, dd); return d; }));
    const msg = `היי, קבעתי תור דרך האתר.\n${r.service}\n${fmtLong(r.date)} בשעה ${r.time}\nשם: ${r.name}\nמספר הזמנה: ${r.ref}`;
    $('[data-wa-confirm]').href = `https://wa.me/${form.dataset.wa}?text=${encodeURIComponent(msg)}`;
    $('[data-ics]').onclick = () => downloadIcs(r);
    form.closest('.booking-grid').classList.add('is-done');
    box.hidden = false;
    window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
    box.focus({ preventScroll: true });
  }

  function downloadIcs(r) {
    const d = r.date.replace(/-/g, '');
    const t = (hhmm) => hhmm.replace(':', '') + '00';
    const esc = (s) => String(s).replace(/[\\,;]/g, (m) => '\\' + m).replace(/\n/g, '\\n');
    const ics = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Nail Studio//Booking//HE', 'CALSCALE:GREGORIAN', 'BEGIN:VEVENT',
      `UID:${r.ref}@studio`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`,
      `DTSTART:${d}T${t(r.time)}`, `DTEND:${d}T${t(r.end)}`,
      `SUMMARY:${esc(`${r.service} | ${form.dataset.business}`)}`,
      `LOCATION:${esc(form.dataset.address)}`,
      `DESCRIPTION:${esc(`מספר הזמנה ${r.ref}`)}`,
      'BEGIN:VALARM', 'TRIGGER:-PT3H', 'ACTION:DISPLAY', 'DESCRIPTION:תזכורת לתור', 'END:VALARM',
      'END:VEVENT', 'END:VCALENDAR',
    ].join('\r\n');
    const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `appointment-${r.ref}.ics` });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  // Preselected service from ?service=ID (links on the price list)
  const pre = form.dataset.preselect && form.querySelector(`input[name="service_id"][value="${CSS.escape(form.dataset.preselect)}"]`);
  if (pre) { pre.checked = true; pre.dispatchEvent(new Event('change', { bubbles: true })); }
})();
