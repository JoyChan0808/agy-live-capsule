export const overlayBundle = String.raw`(() => {
  const ROOT_ID = 'agy-live-capsule-root';
  const PORTAL_ID = 'agy-live-capsule-portal';
  const VERSION = '__AGY_CAPSULE_VERSION__';
  const FORCE = __AGY_CAPSULE_FORCE__;
  const API = 'http://127.0.0.1:__AGY_CAPSULE_PORT__';

  try { window.__AGUsageMonitorOverlay?.dispose?.(); } catch {}
  try { delete window.__AGUsageMonitorOverlay; delete window.__AGUsageMonitorBridge; } catch {}
  document.querySelectorAll('#ag-usage-monitor-capsule,#ag-usage-monitor-portal').forEach((el) => el.remove());

  if (!FORCE && window.__agyLiveCapsuleVer === VERSION && document.getElementById(ROOT_ID)) {
    return 'already-mounted';
  }

  window.__agyLiveCapsuleStop?.();
  document.querySelectorAll('#' + ROOT_ID + ',#' + PORTAL_ID).forEach((el) => el.remove());

  let state = {
    projects: null,
    daily: null,
    today: null,
    yesterday: null,
    dayBefore: null,
    allTimeTotalTokens: 0,
    allTimeTotalCostUsd: 0,
    projectsLoading: false,
    error: false,
    updatedAt: null,
  };
  let isOpen = false;
  let activeTab = 'live'; // 'live' | 'history' | 'projects'
  let hoveredDate = null;
  let selectedDate = null;
  let searchQuery = '';
  const expandedProjects = new Set();
  let lastUrl = location.href;

  const esc = (v) =>
    String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const fmtYi = (n, compact = false) => {
    if (n == null || !Number.isFinite(Number(n))) return '--';
    const x = Number(n);
    if (x === 0) return '0 亿';
    const yi = x / 1e8;
    if (yi >= 100) return yi.toFixed(1) + ' 亿';
    if (yi >= 0.01) return yi.toFixed(2) + ' 亿';
    if (compact) return yi.toFixed(3) + ' 亿';
    return yi.toFixed(4) + ' 亿';
  };

  const fmtCtx = (n) => {
    if (n == null || !Number.isFinite(Number(n))) return '--';
    const x = Number(n);
    if (x >= 1e6) return (x / 1e6).toFixed(2) + 'M';
    if (x >= 1e3) return (x / 1e3).toFixed(1) + 'k';
    return String(Math.round(x));
  };

  const fmtUsd = (n) => {
    if (n == null || !Number.isFinite(Number(n))) return '--';
    const x = Number(n);
    if (x === 0) return '$0.00';
    if (x < 0.01) return '$' + x.toFixed(4);
    if (x < 1) return '$' + x.toFixed(3);
    return '$' + x.toFixed(2);
  };
  const fmtUnitPrice = (u) => (u ? '入$' + u.input + ' / 缓$' + u.cache + ' / 出$' + u.output + ' (/1M)' : '');
  const fmtReset = (iso) => {
    if (!iso) return '--';
    const ms = new Date(iso).getTime() - Date.now();
    if (!Number.isFinite(ms)) return '--';
    const m = Math.max(0, Math.floor(ms / 60000));
    if (m >= 1440) return Math.floor(m / 1440) + 'd ' + Math.floor((m % 1440) / 60) + 'h 后重置';
    return Math.floor(m / 60) + 'h ' + (m % 60) + 'm 后重置';
  };
  const fmtTime = (ms) => {
    if (!ms) return '';
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  };
  const localDateKey = (ms) => {
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  };
  const dayTag = (dateStr) => {
    if (!dateStr) return '';
    if (state.today?.date === dateStr) return '今天';
    if (state.yesterday?.date === dateStr) return '昨天';
    if (state.dayBefore?.date === dateStr) return '前天';
    return '';
  };

  function buildHeatmapWeeks(daily) {
    const byDate = new Map((daily || []).map((d) => [d.date, d]));
    const empty = (date) => ({
      date,
      calls: 0,
      totalTokens: 0,
      cacheReadTokens: 0,
      uncachedInputTokens: 0,
      outputTokens: 0,
      cacheHitPct: null,
      costUsd: 0,
      sessions: [],
    });

    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const todayKey = localDateKey(today.getTime());
    const endDow = today.getDay();
    const gridEndMs = today.getTime() + (6 - endDow) * 86400000;

    let minWeeks = 24;
    const dates = (daily || []).map((d) => d.date).filter(Boolean).sort();
    let startMs = gridEndMs - (minWeeks * 7 - 1) * 86400000;
    if (dates.length) {
      const earliest = new Date(dates[0] + 'T12:00:00');
      if (!Number.isNaN(earliest.getTime())) {
        const earliestSundayMs = earliest.getTime() - earliest.getDay() * 86400000;
        if (earliestSundayMs < startMs) startMs = earliestSundayMs;
      }
    }

    const weeks = [];
    let maxTokens = 0;
    for (let wMs = startMs; wMs <= gridEndMs; wMs += 7 * 86400000) {
      const days = [];
      for (let dow = 0; dow < 7; dow++) {
        const dMs = wMs + dow * 86400000;
        const k = localDateKey(dMs);
        const isFuture = k > todayKey;
        const data = byDate.get(k) || empty(k);
        if (!isFuture && data.totalTokens > maxTokens) maxTokens = data.totalTokens;
        days.push({ ...data, isFuture, isToday: k === todayKey });
      }
      weeks.push(days);
    }
    return { weeks, maxTokens, byDate };
  }

  function heatLevel(tokens, maxTokens) {
    if (!tokens || tokens <= 0 || maxTokens <= 0) return 0;
    const ratio = tokens / maxTokens;
    if (ratio >= 0.75) return 4;
    if (ratio >= 0.45) return 3;
    if (ratio >= 0.2) return 2;
    return 1;
  }

  function getHost() {
    let h = document.getElementById(ROOT_ID);
    if (h) return h;
    h = document.createElement('div');
    h.id = ROOT_ID;
    h.style.cssText = '-webkit-app-region:no-drag;display:inline-flex;align-items:center;position:relative;margin-right:8px;z-index:2147483000;';
    const titlebar = document.querySelector('[class*="@container/titlebar"]');
    const rightGroup =
      titlebar &&
      [...titlebar.children].reverse().find((x) => {
        const cls = String(x.className || '');
        return cls.includes('flex') && cls.includes('items-center') && cls.includes('justify-end');
      });
    if (rightGroup) rightGroup.prepend(h);
    else {
      h.style.cssText += 'position:fixed;top:6px;right:150px;';
      document.body.appendChild(h);
    }
    const sr = h.attachShadow({ mode: 'open' });
    sr.innerHTML = [
      '<style>',
      ':host{font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",system-ui,sans-serif;font-size:12px;color:var(--foreground,#18181b);user-select:none}',
      'button{all:unset;cursor:pointer;box-sizing:border-box}',
      '.cap{display:inline-flex;align-items:center;gap:8px;height:26px;padding:0 11px;border-radius:999px;background:var(--secondary,rgba(128,128,128,.1));border:1px solid var(--border,rgba(128,128,128,.2));transition:all .18s ease}',
      '.cap:hover{background:var(--muted,rgba(139,92,246,.12));border-color:rgba(139,92,246,.55);box-shadow:0 0 12px rgba(139,92,246,.15)}',
      '.m{display:inline-flex;align-items:center;gap:4px;white-space:nowrap;font-weight:500;font-variant-numeric:tabular-nums;letter-spacing:-.01em}',
      '.sep{width:1px;height:10px;background:var(--border,rgba(128,128,128,.25))}',
      '.ring{width:12px;height:12px;border-radius:50%;display:inline-block;flex:none;background:conic-gradient(currentColor calc(var(--p)*1%),rgba(128,128,128,.22) 0);-webkit-mask:radial-gradient(transparent 48%,#000 53%);mask:radial-gradient(transparent 48%,#000 53%)}',
      '.good{color:#10b981}.ctx{color:#7c3aed}.warn{color:#f59e0b}.bad{color:#ef4444}.dim{opacity:.6}',
      '.spin{opacity:.5}',
      '</style>',
      '<button class="cap" title="左键查看详情与热力表 · 右键强制刷新"></button>',
    ].join('');
    const btn = sr.querySelector('button');
    btn.onclick = (e) => {
      e.stopPropagation();
      isOpen = !isOpen;
      if (isOpen) {
        ensurePortal();
        renderPortal();
        loadStatus(false);
        loadProjects(false);
      } else {
        closePortal();
      }
    };
    btn.oncontextmenu = (e) => {
      e.preventDefault();
      e.stopPropagation();
      btn.classList.add('spin');
      Promise.all([loadStatus(true), isOpen ? loadProjects(true) : Promise.resolve()]).finally(() => {
        btn.classList.remove('spin');
      });
    };
    return h;
  }

  function renderCapsule() {
    const btn = getHost().shadowRoot.querySelector('button');
    if (state.error && !state.fiveHour && !state.weekly) {
      btn.innerHTML = '<span class="m warn">连接中...</span>';
      return;
    }
    const fh = state.fiveHour;
    const wk = state.weekly;
    const ch = state.latestCacheHitPct;
    const cx = state.contextPct;

    const qTone = (v) => (v == null ? 'dim' : v < 10 ? 'bad' : v < 20 ? 'warn' : 'good');
    const cTone = (v) => (v == null ? 'dim' : v >= 80 ? 'good' : v >= 40 ? 'warn' : 'bad');
    const xTone = (v) => (v == null ? 'dim' : v >= 88 ? 'bad' : v >= 70 ? 'warn' : 'ctx');
    const ring = (v) => '<i class="ring" style="--p:' + (v == null ? 0 : Math.max(0, Math.min(100, v))) + '"></i>';

    btn.innerHTML = [
      '<span class="m ' + qTone(fh?.remainingPct) + '">' + ring(fh?.remainingPct) + 'G5h ' + (fh?.remainingIntPct ?? '--') + '%</span>',
      '<span class="sep"></span>',
      '<span class="m ' + qTone(wk?.remainingPct) + '">' + ring(wk?.remainingPct) + 'G周 ' + (wk?.remainingIntPct ?? '--') + '%</span>',
      '<span class="sep"></span>',
      '<span class="m ' + cTone(ch) + '">缓存 ' + (ch == null ? '--' : Math.round(ch)) + '%</span>',
      '<span class="sep"></span>',
      '<span class="m ' + xTone(cx) + '">' + ring(cx) + '上下文 ' + (cx == null ? '--' : Math.round(cx)) + '%</span>',
    ].join('');
  }

  function closePortal() {
    document.getElementById(PORTAL_ID)?.remove();
  }

  function ensurePortal() {
    let portal = document.getElementById(PORTAL_ID);
    if (portal) return portal;
    const rect = getHost().getBoundingClientRect();
    portal = document.createElement('div');
    portal.id = PORTAL_ID;
    const left = Math.max(12, Math.min(window.innerWidth - 510, rect.right - 498));
    const top = Math.max(36, rect.bottom + 8);
    portal.style.cssText =
      'position:fixed;left:' + left + 'px;top:' + top + 'px;width:498px;max-height:650px;z-index:2147483001;-webkit-app-region:no-drag;';
    const sr = portal.attachShadow({ mode: 'open' });
    sr.innerHTML = [
      '<style>',
      ':host{font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",system-ui,sans-serif;font-size:12.5px;color:#e4e4e7;-webkit-font-smoothing:antialiased}',
      '*{box-sizing:border-box}',
      '@keyframes pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.45;transform:scale(.82)}}',
      '.card{background:linear-gradient(168deg,rgba(20,20,30,.97) 0%,rgba(11,11,17,.99) 100%);backdrop-filter:blur(28px) saturate(140%);border:1px solid rgba(255,255,255,.1);border-radius:16px;box-shadow:0 24px 64px rgba(0,0,0,.62),0 0 0 1px rgba(139,92,246,.12),inset 0 1px 0 rgba(255,255,255,.09);overflow:hidden;display:flex;flex-direction:column;max-height:650px}',
      '.hdr{display:flex;align-items:center;justify-content:space-between;padding:12px 16px 10px;border-bottom:1px solid rgba(255,255,255,.06);background:radial-gradient(ellipse at 10% 0%,rgba(139,92,246,.14),transparent 60%)}',
      '.hdr-l{display:flex;align-items:center;gap:9px}',
      '.brand-icon{width:22px;height:22px;border-radius:7px;background:linear-gradient(135deg,#7c3aed,#38bdf8);display:inline-flex;align-items:center;justify-content:center;box-shadow:0 2px 10px rgba(124,58,237,.4)}',
      '.brand-title{font-weight:600;font-size:13.5px;letter-spacing:-.01em;color:#fafafa}',
      '.live-pill{display:inline-flex;align-items:center;gap:4px;font-size:10px;font-weight:600;letter-spacing:.04em;padding:2px 7px;border-radius:99px;background:rgba(16,185,129,.12);color:#34d399;border:1px solid rgba(16,185,129,.22)}',
      '.live-pill i{width:5px;height:5px;border-radius:50%;background:#34d399;animation:pulse 2s infinite}',
      '.ts{font-size:11px;font-weight:400;color:#71717a;font-variant-numeric:tabular-nums}',
      '.hdr-r{display:flex;align-items:center;gap:6px}',
      '.ibtn{all:unset;cursor:pointer;width:26px;height:26px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.06);color:#a1a1aa;transition:all .16s ease}',
      '.ibtn:hover{background:rgba(255,255,255,.11);border-color:rgba(255,255,255,.16);color:#fafafa}',
      '.tabs-wrap{padding:10px 16px 0}',
      '.tabs{display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px;padding:3px;border-radius:10px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.06)}',
      '.tab{all:unset;cursor:pointer;text-align:center;padding:6px 10px;border-radius:7.5px;font-size:12px;font-weight:500;color:#a1a1aa;transition:all .18s ease}',
      '.tab:hover{color:#f4f4f5}',
      '.tab.active{color:#fff;font-weight:600;background:linear-gradient(135deg,rgba(124,58,237,.9),rgba(99,102,241,.85));box-shadow:0 2px 10px rgba(124,58,237,.32),inset 0 1px 0 rgba(255,255,255,.18)}',
      '.body{padding:13px 16px 15px;overflow-y:auto;display:flex;flex-direction:column;gap:12px}',
      '.body::-webkit-scrollbar{width:5px}.body::-webkit-scrollbar-thumb{background:rgba(255,255,255,.14);border-radius:99px}',
      '.page{display:none;flex-direction:column;gap:12px}',
      '.page.active{display:flex}',
      '.sec-t{font-size:11px;font-weight:600;letter-spacing:.03em;text-transform:uppercase;color:#71717a;margin-bottom:7px;display:flex;align-items:center;justify-content:space-between}',
      '.grid2{display:grid;grid-template-columns:1fr 1fr;gap:9px}',
      '.grid3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px}',
      '.box{background:rgba(255,255,255,.032);border:1px solid rgba(255,255,255,.075);border-radius:11px;padding:11px 12px;box-shadow:inset 0 1px 0 rgba(255,255,255,.03);transition:border-color .16s ease,background .16s ease}',
      '.box.click{cursor:pointer}.box.click:hover{border-color:rgba(167,139,250,.45);background:rgba(139,92,246,.07)}',
      '.hero{display:flex;align-items:center;gap:16px;padding:14px 15px;background:radial-gradient(circle at 12% 20%,rgba(139,92,246,.2),transparent 58%),radial-gradient(circle at 92% 85%,rgba(56,189,248,.12),transparent 50%),rgba(255,255,255,.035);border:1px solid rgba(167,139,250,.22);border-radius:13px;box-shadow:inset 0 1px 0 rgba(255,255,255,.08)}',
      '.hero-ring{width:74px;height:74px;border-radius:50%;flex:none;display:flex;align-items:center;justify-content:center;position:relative;background:conic-gradient(#a78bfa 0%, #7c3aed calc(var(--p)*0.6%), #38bdf8 calc(var(--p)*1%), rgba(255,255,255,.08) 0);box-shadow:0 0 22px rgba(139,92,246,.28)}',
      '.hero-ring::after{content:"";position:absolute;inset:7px;border-radius:50%;background:#12121b;box-shadow:inset 0 1px 3px rgba(0,0,0,.6)}',
      '.hero-pct{position:relative;z-index:1;text-align:center;line-height:1.15}',
      '.hero-pct b{font-size:17px;font-weight:700;color:#fafafa;display:block;font-variant-numeric:tabular-nums}',
      '.hero-pct span{font-size:9.5px;color:#a1a1aa;letter-spacing:.02em}',
      '.hero-info{flex:1;min-width:0}',
      '.hero-num{display:flex;align-items:center;gap:8px;font-size:25px;font-weight:800;letter-spacing:-.025em;font-variant-numeric:tabular-nums;background:linear-gradient(180deg,#ffffff 20%,#cbd5e1 100%);-webkit-background-clip:text;-webkit-text-fill-color:transparent}',
      '.vdot{width:8px;height:8px;border-radius:50%;background:linear-gradient(135deg,#c084fc,#38bdf8);box-shadow:0 0 10px rgba(168,85,247,.8);flex:none}',
      '.hero-bar{height:6px;border-radius:99px;background:rgba(255,255,255,.07);overflow:hidden;margin-top:8px}',
      '.hero-bar>i{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,#7c3aed,#a855f7,#38bdf8)}',
      '.hero-sub{display:flex;justify-content:space-between;font-size:11px;color:#a1a1aa;margin-top:7px;font-variant-numeric:tabular-nums}',
      '.big{font-size:19px;font-weight:700;letter-spacing:-.02em;font-variant-numeric:tabular-nums;color:#fafafa;margin-top:2px}',
      '.med{font-size:15px;font-weight:700;letter-spacing:-.015em;font-variant-numeric:tabular-nums;color:#fafafa;margin-top:2px}',
      '.sub{font-size:11px;color:#9ca3af;margin-top:3px}',
      '.bar{height:4.5px;border-radius:99px;background:rgba(255,255,255,.08);overflow:hidden;margin-top:7px}',
      '.bar>i{display:block;height:100%;border-radius:99px;background:currentColor;transition:width .25s ease}',
      '.good{color:#34d399}.ctx{color:#a78bfa}.cyan{color:#38bdf8}.warn{color:#fbbf24}.bad{color:#f87171}',
      '.row-kv{display:flex;justify-content:space-between;align-items:center;font-size:12px;margin-top:6px;gap:8px;color:#d4d4d8}',
      '.row-kv span:first-child{color:#a1a1aa}',
      '.divider{height:1px;background:rgba(255,255,255,.06);margin:8px 0 4px}',
      '.hm-wrap{padding:11px 12px}',
      '.hm-scroll{overflow-x:auto;padding-bottom:4px}',
      '.hm-scroll::-webkit-scrollbar{height:4px}.hm-scroll::-webkit-scrollbar-thumb{background:rgba(167,139,250,.28);border-radius:99px}',
      '.hm-months{display:flex;gap:3.5px;margin-left:22px;margin-bottom:5px;font-size:9.5px;color:#71717a;height:13px}',
      '.hm-mcell{width:13.5px;flex:none;white-space:nowrap}',
      '.hm-main{display:flex;gap:4px}',
      '.hm-dow{display:flex;flex-direction:column;gap:3.5px;font-size:9.5px;color:#52525b;width:18px;flex:none}',
      '.hm-dow span{height:13.5px;line-height:13.5px}',
      '.hm-grid{display:flex;gap:3.5px}',
      '.hm-col{display:flex;flex-direction:column;gap:3.5px}',
      '.hm-cell{width:13.5px;height:13.5px;border-radius:3.5px;cursor:pointer;transition:transform .12s ease,box-shadow .15s ease;border:1px solid rgba(255,255,255,.04)}',
      '.hm-cell.fut{opacity:.14;cursor:default;pointer-events:none}',
      '.hm-cell.l0{background:rgba(255,255,255,.045)}',
      '.hm-cell.l1{background:#3b1d7a;border-color:rgba(167,139,250,.22)}',
      '.hm-cell.l2{background:#6328c9;border-color:rgba(196,181,253,.28)}',
      '.hm-cell.l3{background:#8b5cf6;border-color:rgba(221,214,254,.45);box-shadow:0 0 8px rgba(139,92,246,.4)}',
      '.hm-cell.l4{background:linear-gradient(135deg,#c084fc,#38bdf8);border-color:rgba(255,255,255,.7);box-shadow:0 0 12px rgba(192,132,252,.65)}',
      '.hm-cell.sel,.hm-cell:hover{transform:scale(1.18);box-shadow:0 0 0 1.5px #fff,0 0 12px rgba(168,85,247,.75);z-index:2}',
      '.hm-cell.pin{box-shadow:0 0 0 1.5px #38bdf8,0 0 14px rgba(56,189,248,.85)}',
      '.hm-foot{display:flex;align-items:center;justify-content:space-between;margin-top:7px;font-size:10.5px;color:#71717a}',
      '.legend{display:inline-flex;align-items:center;gap:3.5px}',
      '.legend i{width:10px;height:10px;border-radius:2.5px;display:inline-block}',
      '.tip{margin-top:9px;padding:9px 11px;border-radius:10px;background:rgba(10,10,16,.75);border:1px solid rgba(167,139,250,.22);font-size:11.5px;display:flex;flex-direction:column;gap:5px;font-variant-numeric:tabular-nums}',
      '.tip-top{display:flex;justify-content:space-between;align-items:center;font-weight:600;color:#fafafa}',
      '.tip-sub{display:flex;justify-content:space-between;align-items:center;font-size:11px;color:#a1a1aa}',
      '.day-pop{background:rgba(16,16,24,.92);border:1px solid rgba(56,189,248,.32);border-radius:11px;overflow:hidden;box-shadow:0 10px 28px rgba(0,0,0,.4)}',
      '.day-pop-hdr{display:flex;align-items:center;justify-content:space-between;padding:9px 12px;background:linear-gradient(90deg,rgba(124,58,237,.16),rgba(56,189,248,.1));border-bottom:1px solid rgba(255,255,255,.07)}',
      '.day-pop-body{padding:9px 12px;display:flex;flex-direction:column;gap:6px}',
      '.dlist,.plist{display:flex;flex-direction:column;gap:7px}',
      '.item{border:1px solid rgba(255,255,255,.075);border-radius:10px;overflow:hidden;background:rgba(255,255,255,.028);transition:border-color .15s ease}',
      '.item:hover{border-color:rgba(167,139,250,.28)}',
      '.ihdr{padding:9px 11px;cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:10px}',
      '.ihdr:hover{background:rgba(255,255,255,.03)}',
      '.iname{font-weight:600;color:#f4f4f5;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:flex;align-items:center;gap:6px}',
      '.tag{font-size:10px;padding:1.5px 6px;border-radius:5px;background:rgba(139,92,246,.2);color:#d8b4fe;border:1px solid rgba(167,139,250,.25);font-weight:600}',
      '.imeta{font-size:11px;color:#8b8b99;margin-top:3px;font-variant-numeric:tabular-nums}',
      '.iright{display:flex;flex-direction:column;align-items:flex-end;gap:3px;flex:none}',
      '.badge{padding:2px 8px;border-radius:999px;font-weight:600;font-size:11.5px;background:rgba(139,92,246,.14);border:1px solid rgba(167,139,250,.2);white-space:nowrap;font-variant-numeric:tabular-nums}',
      '.pcost{font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;color:#d4d4d8}',
      '.dbar{height:3.5px;border-radius:99px;background:rgba(255,255,255,.07);overflow:hidden;margin-top:6px}',
      '.dbar>i{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,#7c3aed,#38bdf8)}',
      '.clist{border-top:1px solid rgba(255,255,255,.06);padding:8px 11px;display:flex;flex-direction:column;gap:6px;background:rgba(0,0,0,.22)}',
      '.crow{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:11.5px}',
      '.ctitle{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;color:#d4d4d8}',
      '.cnum{white-space:nowrap;font-variant-numeric:tabular-nums;color:#a1a1aa}',
      '.search{width:100%;padding:7px 11px;border-radius:9px;border:1px solid rgba(255,255,255,.09);background:rgba(255,255,255,.04);color:#fafafa;font-size:12px;outline:none;margin-bottom:8px;transition:border-color .15s}',
      '.search::placeholder{color:#71717a}',
      '.search:focus{border-color:rgba(167,139,250,.6);background:rgba(255,255,255,.06)}',
      '.sbtn{all:unset;cursor:pointer;font-size:11px;padding:3px 9px;border-radius:7px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.08);color:#d4d4d8;font-weight:500;transition:all .15s}',
      '.sbtn:hover{background:rgba(139,92,246,.22);border-color:rgba(167,139,250,.4);color:#fff}',
      '</style>',
      '<div class="card">',
      '  <div class="hdr">',
      '    <div class="hdr-l">',
      '      <span class="brand-icon"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L2 19h20L12 2z"/></svg></span>',
      '      <span class="brand-title">Antigravity Telemetry</span>',
      '      <span class="live-pill"><i></i>LIVE</span>',
      '      <span class="ts" data-ts></span>',
      '    </div>',
      '    <div class="hdr-r">',
      '      <button class="ibtn" data-r title="强制刷新"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg></button>',
      '      <button class="ibtn" data-x title="关闭"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>',
      '    </div>',
      '  </div>',
      '  <div class="tabs-wrap"><div class="tabs">',
      '    <button class="tab" data-tab="live">实时监控</button>',
      '    <button class="tab" data-tab="history">每日热力</button>',
      '    <button class="tab" data-tab="projects">项目缓存</button>',
      '  </div></div>',
      '  <div class="body">',
      '    <div class="page" data-page="live">',
      '      <div><div class="sec-t"><span>Gemini 额度</span></div><div class="grid2" data-quotas></div></div>',
      '      <div><div class="sec-t"><span>当前会话</span><span class="ts" data-model></span></div><div class="box" data-session></div></div>',
      '      <div class="box click" data-go-history></div>',
      '    </div>',
      '    <div class="page" data-page="history">',
      '      <div class="hero" data-hero></div>',
      '      <div class="box hm-wrap">',
      '        <div class="sec-t" style="margin-bottom:6px"><span>每日热力矩阵 · 悬停总计 · 点击展开明细</span><button class="sbtn" data-rh>刷新</button></div>',
      '        <div class="hm-scroll" data-heatmap></div>',
      '        <div class="hm-foot">',
      '          <span>全量永久记录 · 单位：亿 Token</span>',
      '          <span class="legend">少<i class="hm-cell l0"></i><i class="hm-cell l1"></i><i class="hm-cell l2"></i><i class="hm-cell l3"></i><i class="hm-cell l4"></i>多</span>',
      '        </div>',
      '        <div class="tip" data-tip></div>',
      '      </div>',
      '    </div>',
      '    <div class="page" data-page="projects">',
      '      <div>',
      '        <div class="sec-t"><span>历史项目缓存与总价</span><button class="sbtn" data-rp>刷新统计</button></div>',
      '        <input class="search" data-search placeholder="搜索项目名称或路径..." />',
      '        <div class="plist" data-projects></div>',
      '      </div>',
      '    </div>',
      '  </div>',
      '</div>',
    ].join('');

    sr.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.onclick = () => {
        activeTab = btn.getAttribute('data-tab');
        renderPortal();
        if ((activeTab === 'history' || activeTab === 'projects') && !state.daily) loadProjects(false);
      };
    });
    sr.querySelector('[data-go-history]').onclick = () => {
      activeTab = 'history';
      renderPortal();
      if (!state.daily) loadProjects(false);
    };
    sr.querySelector('[data-r]').onclick = () => {
      loadStatus(true);
      loadProjects(true);
    };
    sr.querySelector('[data-rp]').onclick = () => loadProjects(true);
    sr.querySelector('[data-rh]').onclick = () => loadProjects(true);
    sr.querySelector('[data-x]').onclick = () => {
      isOpen = false;
      closePortal();
    };
    const inp = sr.querySelector('[data-search]');
    inp.value = searchQuery;
    inp.oninput = (e) => {
      searchQuery = e.target.value;
      renderProjectsPage();
    };
    sr.querySelector('[data-tip]').onclick = (e) => {
      if (e.target.closest('[data-close-day]')) {
        selectedDate = null;
        renderHistoryPage();
      }
    };
    sr.querySelector('[data-projects]').onclick = (e) => {
      const hdr = e.target.closest('[data-pkey]');
      if (!hdr) return;
      const key = hdr.getAttribute('data-pkey');
      if (expandedProjects.has(key)) expandedProjects.delete(key);
      else expandedProjects.add(key);
      renderProjectsPage();
    };
    document.body.appendChild(portal);
    return portal;
  }

  function renderPortal() {
    const portal = document.getElementById(PORTAL_ID);
    if (!portal) return;
    const sr = portal.shadowRoot;
    sr.querySelector('[data-ts]').textContent = state.updatedAt ? fmtTime(state.updatedAt) : '';
    sr.querySelectorAll('[data-tab]').forEach((b) =>
      b.classList.toggle('active', b.getAttribute('data-tab') === activeTab)
    );
    sr.querySelectorAll('[data-page]').forEach((p) =>
      p.classList.toggle('active', p.getAttribute('data-page') === activeTab)
    );
    renderLivePage();
    renderHistoryPage();
    renderProjectsPage();
  }

  function renderLivePage() {
    const portal = document.getElementById(PORTAL_ID);
    if (!portal) return;
    const sr = portal.shadowRoot;
    sr.querySelector('[data-model]').textContent = state.model ? String(state.model) : '';

    const fh = state.fiveHour;
    const wk = state.weekly;
    const qTone = (v) => (v == null ? '' : v < 10 ? 'bad' : v < 20 ? 'warn' : 'good');
    const cTone = (v) => (v == null ? '' : v >= 80 ? 'good' : v >= 40 ? 'warn' : 'bad');
    const xTone = (v) => (v == null ? '' : v >= 88 ? 'bad' : v >= 70 ? 'warn' : 'ctx');

    sr.querySelector('[data-quotas]').innerHTML = [
      '<div class="box ' + qTone(fh?.remainingPct) + '"><div class="sub" style="margin-top:0">5h 剩余额度</div><div class="big">' + (fh?.remainingPct ?? '--') + '%</div><div class="bar"><i style="width:' + (fh?.remainingPct ?? 0) + '%"></i></div><div class="sub">' + esc(fmtReset(fh?.resetTime)) + '</div></div>',
      '<div class="box ' + qTone(wk?.remainingPct) + '"><div class="sub" style="margin-top:0">周剩余额度</div><div class="big">' + (wk?.remainingPct ?? '--') + '%</div><div class="bar"><i style="width:' + (wk?.remainingPct ?? 0) + '%"></i></div><div class="sub">' + esc(fmtReset(wk?.resetTime)) + '</div></div>',
    ].join('');

    const cx = state.contextPct;
    const ch = state.latestCacheHitPct;
    const sch = state.sessionCacheHitPct;
    const uText = fmtUnitPrice(state.unitPrice);
    sr.querySelector('[data-session]').innerHTML = [
      '<div class="row-kv" style="margin-top:0"><span>上下文占用</span><b class="' + xTone(cx) + '">' + fmtCtx(state.contextUsedTokens) + ' / ' + fmtCtx(state.contextMaxTokens) + ' (' + (cx == null ? '--' : cx) + '%)</b></div>',
      '<div class="bar ' + xTone(cx) + '"><i style="width:' + (cx ?? 0) + '%"></i></div>',
      '<div class="divider"></div>',
      '<div class="row-kv"><span>本会话总 Token</span><b class="ctx">' + fmtYi(state.totalTokens) + '</b></div>',
      '<div class="row-kv"><span>本次费用（单步）</span><b>' + fmtUsd(state.latestStepCostUsd) + '</b></div>',
      '<div class="row-kv"><span>本会话总价</span><b>' + fmtUsd(state.sessionTotalCostUsd) + (state.sessionSavedUsd ? ' <span class="good">(省 ' + fmtUsd(state.sessionSavedUsd) + ')</span>' : '') + '</b></div>',
      uText ? '<div class="row-kv"><span>模型参考单价</span><span class="sub" style="margin:0">' + esc(uText) + '</span></div>' : '',
      '<div class="divider"></div>',
      '<div class="row-kv"><span>最新 / 累计缓存命中率</span><span><b class="' + cTone(ch) + '">' + (ch == null ? '--' : ch + '%') + '</b> / <b class="' + cTone(sch) + '">' + (sch == null ? '--' : sch + '%') + '</b></span></div>',
      '<div class="row-kv"><span>缓存读 / 未缓存 / 输出</span><span>' + fmtYi(state.cacheReadTokens, true) + ' / ' + fmtYi(state.uncachedInputTokens, true) + ' / ' + fmtYi(state.outputTokens, true) + '</span></div>',
    ].join('');

    const td = state.today;
    const yd = state.yesterday;
    sr.querySelector('[data-go-history]').innerHTML =
      '<div class="row-kv" style="margin-top:0"><span>今日 <b style="color:#fafafa">' +
      fmtYi(td?.totalTokens ?? 0) +
      '</b> (' +
      fmtUsd(td?.costUsd ?? 0) +
      ') · 昨日 <b style="color:#fafafa">' +
      fmtYi(yd?.totalTokens ?? 0) +
      '</b></span><span class="ctx" style="font-weight:600">每日热力 →</span></div>';
  }

  function renderDayTooltip(sr, d, showDetails = false) {
    const tipEl = sr.querySelector('[data-tip]');
    if (!d) {
      tipEl.innerHTML = '<div class="sub" style="margin:0">将鼠标移到上方热力方块查看当日总计，点击展开当天明细</div>';
      return;
    }
    const tag = dayTag(d.date);
    const cTone = (v) => (v == null ? '' : v >= 80 ? 'good' : v >= 40 ? 'warn' : 'bad');
    const detailsHtml = showDetails
      ? '<div class="divider" style="margin:4px 0"></div>' +
        (d.sessions && d.sessions.length
          ? '<div style="display:flex;flex-direction:column;gap:5px;max-height:170px;overflow-y:auto">' +
            d.sessions
              .map(
                (c) =>
                  '<div class="crow"><span class="ctitle" title="' +
                  esc(c.projectName + ' · ' + c.title) +
                  '">• [' +
                  esc(c.projectName) +
                  '] ' +
                  esc(c.title) +
                  '</span><span class="cnum ' +
                  cTone(c.cacheHitPct) +
                  '">' +
                  (c.cacheHitPct == null ? '--' : c.cacheHitPct + '%') +
                  '</span><span class="cnum">' +
                  fmtYi(c.totalTokens, true) +
                  '</span><span class="cnum">' +
                  fmtUsd(c.costUsd) +
                  '</span></div>'
              )
              .join('') +
            '</div>'
          : '<div class="sub" style="margin:0">当天暂无对话明细</div>')
      : '';

    tipEl.innerHTML =
      '<div class="tip-top"><span>' +
      esc(d.date) +
      (tag ? ' <span class="tag">' + tag + '</span>' : '') +
      (showDetails ? ' <button class="sbtn" data-close-day style="margin-left:4px">收起</button>' : '') +
      '</span><span class="ctx">总计 ' +
      fmtYi(d.totalTokens) +
      ' · <span class="cyan">' +
      fmtUsd(d.costUsd) +
      '</span></span></div>' +
      '<div class="tip-sub"><span>缓存读 ' +
      fmtYi(d.cacheReadTokens, true) +
      ' · 未缓存 ' +
      fmtYi(d.uncachedInputTokens, true) +
      ' · 输出 ' +
      fmtYi(d.outputTokens, true) +
      '</span><span class="' +
      cTone(d.cacheHitPct) +
      '">' +
      d.calls +
      ' 步 · 缓 ' +
      (d.cacheHitPct == null ? '--' : d.cacheHitPct + '%') +
      '</span></div>' +
      detailsHtml;
  }

  function renderHeatmap(sr) {
    const { weeks, maxTokens, byDate } = buildHeatmapWeeks(state.daily || []);
    const hmEl = sr.querySelector('[data-heatmap]');
    const todayKey = state.today?.date || localDateKey(Date.now());
    if (!hoveredDate) hoveredDate = todayKey;

    let lastMonth = '';
    const monthCells = weeks
      .map((days) => {
        const m = days[0].date.slice(5, 7);
        const show = m !== lastMonth;
        lastMonth = m;
        return '<span class="hm-mcell">' + (show ? Number(m) + '月' : '') + '</span>';
      })
      .join('');

    const colsHtml = weeks
      .map((days) => {
        const cells = days
          .map((d) => {
            const lvl = d.isFuture ? 0 : heatLevel(d.totalTokens, maxTokens);
            const isSel = !d.isFuture && d.date === hoveredDate;
            const isPin = !d.isFuture && d.date === selectedDate;
            return (
              '<i class="hm-cell l' +
              lvl +
              (d.isFuture ? ' fut' : '') +
              (isSel ? ' sel' : '') +
              (isPin ? ' pin' : '') +
              '" data-hdate="' +
              esc(d.date) +
              '"></i>'
            );
          })
          .join('');
        return '<div class="hm-col">' + cells + '</div>';
      })
      .join('');

    hmEl.innerHTML =
      '<div class="hm-months">' +
      monthCells +
      '</div>' +
      '<div class="hm-main">' +
      '<div class="hm-dow"><span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span></div>' +
      '<div class="hm-grid">' +
      colsHtml +
      '</div>' +
      '</div>';

    hmEl.scrollLeft = hmEl.scrollWidth;

    const getDayObj = (dateKey) =>
      byDate.get(dateKey) || {
        date: dateKey,
        calls: 0,
        totalTokens: 0,
        cacheReadTokens: 0,
        uncachedInputTokens: 0,
        outputTokens: 0,
        cacheHitPct: null,
        costUsd: 0,
      };

    const activeDate = selectedDate || hoveredDate;
    renderDayTooltip(sr, getDayObj(activeDate), Boolean(selectedDate));

    const gridEl = hmEl.querySelector('.hm-grid');
    gridEl.onmouseover = (e) => {
      const cell = e.target.closest('[data-hdate]');
      if (!cell || cell.classList.contains('fut')) return;
      const d = cell.getAttribute('data-hdate');
      if (!d || d === hoveredDate) return;
      hoveredDate = d;
      gridEl.querySelectorAll('.hm-cell.sel').forEach((el) => el.classList.remove('sel'));
      cell.classList.add('sel');
      if (!selectedDate) renderDayTooltip(sr, getDayObj(d), false);
    };
    gridEl.onclick = (e) => {
      const cell = e.target.closest('[data-hdate]');
      if (!cell || cell.classList.contains('fut')) return;
      const d = cell.getAttribute('data-hdate');
      if (!d) return;
      hoveredDate = d;
      selectedDate = selectedDate === d ? null : d;
      renderHistoryPage();
    };
  }

  function renderHistoryPage() {
    const portal = document.getElementById(PORTAL_ID);
    if (!portal) return;
    const sr = portal.shadowRoot;
    const daily = state.daily || [];

    let sumCache = 0;
    let sumIn = 0;
    for (const d of daily) {
      sumCache += Number(d.cacheReadTokens) || 0;
      sumIn += Number(d.uncachedInputTokens) || 0;
    }
    const overallCachePct = sumCache + sumIn > 0 ? Math.round((sumCache / (sumCache + sumIn)) * 1000) / 10 : 0;
    const todayRatio =
      state.allTimeTotalTokens > 0
        ? Math.min(100, Math.max(4, Math.round(((state.today?.totalTokens || 0) / state.allTimeTotalTokens) * 100)))
        : 0;

    sr.querySelector('[data-hero]').innerHTML =
      '<div class="hero-ring" style="--p:' +
      overallCachePct +
      '"><div class="hero-pct"><b>' +
      Math.round(overallCachePct) +
      '%</b><span>总缓存率</span></div></div>' +
      '<div class="hero-info">' +
      '<div class="hero-num"><i class="vdot"></i><span>' +
      fmtYi(state.allTimeTotalTokens || 0) +
      '</span></div>' +
      '<div class="hero-bar"><i style="width:' +
      todayRatio +
      '%"></i></div>' +
      '<div class="hero-sub"><span>共 ' +
      daily.length +
      ' 活跃天 · 今日 ' +
      fmtYi(state.today?.totalTokens || 0) +
      '</span><span>累计参考 ' +
      fmtUsd(state.allTimeTotalCostUsd || 0) +
      '</span></div>' +
      '</div>';

    renderHeatmap(sr);
  }

  function renderProjectsPage() {
    const portal = document.getElementById(PORTAL_ID);
    if (!portal) return;
    const listEl = portal.shadowRoot.querySelector('[data-projects]');
    if (state.projectsLoading && !state.projects) {
      listEl.innerHTML = '<div class="sub" style="padding:8px 0">正在汇总历史项目缓存与费用...</div>';
      return;
    }
    const q = searchQuery.trim().toLowerCase();
    const items = (state.projects || []).filter((p) =>
      !q || (String(p.projectName || '') + ' ' + String(p.workspacePath || '')).toLowerCase().includes(q)
    );
    if (!items.length) {
      listEl.innerHTML = '<div class="sub" style="padding:8px 0">暂无匹配的历史项目记录</div>';
      return;
    }
    const cTone = (v) => (v == null ? '' : v >= 80 ? 'good' : v >= 40 ? 'warn' : 'bad');
    listEl.innerHTML = items
      .map((p) => {
        const key = String(p.projectKey || p.projectName || '');
        const expanded = expandedProjects.has(key);
        const pctText = p.cacheHitPct == null ? '--' : p.cacheHitPct.toFixed(1) + '%';
        const convHtml = expanded
          ? '<div class="clist">' +
            (p.conversations || [])
              .map(
                (c) =>
                  '<div class="crow"><span class="ctitle" title="' +
                  esc(c.title) +
                  '">• ' +
                  esc(c.title) +
                  '</span><span class="cnum ' +
                  cTone(c.sessionCacheHitPct) +
                  '">' +
                  (c.sessionCacheHitPct == null ? '--' : c.sessionCacheHitPct + '%') +
                  '</span><span class="cnum">' +
                  fmtYi(c.totalTokens, true) +
                  '</span><span class="cnum">' +
                  fmtUsd(c.totalCostUsd) +
                  '</span></div>'
              )
              .join('') +
            '</div>'
          : '';
        return (
          '<div class="item"><div class="ihdr" data-pkey="' +
          esc(key) +
          '"><div style="min-width:0"><div class="iname">' +
          (expanded ? '▾ ' : '▸ ') +
          esc(p.projectName) +
          '</div><div class="imeta">' +
          p.conversationCount +
          ' 会话 · ' +
          p.totalCalls +
          ' 步 · 共 ' +
          fmtYi(p.totalTokens) +
          ' · 缓 ' +
          fmtYi(p.totalCacheReadTokens, true) +
          (p.totalSavedUsd ? ' · 省 ' + fmtUsd(p.totalSavedUsd) : '') +
          '</div></div><div class="iright"><span class="badge ' +
          cTone(p.cacheHitPct) +
          '">' +
          pctText +
          '</span><span class="pcost">总 ' +
          fmtUsd(p.totalCostUsd) +
          '</span></div></div>' +
          convHtml +
          '</div>'
        );
      })
      .join('');
  }

  let statusInFlight = false;
  async function loadStatus(force = false) {
    if (statusInFlight && !force) return;
    statusInFlight = true;
    const id = location.pathname.match(/\/c\/([0-9a-f-]+)/i)?.[1] || '';
    try {
      const res = await fetch(API + '/api/status?cascadeId=' + encodeURIComponent(id) + (force ? '&force=1' : ''), {
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      state = { ...state, ...data, error: false };
    } catch {
      state.error = true;
    } finally {
      statusInFlight = false;
    }
    renderCapsule();
    if (isOpen) renderPortal();
  }

  async function loadProjects(force = false) {
    if (state.projectsLoading && !force) return;
    state.projectsLoading = true;
    if (isOpen) renderPortal();
    try {
      const res = await fetch(API + '/api/projects' + (force ? '?force=1' : ''), {
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      state.projects = data.projects || [];
      state.daily = data.daily || [];
      state.today = data.today || null;
      state.yesterday = data.yesterday || null;
      state.dayBefore = data.dayBefore || null;
      state.allTimeTotalTokens = data.allTimeTotalTokens || 0;
      state.allTimeTotalCostUsd = data.allTimeTotalCostUsd || 0;
    } catch {}
    state.projectsLoading = false;
    if (isOpen) renderPortal();
  }

  const onKeyDown = (e) => {
    if (e.key === 'Escape' && isOpen) {
      isOpen = false;
      closePortal();
    }
  };
  const onDocClick = (e) => {
    if (!isOpen) return;
    const path = e.composedPath ? e.composedPath() : [];
    if (path.some((el) => el?.id === ROOT_ID || el?.id === PORTAL_ID)) return;
    isOpen = false;
    closePortal();
  };

  getHost();
  renderCapsule();
  loadStatus(false);

  const pollTimer = setInterval(() => loadStatus(false), 3000);
  const urlTimer = setInterval(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      loadStatus(false);
    }
  }, 500);

  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('click', onDocClick, true);

  window.__agyLiveCapsuleVer = VERSION;
  window.__agyLiveCapsuleStop = () => {
    clearInterval(pollTimer);
    clearInterval(urlTimer);
    document.removeEventListener('keydown', onKeyDown);
    document.removeEventListener('click', onDocClick, true);
    delete window.__agyLiveCapsuleVer;
    document.querySelectorAll('#' + ROOT_ID + ',#' + PORTAL_ID).forEach((el) => el.remove());
  };
  return 'mounted:' + VERSION;
})();`;

export function overlayBundleFor(port, { version = '1.0.8', force = false } = {}) {
  return overlayBundle
    .replace('__AGY_CAPSULE_PORT__', String(port))
    .replace('__AGY_CAPSULE_VERSION__', String(version))
    .replace('__AGY_CAPSULE_FORCE__', force ? 'true' : 'false');
}
