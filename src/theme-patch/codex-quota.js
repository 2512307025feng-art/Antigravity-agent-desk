;((ctx) => {
  if (window !== window.top || window.location.protocol === 'plugin:') return;

  window.__ag_desk_teardown_codex_quota_fn?.();
  if (ctx?.config?.enabled === false) return;

  const cacheKey = 'ag_desk_codex_quota_cache_v1';
  const baseUrl = window.__AG_DESK_CODEX_QUOTA_URL__ || 'http://127.0.0.1:18765/api/codex-quota';
  const svgNs = 'http://www.w3.org/2000/svg';
  const retryDelays = [600, 1200, 2000, 3000, 5000];
  const maxFastRetries = 12;
  const wrap = document.createElement('div');
  wrap.id = 'ag-desk-codex-quota-wrap';
  wrap.setAttribute('data-ag-sidebar-card', '1');
  const btn = document.createElement('button');
  btn.id = 'ag-desk-codex-quota-btn';
  btn.type = 'button';
  btn.setAttribute('aria-label', '刷新 ChatGPT / Codex 额度');

  function span(name, text = '') {
    const node = document.createElement('span');
    node.className = `ag-dcq-${name}`;
    node.textContent = text;
    return node;
  }

  const rings = document.createElementNS(svgNs, 'svg');
  rings.setAttribute('class', 'ag-dcq-rings');
  rings.setAttribute('viewBox', '0 0 16 16');
  rings.setAttribute('aria-hidden', 'true');
  rings.setAttribute('fill', 'none');

  function makeWindow(key, label, ringName, radius) {
    const row = span('row');
    const track = span('track');
    const fill = span('fill');
    const pct = span('pct');
    track.append(fill);
    row.append(span('label', label), track, pct);
    btn.append(row);

    function circle(name) {
      const el = document.createElementNS(svgNs, 'circle');
      el.setAttribute('class', `ag-dcq-ring-${name}`);
      el.setAttribute('cx', '8');
      el.setAttribute('cy', '8');
      el.setAttribute('r', radius);
      el.setAttribute('stroke-width', '1.6');
      return el;
    }

    const ring = circle(ringName);
    ring.setAttribute('pathLength', '100');
    ring.setAttribute('transform', 'rotate(-90 8 8)');
    ring.setAttribute('stroke-linecap', 'round');
    rings.append(circle('track'), ring);
    return { key, label, fill, pct, ring };
  }

  const windows = [
    makeWindow('weekly', '周限额', 'outer', '6.8'),
    makeWindow('fiveHour', '5h限额', 'inner', '4'),
  ];
  const footer = span('footer');
  const reset = span('sub-reset');
  const brand = document.createElementNS(svgNs, 'svg');
  brand.setAttribute('class', 'ag-dcq-brand');
  brand.setAttribute('viewBox', '118 119 485 481');
  brand.setAttribute('fill', 'currentColor');
  brand.setAttribute('aria-hidden', 'true');
  const brandPath = document.createElementNS(svgNs, 'path');
  brandPath.setAttribute('d', 'M304.246 294.611V249.028C304.246 245.189 305.687 242.309 309.044 240.392L400.692 187.612C413.167 180.415 428.042 177.058 443.394 177.058C500.971 177.058 537.44 221.682 537.44 269.182C537.44 272.54 537.44 276.379 536.959 280.218L441.954 224.558C436.197 221.201 430.437 221.201 424.68 224.558L304.246 294.611ZM518.245 472.145V363.224C518.245 356.505 515.364 351.707 509.608 348.349L389.174 278.296L428.519 255.743C431.877 253.826 434.757 253.826 438.115 255.743L529.762 308.523C556.154 323.879 573.905 356.505 573.905 388.171C573.905 424.636 552.315 458.225 518.245 472.141V472.145ZM275.937 376.182L236.592 353.152C233.235 351.235 231.794 348.354 231.794 344.515V238.956C231.794 187.617 271.139 148.749 324.4 148.749C344.555 148.749 363.264 155.468 379.102 167.463L284.578 222.164C278.822 225.521 275.942 230.319 275.942 237.039V376.186L275.937 376.182ZM360.626 425.122L304.246 393.455V326.283L360.626 294.616L417.002 326.283V393.455L360.626 425.122ZM396.852 570.989C376.698 570.989 357.989 564.27 342.151 552.276L436.674 497.574C442.431 494.217 445.311 489.419 445.311 482.699V343.552L485.138 366.582C488.495 368.499 489.936 371.379 489.936 375.219V480.778C489.936 532.117 450.109 570.985 396.852 570.985V570.989ZM283.134 463.99L191.486 411.211C165.094 395.854 147.343 363.229 147.343 331.562C147.343 294.616 169.415 261.509 203.48 247.593V356.991C203.48 363.71 206.361 368.508 212.117 371.866L332.074 441.437L292.729 463.99C289.372 465.907 286.491 465.907 283.134 463.99ZM277.859 542.68C223.639 542.68 183.813 501.895 183.813 451.514C183.813 447.675 184.294 443.836 184.771 439.997L279.295 494.698C285.051 498.056 290.812 498.056 296.568 494.698L417.002 425.127V470.71C417.002 474.549 415.562 477.429 412.204 479.346L320.557 532.126C308.081 539.323 293.206 542.68 277.854 542.68H277.859ZM396.852 599.776C454.911 599.776 503.37 558.513 514.41 503.812C568.149 489.896 602.696 439.515 602.696 388.176C602.696 354.587 588.303 321.962 562.392 298.45C564.791 288.373 566.231 278.296 566.231 268.224C566.231 199.611 510.571 148.267 446.274 148.267C433.322 148.267 420.846 150.184 408.37 154.505C386.775 133.392 357.026 119.958 324.4 119.958C266.342 119.958 217.883 161.22 206.843 215.921C153.104 229.837 118.557 280.218 118.557 331.557C118.557 365.146 132.95 397.771 158.861 421.283C156.462 431.36 155.022 441.437 155.022 451.51C155.022 520.123 210.682 571.466 274.978 571.466C287.931 571.466 300.407 569.549 312.883 565.228C334.473 586.341 364.222 599.776 396.852 599.776Z');
  brand.append(brandPath);
  footer.append(reset, brand);
  btn.append(footer, rings);
  wrap.append(btn);

  let quota = {};
  let request = null;
  let lastSync = 0;
  let syncTimer;
  let retryCount = 0;
  let notice = '';
  let noticeTimer;
  let loadingTimer;
  let pressedTimer;
  let fastMountTimer;
  let mounted = false;
  let observedParent = null;
  let observedQuotaBtn = null;
  let disposed = false;

  function formatResetCountdown(resetsAtSec, nowMs) {
    if (!Number.isFinite(resetsAtSec) || resetsAtSec <= 0) return '';
    const diffMs = resetsAtSec * 1000 - nowMs;
    if (diffMs <= 0) return '等待同步';
    const totalMinutes = Math.floor(diffMs / 60000);
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor(totalMinutes / 60) % 24;
    const minutes = totalMinutes % 60;
    if (days) return hours ? `${days}天 ${hours}h后重置` : `${days}天后重置`;
    if (hours) return `${hours}h ${minutes}min后重置`;
    return `${Math.max(1, minutes)}min后重置`;
  }

  function applyQuota(payload) {
    let updated = false;
    for (const { key } of windows) {
      const item = payload?.[key];
      if (!Number.isFinite(item?.remainingPercent)) continue;
      quota[key] = {
        remainingPercent: Math.max(0, Math.min(100, item.remainingPercent)),
        resetsAt: Number.isFinite(item.resetsAt) ? item.resetsAt : null,
      };
      updated = true;
    }
    return updated;
  }

  function renderCountdown() {
    const now = Date.now();
    const countdowns = windows.map(({ key, label }) => {
      const text = formatResetCountdown(quota[key]?.resetsAt, now);
      return text ? `${label} ${text}` : '';
    }).filter(Boolean);
    const status = notice || (!countdowns.length && '点击刷新 Codex 额度');

    if (status) {
      reset.replaceChildren(span('status-note', status));
    } else {
      const parts = countdowns.map((text) => span('sub-time', text));
      if (parts.length === 2) parts.splice(1, 0, span('sub-sep', '|'));
      reset.replaceChildren(...parts);
    }
  }

  function render() {
    for (const { key, fill, pct, ring } of windows) {
      const remaining = quota[key]?.remainingPercent;
      const level = remaining == null ? 'muted' : remaining <= 10 ? 'crit' : remaining <= 25 ? 'warn' : 'ok';
      fill.dataset.level = pct.dataset.level = ring.dataset.level = level;
      fill.style.width = `${remaining ?? 0}%`;
      pct.textContent = remaining == null ? '--' : `${Math.round(remaining)}%`;
      ring.style.visibility = remaining > 0 ? '' : 'hidden';
      ring.setAttribute('stroke-dasharray', remaining === 100 ? 'none' : `${remaining ?? 0} 100`);
    }
    renderCountdown();
  }

  function showNotice(message, duration) {
    clearTimeout(noticeTimer);
    notice = message;
    if (message) {
      noticeTimer = setTimeout(() => {
        notice = '';
        renderCountdown();
      }, duration);
    }
  }

  function cancelRequest(active) {
    clearTimeout(active.timeout);
    active.controller.abort();
  }

  function scheduleSync(delay = 45000) {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncTimer = undefined;
      void sync();
    }, delay);
  }

  async function sync(force = false) {
    if (disposed) return;
    if (!force && document.hidden) {
      scheduleSync();
      return;
    }
    if (request) {
      if (!force || request.force) return;
      cancelRequest(request);
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), force ? 15000 : 5000);
    const active = request = { controller, timeout, force };
    lastSync = Date.now();
    let succeeded = false;
    if (force) {
      clearTimeout(loadingTimer);
      btn.dataset.loading = '1';
    }

    try {
      let url = baseUrl;
      if (force) {
        const refreshUrl = new URL(baseUrl, document.baseURI);
        refreshUrl.searchParams.set('force', '1');
        url = refreshUrl.href;
      }
      const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      if (request !== active) return;

      succeeded = true;
      const updated = applyQuota(payload?.quota ?? payload);
      const refreshError = payload?.refreshError;
      if (updated || refreshError) {
        try {
          window.localStorage.setItem(cacheKey, JSON.stringify(quota));
        } catch (error) {
          console.warn('Codex quota cache could not be written:', error);
        }
      }
      showNotice(refreshError ? '刷新失败' : '', 3500);
    } catch (error) {
      if (request !== active) return;
      showNotice('服务未连接（点击重试）', 3500);
      console.warn('Codex quota service could not be reached:', error);
    } finally {
      clearTimeout(timeout);
      if (request === active) {
        request = null;
        if (force) {
          const remaining = 450 - (Date.now() - lastSync);
          if (remaining > 0) {
            loadingTimer = setTimeout(() => delete btn.dataset.loading, remaining);
          } else {
            delete btn.dataset.loading;
          }
        }
        render();
        if (succeeded) {
          retryCount = 0;
          scheduleSync();
        } else if (!force && retryCount < maxFastRetries) {
          const delay = retryDelays[Math.min(retryCount, retryDelays.length - 1)];
          retryCount += 1;
          scheduleSync(delay);
        } else if (!force || syncTimer === undefined) {
          scheduleSync();
        }
      }
    }
  }

  function setCompact(width) {
    if (width > 0 && width < 110) wrap.dataset.compact = '1';
    else delete wrap.dataset.compact;
  }

  const observer = new ResizeObserver((entries) => {
    for (const entry of entries) {
      if (entry.target === observedParent) setCompact(entry.contentRect.width);
    }
  });

  const cardFadeObserver = new MutationObserver(syncCardFade);

  function syncCardFade() {
    const quotaBtn = document.getElementById('ag-sidebar-quota-btn');
    if (quotaBtn !== observedQuotaBtn) {
      cardFadeObserver.disconnect();
      observedQuotaBtn = quotaBtn;
      if (quotaBtn) {
        cardFadeObserver.observe(quotaBtn, { attributes: true, attributeFilter: ['data-card-fade'] });
      }
    }

    let cardFade = quotaBtn?.getAttribute('data-card-fade');
    if (cardFade !== '0' && cardFade !== '1') {
      cardFade = window.__ag_quota_bar_card_fade === false ? '0' : '1';
    }
    if (wrap.dataset.cardFade !== cardFade) {
      wrap.dataset.cardFade = btn.dataset.cardFade = cardFade;
    }
  }

  function isHorizontalFlexRow(el) {
    if (!el || el.nodeType !== 1) return false;
    try {
      if (typeof window.getComputedStyle === 'function') {
        const cs = window.getComputedStyle(el);
        if (cs) {
          const display = (cs.display || '').toLowerCase();
          const dir = (cs.flexDirection || '').toLowerCase();
          if (display === 'flex' || display === 'inline-flex') {
            return dir === 'row' || dir === 'row-reverse' || !dir;
          }
          if (display && display !== 'block' && display !== 'contents') {
            return false;
          }
        }
      }
    } catch {}
    const cls = el.classList;
    if (cls && (cls.contains('flex') || cls.contains('inline-flex'))) {
      return !(cls.contains('flex-col') || cls.contains('flex-col-reverse'));
    }
    return false;
  }

  function resolveSidebarMountTarget(settingsBtn) {
    if (!settingsBtn?.parentElement) return null;
    const directParent = settingsBtn.parentElement;
    let anchor = settingsBtn;
    let parent = directParent;
    for (
      let hops = 0;
      hops < 4 && parent && parent !== document.body && parent !== document.documentElement && isHorizontalFlexRow(parent);
      hops += 1
    ) {
      const nextParent = parent.parentElement;
      if (!nextParent || nextParent === document.body || nextParent === document.documentElement) {
        return { parent: directParent, anchor: settingsBtn };
      }
      anchor = parent;
      parent = nextParent;
    }
    return { parent, anchor };
  }

  function isOtherSidebarCard(el) {
    if (!el || el === wrap) return false;
    const id = el.id || '';
    return id === 'ag-sidebar-quota-wrap'
      || el.getAttribute?.('data-ag-quota-ui') !== null
      || el.getAttribute?.('data-ag-sidebar-card') !== null
      || /(?:quota|usage|credit|card|widget)/i.test(id);
  }

  function mount() {
    const settingsBtn = document.querySelector('[data-testid="settings-button"]');
    const target = resolveSidebarMountTarget(settingsBtn);
    const parent = target?.parent ?? null;
    if (parent !== observedParent) {
      observer.disconnect();
      observedParent = parent;
      if (parent) {
        setCompact(parent.getBoundingClientRect().width);
        observer.observe(parent);
      } else {
        wrap.remove();
      }
    }
    if (!parent) return false;
    let anchor = target.anchor;
    for (let cursor = anchor.previousElementSibling; cursor; cursor = cursor.previousElementSibling) {
      if (cursor === wrap) continue;
      if (isOtherSidebarCard(cursor)) anchor = cursor;
      else break;
    }
    if (wrap.parentElement !== parent || wrap.nextElementSibling !== anchor) {
      parent.insertBefore(wrap, anchor);
    }
    return wrap.isConnected;
  }

  function stopFastMount() {
    clearInterval(fastMountTimer);
    fastMountTimer = undefined;
  }

  function startFastMount() {
    const deadline = Date.now() + 15000;
    fastMountTimer = setInterval(() => {
      if (Date.now() >= deadline) {
        stopFastMount();
        return;
      }
      mounted = mount();
      if (mounted) {
        syncCardFade();
        stopFastMount();
      }
    }, 120);
  }

  function maintainMount() {
    const wasMounted = mounted;
    mounted = mount();
    syncCardFade();
    if (mounted) stopFastMount();
    else if (wasMounted) startFastMount();
  }

  function onVisibilityChange() {
    if (document.hidden) return;
    maintainMount();
    renderCountdown();
    if (!lastSync || (retryCount > 0 && retryCount < maxFastRetries) || Date.now() - lastSync > 30000) {
      void sync();
    }
  }

  function onClick() {
    void sync(true);
  }

  function onPointerDown() {
    clearTimeout(pressedTimer);
    btn.dataset.pressed = '1';
    pressedTimer = setTimeout(() => delete btn.dataset.pressed, 150);
  }

  try {
    applyQuota(JSON.parse(window.localStorage.getItem(cacheKey)));
  } catch (error) {
    console.warn('Codex quota cache could not be read:', error);
  }
  render();
  maintainMount();
  if (!mounted) startFastMount();
  const mountTimer = setInterval(() => {
    if (!document.hidden) maintainMount();
  }, 2000);
  const countdownTimer = setInterval(renderCountdown, 30000);
  document.addEventListener('visibilitychange', onVisibilityChange);
  btn.addEventListener('click', onClick);
  btn.addEventListener('pointerenter', syncCardFade);
  btn.addEventListener('pointerdown', onPointerDown);

  function teardown() {
    if (disposed) return;
    disposed = true;
    clearInterval(mountTimer);
    clearInterval(countdownTimer);
    stopFastMount();
    clearTimeout(syncTimer);
    clearTimeout(noticeTimer);
    clearTimeout(loadingTimer);
    clearTimeout(pressedTimer);
    delete btn.dataset.loading;
    delete btn.dataset.pressed;
    if (request) {
      cancelRequest(request);
      request = null;
    }
    observer.disconnect();
    cardFadeObserver.disconnect();
    observedQuotaBtn = null;
    document.removeEventListener('visibilitychange', onVisibilityChange);
    btn.removeEventListener('click', onClick);
    btn.removeEventListener('pointerenter', syncCardFade);
    btn.removeEventListener('pointerdown', onPointerDown);
    wrap.remove();
    if (window.__ag_desk_teardown_codex_quota_fn === teardown) {
      delete window.__ag_desk_teardown_codex_quota_fn;
    }
  }

  window.__ag_desk_teardown_codex_quota_fn = teardown;
  ctx?.onCleanup?.(teardown);
  void sync();
})(typeof ctx !== 'undefined' ? ctx : (typeof boot !== 'undefined' ? boot : {}));
