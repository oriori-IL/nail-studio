'use strict';
(() => {
  // ---------- header shadow on scroll ----------
  const header = document.querySelector('[data-header]');
  const onScroll = () => header && header.classList.toggle('scrolled', window.scrollY > 8);
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // ---------- mobile menu ----------
  const toggle = document.querySelector('[data-menu-toggle]');
  const nav = document.getElementById('main-nav');
  const setMenu = (open) => {
    toggle.setAttribute('aria-expanded', String(open));
    nav.classList.toggle('open', open);
    document.body.classList.toggle('menu-open', open);
  };
  if (toggle && nav) {
    toggle.addEventListener('click', () => setMenu(toggle.getAttribute('aria-expanded') !== 'true'));
    nav.addEventListener('click', (e) => { if (e.target.closest('a')) setMenu(false); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && nav.classList.contains('open')) { setMenu(false); toggle.focus(); } });
    window.matchMedia('(min-width: 901px)').addEventListener('change', (m) => m.matches && setMenu(false));
  }

  // ---------- floating "book" button hides while another booking button is on screen ----------
  const floatBtn = document.querySelector('.book-float');
  if (floatBtn && 'IntersectionObserver' in window) {
    const targets = [...document.querySelectorAll('a.btn[href="/book"]:not(.book-float):not(.nav-cta)')];
    const visible = new Set();
    const io = new IntersectionObserver((entries) => {
      entries.forEach((en) => (en.isIntersecting ? visible.add(en.target) : visible.delete(en.target)));
      floatBtn.classList.toggle('away', visible.size > 0);
    });
    targets.forEach((t) => io.observe(t));
  }

  // ---------- gallery filters ----------
  const filters = document.querySelector('[data-filters]');
  if (filters) {
    filters.addEventListener('click', (e) => {
      const b = e.target.closest('[data-filter]');
      if (!b) return;
      filters.querySelectorAll('[data-filter]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      const cat = b.dataset.filter;
      document.querySelectorAll('.g-item').forEach((it) => it.classList.toggle('is-hidden', !!cat && it.dataset.cat !== cat));
    });
  }

  // ---------- lightbox ----------
  const lb = document.querySelector('[data-lightbox]');
  if (lb) {
    const img = lb.querySelector('[data-lb-img]');
    const cap = lb.querySelector('[data-lb-cap]');
    let items = [], idx = 0, lastFocus = null;
    const show = (i) => {
      idx = (i + items.length) % items.length;
      const it = items[idx];
      img.src = it.dataset.full;
      img.alt = it.dataset.caption || it.querySelector('img')?.alt || '';
      cap.textContent = it.dataset.caption || '';
    };
    const open = (btn) => {
      const grid = btn.closest('[data-gallery]');
      items = [...grid.querySelectorAll('[data-full]')].filter((x) => !x.classList.contains('is-hidden'));
      lastFocus = btn;
      show(items.indexOf(btn));
      lb.hidden = false;
      document.body.style.overflow = 'hidden';
      lb.querySelector('[data-lb-close]').focus();
    };
    const close = () => { lb.hidden = true; document.body.style.overflow = ''; img.removeAttribute('src'); lastFocus?.focus(); };
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-gallery] [data-full]');
      if (btn) open(btn);
    });
    lb.addEventListener('click', (e) => {
      if (e.target.closest('[data-lb-close]') || e.target === lb) close();
      else if (e.target.closest('[data-lb-next]')) show(idx + 1);
      else if (e.target.closest('[data-lb-prev]')) show(idx - 1);
    });
    document.addEventListener('keydown', (e) => {
      if (lb.hidden) return;
      if (e.key === 'Escape') close();
      if (e.key === 'ArrowLeft') show(idx + 1);   // RTL: left = next
      if (e.key === 'ArrowRight') show(idx - 1);
      if (e.key === 'Tab') { // keep focus inside
        const f = [...lb.querySelectorAll('button')].filter((b) => b.offsetParent);
        const i = f.indexOf(document.activeElement);
        e.preventDefault();
        f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
      }
    });
    let sx = null;
    lb.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; }, { passive: true });
    lb.addEventListener('touchend', (e) => {
      if (sx === null) return;
      const dx = e.changedTouches[0].clientX - sx;
      if (Math.abs(dx) > 50) show(idx + (dx > 0 ? 1 : -1));
      sx = null;
    });
  }

  // ---------- contact form -> WhatsApp ----------
  const wa = document.querySelector('[data-wa-form]');
  if (wa) {
    wa.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = wa.name.value.trim(), msg = wa.msg.value.trim();
      const err = wa.querySelector('[data-error]');
      wa.name.setAttribute('aria-invalid', String(!name));
      wa.msg.setAttribute('aria-invalid', String(!msg));
      if (!name || !msg) { err.textContent = 'כדי לשלוח צריך למלא שם והודעה.'; err.hidden = false; return; }
      err.hidden = true;
      const text = `היי, כאן ${name}.\n${msg}`;
      window.open(`https://wa.me/${wa.dataset.wa}?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
    });
  }
})();
