/* VV official site — small, dependency-free progressive enhancements. */
(function () {
  'use strict';

  var root = document.documentElement;
  var THEME_KEY = 'vv.site.theme';
  var themeToggle = document.getElementById('theme-toggle');
  var themeMeta = document.getElementById('meta-theme-color');
  var themeColors = { dark: '#0e0e0c', light: '#f5f0e4' };

  function readStoredTheme() {
    try {
      var value = localStorage.getItem(THEME_KEY);
      return value === 'light' || value === 'dark' ? value : null;
    } catch (error) {
      return null;
    }
  }

  function syncThemeUi(theme) {
    root.dataset.theme = theme;
    if (themeToggle) {
      themeToggle.setAttribute('aria-label', theme === 'dark' ? '切换为浅色主题' : '切换为深色主题');
    }
    if (themeMeta) themeMeta.setAttribute('content', themeColors[theme] || themeColors.dark);
  }

  syncThemeUi(root.dataset.theme === 'light' ? 'light' : 'dark');

  if (themeToggle) {
    themeToggle.addEventListener('click', function () {
      var next = root.dataset.theme === 'light' ? 'dark' : 'light';
      syncThemeUi(next);
      try { localStorage.setItem(THEME_KEY, next); } catch (error) { /* private mode: still switch for this page */ }
    });
  }

  try {
    var lightQuery = window.matchMedia('(prefers-color-scheme: light)');
    lightQuery.addEventListener('change', function (event) {
      if (!readStoredTheme()) syncThemeUi(event.matches ? 'light' : 'dark');
    });
    window.addEventListener('storage', function (event) {
      if (event.key !== THEME_KEY) return;
      var stored = readStoredTheme();
      if (stored) syncThemeUi(stored);
    });
  } catch (error) { /* older browsers can still use the toggle */ }

  var year = document.getElementById('year');
  if (year) year.textContent = String(new Date().getFullYear());

  /* Header: condense once the page has moved, and keep the mobile menu accessible. */
  var header = document.getElementById('site-header');
  var navToggle = document.getElementById('nav-toggle');
  var nav = document.getElementById('site-nav');

  function syncHeaderBorder() {
    if (header) header.classList.toggle('is-scrolled', window.scrollY > 8);
  }
  window.addEventListener('scroll', syncHeaderBorder, { passive: true });
  syncHeaderBorder();

  function setNav(open) {
    if (!header || !navToggle) return;
    header.classList.toggle('nav-open', open);
    navToggle.setAttribute('aria-expanded', String(open));
    navToggle.setAttribute('aria-label', open ? '关闭导航菜单' : '打开导航菜单');
  }

  if (header && navToggle && nav) {
    navToggle.addEventListener('click', function () {
      setNav(!header.classList.contains('nav-open'));
    });

    nav.addEventListener('click', function (event) {
      if (event.target.closest('a')) setNav(false);
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && header.classList.contains('nav-open')) {
        setNav(false);
        navToggle.focus();
      }
    });

    document.addEventListener('click', function (event) {
      if (header.classList.contains('nav-open') && !header.contains(event.target)) setNav(false);
    });

    var wideQuery = window.matchMedia('(min-width: 821px)');
    if (wideQuery.addEventListener) {
      wideQuery.addEventListener('change', function (event) {
        if (event.matches) setNav(false);
      });
    }
  }

  /* Highlight the section currently being read in the top navigation. */
  var navLinks = Array.prototype.slice.call(document.querySelectorAll('.nav-link'));
  var sections = [];
  navLinks.forEach(function (link) {
    var section = document.querySelector(link.getAttribute('href'));
    if (section) sections.push({ link: link, section: section });
  });
  var activeNavLink = null;
  var activeQueued = false;

  function syncActiveSection() {
    activeQueued = false;
    var marker = window.scrollY + 140;
    var found = null;
    for (var i = 0; i < sections.length; i += 1) {
      var pair = sections[i];
      if (marker >= pair.section.offsetTop && marker < pair.section.offsetTop + pair.section.offsetHeight) {
        found = pair.link;
      }
    }
    if (found === activeNavLink) return;
    if (activeNavLink) activeNavLink.removeAttribute('aria-current');
    if (found) found.setAttribute('aria-current', 'true');
    activeNavLink = found;
  }

  function requestActiveSync() {
    if (activeQueued) return;
    activeQueued = true;
    window.requestAnimationFrame(syncActiveSection);
  }

  if (sections.length) {
    window.addEventListener('scroll', requestActiveSync, { passive: true });
    window.addEventListener('resize', requestActiveSync);
    syncActiveSection();
  }

  /* Reveal blocks as they enter the viewport. Hidden styles are only armed here,
     and the reduced-motion media query in styles.css overrides the animation. */
  var revealElements = Array.prototype.slice.call(document.querySelectorAll('[data-reveal]'));
  if ('IntersectionObserver' in window && revealElements.length) {
    root.classList.add('has-reveal');
    var revealObserver = new IntersectionObserver(function (entries, observer) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-revealed');
        observer.unobserve(entry.target);
      });
    }, { rootMargin: '0px 0px -6% 0px', threshold: 0.08 });

    revealElements.forEach(function (element) { revealObserver.observe(element); });

    window.setTimeout(function () {
      revealElements.forEach(function (element) {
        if (element.getBoundingClientRect().top < window.innerHeight) {
          element.classList.add('is-revealed');
          revealObserver.unobserve(element);
        }
      });
    }, 1200);
  }

  /* FAQ: one open answer at a time keeps the column calm on small screens. */
  var faqItems = Array.prototype.slice.call(document.querySelectorAll('.faq-item'));
  faqItems.forEach(function (item) {
    item.addEventListener('toggle', function () {
      if (!item.open) return;
      faqItems.forEach(function (other) {
        if (other !== item && other.open) other.open = false;
      });
    });
  });

  /* Copy each installer SHA-256 digest, with a fallback for browsers without the async clipboard API. */
  var copyButtons = Array.prototype.slice.call(document.querySelectorAll('.copy-btn'));
  var copyStatus = document.getElementById('copy-status');

  function legacyCopy(text) {
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    var copied = false;
    try { copied = document.execCommand('copy'); } catch (error) { copied = false; }
    area.remove();
    return copied;
  }

  function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return legacyCopy(text); });
    }
    return Promise.resolve(legacyCopy(text));
  }

  copyButtons.forEach(function (copyButton) {
    var copyResetTimer = null;
    copyButton.addEventListener('click', function () {
      copyText(copyButton.getAttribute('data-copy') || '').then(function (copied) {
        var label = copyButton.querySelector('span');
        window.clearTimeout(copyResetTimer);
        copyButton.classList.toggle('is-done', copied);
        if (label) label.textContent = copied ? '已复制' : '复制失败';
        if (copyStatus) {
          copyStatus.textContent = copied
            ? '安装包的 SHA-256 校验值已复制到剪贴板。'
            : '无法自动复制校验值，请手动选择校验值文本。';
        }
        copyResetTimer = window.setTimeout(function () {
          copyButton.classList.remove('is-done');
          if (label) label.textContent = '复制';
        }, 2200);
      });
    });
  });
})();
