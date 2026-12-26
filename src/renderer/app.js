/* Roblox Audio Manager - renderer (single local page, no remote content) */
(() => {
  'use strict';

  // ------------------------------------------------------------------ helpers
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (v) => String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function call(channel, ...args) {
    const res = await window.ram.invoke(channel, ...args);
    if (!res || !res.ok) {
      const err = new Error(res && res.error ? res.error : 'Unknown error');
      err.code = res && res.code;
      throw err;
    }
    return res.data;
  }

  function fmtBytes(n) {
    if (n === null || n === undefined) return '—';
    if (n >= 1048576) return (n / 1048576).toFixed(2) + ' MB';
    return Math.max(1, Math.round(n / 1024)) + ' KB';
  }
  function fmtDur(s) {
    if (s === null || s === undefined) return '—';
    const n = Math.round(Number(s));
    if (!Number.isFinite(n)) return '—';
    return Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0');
  }
  function fmtDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) + ', ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }
  function fmtDateOnly(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function timeAgo(iso) {
    if (!iso) return '';
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return '';
    const s = Math.max(0, Math.floor((Date.now() - t) / 1000));
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + 'm ago';
    if (s < 86400) return Math.floor(s / 3600) + 'h ago';
    return Math.floor(s / 86400) + 'd ago';
  }

  // ------------------------------------------------------------------ icons
  const svg = (inner) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
  const ICONS = {
    dashboard: svg('<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>'),
    upload: svg('<path d="M12 16V4"/><path d="m6 10 6-6 6 6"/><path d="M4 20h16"/>'),
    reupload: svg('<path d="M21 12a9 9 0 0 1-15 6.5L3 16"/><path d="M3 12a9 9 0 0 1 15-6.5L21 8"/><path d="M21 3v5h-5"/><path d="M3 21v-5h5"/>'),
    scan: svg('<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>'),
    library: svg('<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>'),
    queue: svg('<path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/>'),
    accounts: svg('<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>'),
    permissions: svg('<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>'),
    settings: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>'),
    cloud: svg('<path d="M12 16V8"/><path d="m8 12 4-4 4 4"/><path d="M20 16.5A4.5 4.5 0 0 0 17.5 8h-1.1A7 7 0 1 0 4 14.9"/>'),
    folder: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  };

  const NAV_ITEMS = [
    ['dashboard', 'Dashboard', 'dashboard'],
    ['uploader', 'Audio Uploader', 'upload'],
    ['reuploader', 'Audio Reuploader', 'reupload'],
    ['scanner', 'Experience Scanner', 'scan'],
    ['library', 'Audio Library', 'library'],
    ['queue', 'Upload Queue', 'queue'],
    ['accounts', 'Accounts', 'accounts'],
    ['permissions', 'Experience Permissions', 'permissions'],
    ['settings', 'Settings', 'settings'],
  ];

  // ------------------------------------------------------------------ state
  const state = { view: 'dashboard', settings: null, accounts: [], activeAccountId: null, dashboard: null };
  const ui = {
    uploader: { accountId: null, selected: new Set(), converting: new Set(), importResult: null },
    library: { filters: { search: '', accountId: '', folderId: '', category: '', dateFrom: '', dateTo: '' }, focusSearch: false },
    scanner: { scanId: null, accountId: null, analysis: null, analysisKey: null, loading: false, showImport: false, importError: null },
    reuploader: { scanId: null, accountId: null, analysis: null, analysisKey: null, loading: false, selected: new Set(), files: {}, confirmOwnership: false, prepared: null },
    permissions: { selectedExp: new Set(), grantAccountId: null, expanded: new Set() },
    accounts: { busy: false },
  };

  // ------------------------------------------------------------------ toasts / modal
  function toast(message, type = 'info') {
    const t = document.createElement('div');
    t.className = 'toast ' + type;
    t.textContent = message;
    $('#toasts').appendChild(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 250); }, type === 'error' ? 7000 : 4200);
  }

  function modal({ title, body, confirmText = 'Save', cancelText = 'Cancel', danger = false, wide = false, onConfirm }) {
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop';
    wrap.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
      <div class="modal-head"><h3>${esc(title)}</h3><button class="icon-btn" data-close title="Close">✕</button></div>
      <div class="modal-body">${body}</div>
      <div class="modal-foot"><button class="btn" data-close>${esc(cancelText)}</button>${onConfirm ? `<button class="btn ${danger ? 'danger' : 'primary'}" data-confirm>${esc(confirmText)}</button>` : ''}</div>
    </div>`;
    $('#modal-root').appendChild(wrap);
    const close = () => wrap.remove();
    wrap.addEventListener('click', async (e) => {
      if (e.target === wrap || e.target.closest('[data-close]')) { close(); return; }
      const btn = e.target.closest('[data-confirm]');
      if (!btn) return;
      e.stopPropagation();
      if (btn.disabled) return;
      btn.disabled = true;
      try {
        const keep = await onConfirm(wrap);
        if (keep !== false) close();
      } catch (err) {
        toast(err.message || String(err), 'error');
      } finally {
        btn.disabled = false;
      }
    });
    const first = wrap.querySelector('input, textarea, select');
    if (first) setTimeout(() => first.focus(), 30);
    return { wrap, close };
  }

  function confirmModal(title, text, confirmText, onConfirm, danger = true) {
    return modal({ title, body: `<div class="note">${text}</div>`, confirmText, danger, onConfirm });
  }

  // ------------------------------------------------------------------ shared html
  function pageHead(title, sub, actions = '') {
    return `<div class="page-head"><div><h1 class="page-title">${esc(title)}</h1><div class="page-sub">${sub || ''}</div></div><div class="page-actions">${actions}</div></div>`;
  }
  function emptyState(icon, title, text, actionHtml = '') {
    return `<div class="empty"><div class="empty-icon">${ICONS[icon] || ICONS.library}</div><div class="empty-title">${esc(title)}</div><div class="empty-text">${text || ''}</div>${actionHtml}</div>`;
  }
  function loadingState(text = 'Loading…') {
    return `<div class="card"><div class="loading"><span class="spinner"></span>${esc(text)}</div></div>`;
  }
  function statusChip(status) {
    const map = {
      connected: ['ok', 'Connected'], quota_exhausted: ['warn', 'Upload limit reached'], needs_reauth: ['err', 'Reconnect needed'], disconnected: ['', 'Disconnected'],
      queued: ['', 'Queued'], running: ['accent', 'Running'], completed: ['ok', 'Completed'], failed: ['err', 'Failed'], canceled: ['', 'Canceled'],
      granted: ['ok', 'Granted'], pending: ['', 'Not requested'], applied: ['ok', 'Applied in Studio'], not_applied: ['warn', 'Not applied yet'], undone: ['', 'Undone'], uploaded: ['ok', 'Uploaded'],
    };
    const [cls, label] = map[status] || ['', String(status || 'Unknown').replace(/_/g, ' ')];
    return `<span class="chip ${cls}"><span class="dot"></span>${esc(label)}</span>`;
  }
  function avatarHtml(a, size = 42) {
    const px = `width:${size}px;height:${size}px`;
    if (a && a.avatar_url) return `<img class="avatar" style="${px}" src="${esc(a.avatar_url)}" alt="" referrerpolicy="no-referrer" onerror="this.style.display='none'">`;
    const letter = ((a && a.username) || '?').slice(0, 1).toUpperCase();
    return `<div class="avatar-fallback" style="${px};font-size:${Math.max(10, Math.round(size * 0.4))}px">${esc(letter)}</div>`;
  }
  function quotaHtml(acct) {
    const q = acct.quota;
    if (!q || !q.capacity) return `<div class="quota-text">Upload quota unknown${acct.quota_checked_at ? ' · checked ' + esc(timeAgo(acct.quota_checked_at)) : ''}</div>`;
    const pct = Math.max(0, Math.min(100, Math.round((q.usage / q.capacity) * 100)));
    const cls = q.remaining <= 0 ? 'full' : (pct >= 80 ? 'low' : '');
    return `<div class="quota"><div class="quota-bar ${cls}"><span style="width:${pct}%"></span></div>
      <div class="quota-text">${q.remaining} of ${q.capacity} audio uploads left${q.resetsAt ? ' · resets ' + esc(fmtDate(q.resetsAt)) : ''}</div></div>`;
  }
  function accountOptions(accounts, selectedId, { connectedOnly = true } = {}) {
    const list = accounts.filter((a) => (connectedOnly ? a.status === 'connected' : true));
    if (!list.length) return `<option value="">No connected accounts</option>`;
    return list.map((a) => {
      const q = a.quota && a.quota.capacity ? ` — ${a.quota.remaining}/${a.quota.capacity} left` : '';
      return `<option value="${a.id}" ${Number(selectedId) === Number(a.id) ? 'selected' : ''}>@${esc(a.username)}${q}</option>`;
    }).join('');
  }
  function copyButtons(id) {
    const s = String(id);
    return `<button class="btn tiny" data-action="copy" data-text="${esc(s)}" title="Copy Asset ID">Copy ID</button>
      <button class="btn tiny" data-action="copy" data-text="rbxassetid://${esc(s)}" title="Copy rbxassetid://ID">Copy rbxassetid://</button>`;
  }
  function resultIdButtons(assetId) {
    if (!assetId) return '';
    return `<div class="mono selectable">${esc(assetId)}</div><div class="row mt-8">${copyButtons(assetId)}</div>`;
  }

  // ------------------------------------------------------------------ audio preview
  let previewAudio = null;
  let previewBtn = null;
  let previewKey = null;
  function stopPreview() {
    if (previewAudio) { try { previewAudio.pause(); previewAudio.src = ''; } catch { /* ignore */ } previewAudio = null; }
    if (previewBtn) previewBtn.textContent = '▶';
    previewBtn = null;
    previewKey = null;
  }
  function togglePreview(el, url, key) {
    if (previewKey === key && previewAudio) { stopPreview(); return; }
    stopPreview();
    previewAudio = new Audio(url);
    previewKey = key;
    previewBtn = el;
    el.textContent = '■';
    previewAudio.onended = stopPreview;
    previewAudio.onerror = () => { stopPreview(); toast('This audio cannot be played in the app. The file is still usable for upload.', 'warn'); };
    previewAudio.play().catch(() => { stopPreview(); toast('This audio cannot be played in the app. The file is still usable for upload.', 'warn'); });
  }

  // ------------------------------------------------------------------ chrome
  function updateNav(pending = 0) {
    $('#nav').innerHTML = '<div class="nav-section">Workspace</div>' + NAV_ITEMS.map(([id, label, icon], i) => {
      const sep = i === 5 ? '<div class="nav-section">Manage</div>' : '';
      const badge = id === 'queue' && pending > 0 ? `<span class="nav-badge warn">${pending}</span>` : '';
      return `${sep}<button class="nav-item ${state.view === id ? 'active' : ''}" data-action="nav" data-view="${id}">${ICONS[icon]}<span>${esc(label)}</span>${badge}</button>`;
    }).join('');
  }

  async function refreshChrome() {
    try {
      const [dash, settings] = await Promise.all([call('app:dashboard'), call('settings:get')]);
      state.dashboard = dash;
      state.settings = settings;
      state.accounts = dash.accounts;
      state.activeAccountId = settings.activeAccountId;
      updateNav(dash.counts.pending + dash.counts.running);
      const pill = $('#bridge-pill');
      pill.classList.toggle('ok', Boolean(settings.bridgeRunning));
      pill.classList.toggle('err', !settings.bridgeRunning);
      $('.pill-text', pill).textContent = settings.bridgeRunning ? `Studio bridge :${settings.bridgePort}` : 'Studio bridge off';
      const chip = $('#active-account-chip');
      const active = dash.accounts.find((a) => Number(a.id) === Number(settings.activeAccountId)) || dash.accounts.find((a) => a.status === 'connected') || null;
      chip.innerHTML = active ? `${avatarHtml(active, 20)}<span>@${esc(active.username)}</span>` : `<span class="muted">No account connected</span>`;
    } catch (err) {
      /* chrome is best effort */
    }
  }

  // ------------------------------------------------------------------ router
  const VIEW_RENDERERS = {
    dashboard: renderDashboard,
    uploader: renderUploader,
    reuploader: renderReuploader,
    scanner: renderScanner,
    library: renderLibrary,
    queue: renderQueue,
    accounts: renderAccounts,
    permissions: renderPermissions,
    settings: renderSettings,
  };

  async function go(view) {
    if (!VIEW_RENDERERS[view]) return;
    if (state.view !== view) stopPreview();
    state.view = view;
    updateNav();
    await renderView();
    $('#main').scrollTop = 0;
  }

  async function renderView() {
    const root = $('#view');
    const renderer = VIEW_RENDERERS[state.view];
    try {
      await renderer(root);
    } catch (err) {
      root.innerHTML = `<div class="note err"><div class="note-title">Something went wrong</div>${esc(err.message || String(err))}</div>`;
    }
  }

  function isTyping() {
    const el = document.activeElement;
    return el && (el.tagName === 'INPUT' && !['checkbox', 'radio', 'button'].includes(el.type) || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT');
  }

  // ================================================================== VIEWS
  // ------------------------------------------------------------------ Dashboard
  async function renderDashboard(root) {
    const [dash, settings] = await Promise.all([call('app:dashboard'), call('settings:get')]);
    state.dashboard = dash; state.settings = settings; state.accounts = dash.accounts; state.activeAccountId = settings.activeAccountId;
    const c = dash.counts;
    const pending = c.pending + c.running;
    const active = dash.accounts.find((a) => Number(a.id) === Number(settings.activeAccountId)) || null;
    const quick = [
      ['uploader', 'upload', 'Upload Audio'], ['reuploader', 'reupload', 'Reupload Audio'], ['scanner', 'scan', 'Scan Experience'],
      ['queue', 'queue', 'Upload Queue'], ['accounts', 'accounts', 'Manage Accounts'], ['library', 'library', 'Audio Library'], ['permissions', 'permissions', 'Manage Experiences'],
    ];
    const stats = [
      ['Connected accounts', dash.accounts.filter((a) => a.status === 'connected').length, 'accent', `${dash.accounts.length} linked`],
      ['Uploaded assets', c.assets, '', 'in local library'],
      ['Completed tasks', c.completed, 'ok', `${c.migrated} migration(s)`],
      ['Pending uploads', pending, pending ? 'warn' : '', 'queued or running'],
      ['Failed tasks', c.failed, c.failed ? 'err' : '', 'need attention'],
      ['Experiences', dash.experiences, '', 'saved for permissions'],
    ];
    const assetsRows = dash.recentAssets.length ? dash.recentAssets.map((a) => `<div class="list-row">
        <div style="min-width:0;flex:1"><div class="nowrap" style="overflow:hidden;text-overflow:ellipsis;font-weight:550">${esc(a.display_name)}</div>
        <div class="small muted mono">${esc(a.asset_id)} · ${esc(a.account_username || 'account removed')} · ${esc(fmtDateOnly(a.uploaded_at))}</div></div>
        <button class="btn tiny" data-action="copy" data-text="${esc(a.asset_id)}">Copy</button>
      </div>`).join('') : `<div class="muted small">No uploads yet. Start in Audio Uploader.</div>`;
    const activityRows = dash.activity.length ? dash.activity.slice(0, 12).map((ev) => `<div class="list-row">
        <span class="activity-dot ${esc(ev.level)}"></span>
        <div style="flex:1;min-width:0"><div style="word-break:break-word">${esc(ev.message)}</div><div class="small muted">${esc(fmtDate(ev.created_at))}</div></div>
      </div>`).join('') : `<div class="muted small">Activity appears here.</div>`;
    const migrationRows = dash.recentMigrations.length ? dash.recentMigrations.slice(0, 6).map((m) => `<div class="list-row">
        <div class="mono small" style="flex:1">${esc(m.old_asset_id)} → ${m.new_asset_id ? esc(m.new_asset_id) : '<span class="muted">pending</span>'}</div>
        ${statusChip(m.replacement_status)}
      </div>`).join('') : `<div class="muted small">No audio migrations yet.</div>`;
    const accountCards = dash.accounts.length ? dash.accounts.map((a) => `<div class="list-row">
        ${avatarHtml(a, 30)}
        <div style="flex:1;min-width:0"><div style="font-weight:550">@${esc(a.username)} ${Number(a.id) === Number(settings.activeAccountId) ? '<span class="chip accent">Active</span>' : ''}</div><div class="small muted">${esc(statusText(a.status))}</div></div>
        ${quotaHtml(a)}
      </div>`).join('') : `<div class="muted small">No Roblox account connected yet.</div>`;

    root.innerHTML = pageHead('Dashboard', 'A local control panel for Roblox audio uploads, migrations and permissions.', `<button class="btn" data-action="refresh">Refresh</button>`) + `
      <div class="quick-grid">
        ${quick.map(([view, icon, label]) => `<button class="quick" data-action="nav" data-view="${view}"><span class="q-icon">${ICONS[icon]}</span><span>${esc(label)}</span></button>`).join('')}
      </div>
      <div class="grid grid-stats">
        ${stats.map(([label, value, cls, foot]) => `<div class="stat"><div class="stat-label">${esc(label)}</div><div class="stat-value ${cls}">${value}</div><div class="stat-foot">${esc(foot)}</div></div>`).join('')}
      </div>
      <div class="grid grid-2">
        <div>
          <div class="card">
            <div class="row-between mb-10"><h3 class="card-title" style="margin:0">Connected accounts</h3><button class="link-btn small" data-action="nav" data-view="accounts">Manage accounts</button></div>
            ${accountCards}
            ${active ? `<div class="mt-14">${quotaHtml(active)}</div>` : ''}
          </div>
          <div class="card">
            <div class="row-between mb-10"><h3 class="card-title" style="margin:0">Recent uploads</h3><button class="link-btn small" data-action="nav" data-view="library">Open library</button></div>
            ${assetsRows}
          </div>
          <div class="card">
            <div class="row-between mb-10"><h3 class="card-title" style="margin:0">Recent migrations</h3><button class="link-btn small" data-action="nav" data-view="reuploader">Open reuploader</button></div>
            ${migrationRows}
          </div>
        </div>
        <div>
          <div class="card">
            <h3 class="card-title">Recent activity</h3>
            ${activityRows}
          </div>
        </div>
      </div>`;
  }

  function statusText(status) {
    return ({ connected: 'Connected', quota_exhausted: 'Upload limit reached', needs_reauth: 'Needs reconnection', disconnected: 'Disconnected' })[status] || status;
  }

  // ------------------------------------------------------------------ Audio Uploader
  function fileRowHtml(f, selected, converting) {
    const issues = f.issues || [];
    const fixable = issues.filter((i) => i.fixable && i.code !== 'DURATION');
    const hasDuration = issues.some((i) => i.code === 'DURATION');
    const nonFixable = issues.filter((i) => !i.fixable);
    const converted = Boolean(f.converted_path);
    const statusHtml = f.valid
      ? `<span class="chip ok">Ready</span>${converted ? ' <span class="chip accent">Converted MP3 copy</span>' : ''}`
      : `<span class="chip err">Needs attention</span>`;
    const issueHtml = issues.map((i) => `<div class="issue">• ${esc(i.message)}</div>`).join('');
    let convHtml = '';
    if (converting) {
      convHtml = `<div class="row mt-8"><span class="spinner"></span><span class="small muted">Converting with FFmpeg…</span></div>`;
    } else if (!f.valid) {
      const btns = [];
      if (hasDuration) {
        btns.push(`<button class="btn tiny" data-action="file-convert" data-trim="1" data-id="${f.id}">${fixable.length ? 'Trim to 7:00 & fix' : 'Trim & convert to 7:00'}</button>`);
      }
      if (fixable.length && !hasDuration) {
        btns.push(`<button class="btn tiny" data-action="file-convert" data-id="${f.id}">Convert to MP3 (FFmpeg)</button>`);
      }
      if (btns.length) convHtml = `<div class="row mt-8">${btns.join('')}</div>`;
      if (nonFixable.length && !fixable.length && !hasDuration) convHtml += `<div class="small muted mt-8">Conversion cannot fix this. Re-export the audio and import it again.</div>`;
      if (hasDuration) convHtml += `<div class="small muted mt-8">Trimming cuts the audio at 7:00. The original file is not changed.</div>`;
    }
    const channelsText = f.channels ? `${f.channels} ch` : '';
    return `<tr>
      <td class="col-check"><input type="checkbox" data-change="uploader-toggle" data-id="${f.id}" ${selected ? 'checked' : ''} title="Select"></td>
      <td><button class="btn tiny" data-action="uploader-preview" data-id="${f.id}" title="Preview audio">▶</button></td>
      <td style="min-width:210px">
        <input class="input inline" data-change="uploader-name" data-id="${f.id}" value="${esc(f.asset_name || '')}" placeholder="Asset name" aria-label="Asset name">
        <div class="small muted" style="margin-top:3px">${esc(f.file_name)}${converted ? ' · uploads the converted MP3' : ''}</div>
        <button class="link-btn small" data-action="file-details" data-id="${f.id}">Edit name & description</button>
      </td>
      <td class="nowrap"><span class="mono">${esc(String(f.format || '').toUpperCase())}</span>
        <div class="small muted">${fmtDur(f.duration)} · ${fmtBytes(f.size)}</div>
        <div class="small muted">${f.sample_rate ? esc(f.sample_rate) + ' Hz' : ''}${channelsText ? ' · ' + esc(channelsText) : ''}</div></td>
      <td style="min-width:200px">${statusHtml}${issueHtml}${convHtml}</td>
      <td><button class="btn tiny danger" data-action="file-remove" data-id="${f.id}">Remove</button></td>
    </tr>`;
  }

  async function renderUploader(root) {
    const [files, dash, settings] = await Promise.all([call('files:list'), call('app:dashboard'), call('settings:get')]);
    state.dashboard = dash; state.settings = settings; state.accounts = dash.accounts; state.activeAccountId = settings.activeAccountId;
    const accts = dash.accounts;
    if (!ui.uploader.accountId || !accts.some((a) => Number(a.id) === Number(ui.uploader.accountId) && a.status === 'connected')) {
      const preferred = accts.find((a) => Number(a.id) === Number(settings.activeAccountId) && a.status === 'connected') || accts.find((a) => a.status === 'connected');
      ui.uploader.accountId = preferred ? preferred.id : null;
    }
    const ids = new Set(files.map((f) => f.id));
    for (const id of Array.from(ui.uploader.selected)) if (!ids.has(id)) ui.uploader.selected.delete(id);
    const selected = files.filter((f) => ui.uploader.selected.has(f.id));
    const selectedValid = selected.filter((f) => f.valid);
    const selectedInvalid = selected.filter((f) => !f.valid);
    const allValid = files.filter((f) => f.valid);
    const acct = accts.find((a) => Number(a.id) === Number(ui.uploader.accountId));
    const canUpload = acct && acct.status === 'connected' && selected.length > 0 && selectedInvalid.length === 0;
    const importRes = ui.uploader.importResult;
    let importHtml = '';
    if (importRes) {
      const parts = [];
      if (importRes.added.length) parts.push(`<div class="note ok">Added ${importRes.added.length} file(s).</div>`);
      if (importRes.duplicates.length) parts.push(`<div class="note warn">Skipped ${importRes.duplicates.length} duplicate file(s) with the same content: ${importRes.duplicates.map((d) => esc(d.path.split(/[\\/]/).pop()) + ' = ' + esc(d.duplicateName)).join(', ')}</div>`);
      if (importRes.skipped.length) parts.push(`<div class="note">Skipped: ${importRes.skipped.map((s) => esc(s.path.split(/[\\/]/).pop()) + ' (' + esc(s.reason) + ')').join(', ')}</div>`);
      if (importRes.errors.length) parts.push(`<div class="note err">Could not import: ${importRes.errors.map((x) => esc(x.path.split(/[\\/]/).pop()) + ' — ' + esc(x.error)).join('; ')}</div>`);
      importHtml = `<div class="mb-10">${parts.join('')}<div class="mt-8"><button class="link-btn small" data-action="uploader-clear-result">Dismiss</button></div></div>`;
    }
    const tableHtml = files.length ? `<div class="table-wrap"><table class="tbl">
        <thead><tr>
          <th class="col-check"><input type="checkbox" data-change="uploader-select-all" title="Select all valid files" ${allValid.length && allValid.every((f) => ui.uploader.selected.has(f.id)) ? 'checked' : ''}></th>
          <th></th><th>Audio & asset name</th><th>Details</th><th>Validation</th><th></th>
        </tr></thead>
        <tbody>${files.map((f) => fileRowHtml(f, ui.uploader.selected.has(f.id), ui.uploader.converting.has(f.id))).join('')}</tbody>
      </table></div>` : emptyState('upload', 'No audio files in the queue', 'Drag and drop MP3, WAV, OGG or FLAC files here, or import files or a folder. The app checks size, duration, sample rate and channels before anything is uploaded. Original files are never changed.');

    root.innerHTML = pageHead('Audio Uploader', 'Import audio from your computer, check it against Roblox limits and upload it with the official Open Cloud Assets API.',
      `<button class="btn" data-action="uploader-pick" data-mode="files">Add files</button><button class="btn" data-action="uploader-pick" data-mode="folder">Import folder</button>`) + `
      <div class="dropzone" id="dropzone">
        <div class="dz-icon">${ICONS.upload}</div>
        <div class="dz-text"><div class="dz-title">Drop audio files or folders here</div><div class="dz-sub">MP3 · WAV · OGG · FLAC · under 20 MB · 7 minutes or less · 48 kHz or less · mono or stereo/3.0/5.1</div></div>
        <div class="row"><button class="btn primary" data-action="uploader-pick" data-mode="files">Browse files</button><button class="btn" data-action="uploader-pick" data-mode="folder">Import folder</button></div>
      </div>
      ${importHtml}
      ${accts.length ? `<div class="card mb-10" style="padding:11px 14px"><div class="row-between">
          <div class="row"><span class="small muted">Upload batch account</span>
            <select class="select sm" data-change="uploader-account" style="min-width:260px">${accountOptions(accts, ui.uploader.accountId, { connectedOnly: false }).replace(/<option value="(\d+)"/g, (m, id) => { const a = accts.find((x) => x.id === Number(id)); return a && a.status !== 'connected' ? `<option value="${id}" disabled` : m; })}</select>
            ${acct ? statusChip(acct.status) : ''}
          </div>
          <div class="row"><button class="link-btn small" data-action="nav" data-view="accounts">Manage accounts</button></div>
        </div>
        ${acct && acct.quota && acct.quota.capacity ? `<div class="mt-8">${quotaHtml(acct)}</div>` : ''}
        ${acct && acct.status === 'quota_exhausted' ? `<div class="note warn mt-8">@${esc(acct.username)} has reached the monthly audio upload limit. Its queue is paused. Pick another connected account for this batch; the app never switches accounts by itself.</div>` : ''}
        ${!acct ? `<div class="note warn mt-8">No connected account. Go to Accounts and connect one with Roblox sign-in first.</div>` : ''}
      </div>` : ''}
      ${tableHtml}
      ${files.length ? `<div class="sticky-bar">
        <div><div style="font-weight:600">${selected.length} selected</div><div class="small muted">${selectedValid.length} ready${selectedInvalid.length ? ` · ${selectedInvalid.length} need attention` : ''}${acct ? ` · uploads as @${esc(acct.username)}` : ''}</div></div>
        <div class="spacer"></div>
        ${selected.length ? `<button class="btn small" data-action="uploader-clear-selection">Clear selection</button>` : ''}
        <button class="btn primary" data-action="uploader-upload" ${canUpload ? '' : 'disabled'}>Upload ${selected.length || ''} selected</button>
      </div>` : ''}`;

    const dz = $('#dropzone', root);
    if (dz) {
      dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag'); });
      dz.addEventListener('dragleave', () => dz.classList.remove('drag'));
      dz.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('drag'); handleDrop(e); });
    }
  }

  async function handleDrop(e) {
    const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
    const paths = files.map((f) => window.ram.getPathForFile(f)).filter(Boolean);
    if (!paths.length) { toast('Could not read the dropped items. Use the Browse button instead.', 'warn'); return; }
    await importPaths(paths);
  }

  async function importPaths(paths) {
    if (!paths || !paths.length) return;
    toast(`Checking ${paths.length} item(s) with FFprobe…`);
    try {
      const res = await call('files:add', { paths });
      ui.uploader.importResult = res;
      const bits = [];
      if (res.added.length) bits.push(`${res.added.length} added`);
      if (res.duplicates.length) bits.push(`${res.duplicates.length} duplicate`);
      if (res.skipped.length) bits.push(`${res.skipped.length} skipped`);
      if (res.errors.length) bits.push(`${res.errors.length} failed`);
      toast(bits.join(' · ') || 'Nothing imported', res.errors.length ? 'warn' : 'success');
      await renderView();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // ------------------------------------------------------------------ Upload Queue
  function taskDescription(t) {
    if (t.type === 'upload') return `<div style="font-weight:550">${esc(t.payload.name || 'Audio upload')}</div><div class="small muted">Upload</div>`;
    if (t.type === 'migration') {
      const newId = (t.result && t.result.assetId) || '…';
      return `<div style="font-weight:550" class="mono">${esc(t.payload.oldAssetId || '')} → ${esc(newId)}</div><div class="small muted">Migration · ${esc(t.payload.name || '')}</div>`;
    }
    if (t.type === 'permission') return `<div style="font-weight:550">Grant audio permission</div><div class="small muted">Experience ${esc(t.payload.universeId || t.payload.experienceId)} · ${(t.payload.assetIds || []).length} asset(s)</div>`;
    return esc(t.type);
  }

  async function renderQueue(root) {
    const q = await call('queue:state');
    state.accounts = q.accounts;
    const active = q.tasks.filter((t) => ['queued', 'running'].includes(t.status));
    const overall = active.length ? Math.round((active.reduce((sum, t) => sum + (t.status === 'running' ? Number(t.progress) || 0 : 0), 0) / active.length) * 100) : 0;
    const rows = q.tasks.length ? q.tasks.map((t) => {
      const isResult = t.status === 'completed' && t.result && t.result.assetId && (t.type === 'upload' || t.type === 'migration');
      const statusHtml = t.status === 'running'
        ? `${statusChip(t.status)}<div class="small muted" style="margin-top:3px">${esc(t.stage || '')}</div><div class="progress"><span style="width:${Math.round((Number(t.progress) || 0) * 100)}%"></span></div>`
        : t.status === 'queued' && t.not_before && Date.parse(t.not_before) > Date.now()
          ? `${statusChip(t.status)}<div class="small muted" style="margin-top:3px">Retry at ${esc(new Date(t.not_before).toLocaleTimeString())}</div>`
          : statusChip(t.status);
      let actions = '';
      if (t.status === 'queued') {
        actions += `<button class="btn tiny" data-action="queue-cancel" data-id="${t.id}">Cancel</button>`;
        const others = q.accounts.filter((a) => a.status === 'connected' && Number(a.id) !== Number(t.account_id));
        if (others.length) {
          actions += `<select class="select sm" id="move-${t.id}" title="Move this queued task to another connected account">${others.map((a) => `<option value="${a.id}">Move to @${esc(a.username)}</option>`).join('')}</select><button class="btn tiny" data-action="queue-move" data-id="${t.id}">Move</button>`;
        }
      } else if (t.status === 'failed' || t.status === 'canceled') {
        actions += `<button class="btn tiny" data-action="queue-retry" data-id="${t.id}">Retry</button><button class="btn tiny danger" data-action="queue-remove" data-id="${t.id}">Remove</button>`;
      } else if (t.status === 'completed') {
        actions += `<button class="btn tiny" data-action="queue-remove" data-id="${t.id}">Remove</button>`;
      }
      let errorHtml = '';
      if (t.error) errorHtml = `<div class="issue" style="max-width:360px;word-break:break-word">${esc(t.error)}</div>`;
      else if (t.result && t.result.reused) errorHtml = `<div class="small muted">Reused an existing upload (not uploaded again).</div>`;
      return `<tr>
        <td class="mono small muted">#${t.id}</td>
        <td>${taskDescription(t)}</td>
        <td>${t.account_username ? '@' + esc(t.account_username) : '<span class="muted">—</span>'}</td>
        <td style="min-width:150px">${statusHtml}${errorHtml}</td>
        <td>${isResult ? resultIdButtons(t.result.assetId) : ''}${t.result && t.result.moderationState && t.result.moderationState !== 'Unknown' && (t.type === 'upload' || t.type === 'migration') ? `<span class="chip ${t.result.moderationState === 'Approved' ? 'ok' : t.result.moderationState === 'Rejected' ? 'err' : 'warn'}" style="margin-top:5px">${esc(t.result.moderationState)}</span>` : ''}${t.attempts ? `<div class="small muted">Try ${t.attempts}</div>` : ''}</td>
        <td><div class="actions">${actions}</div></td>
      </tr>`;
    }).join('') : '';

    root.innerHTML = pageHead('Upload Queue', 'Uploads, migrations and permission grants run one at a time through your chosen accounts. Queue state is saved locally, so a restart does not lose tasks.',
      q.paused ? `<button class="btn primary" data-action="queue-resume">Resume queue</button>` : `<button class="btn" data-action="queue-pause">Pause queue</button>`) + `
      ${q.paused ? `<div class="note warn mb-10"><div class="note-title">Queue is paused</div>New tasks wait until you resume. A task that is already uploading finishes first.</div>` : ''}
      <div class="grid grid-stats" style="grid-template-columns:repeat(5,minmax(0,1fr))">
        <div class="stat"><div class="stat-label">Queued</div><div class="stat-value">${q.counts.queued}</div></div>
        <div class="stat"><div class="stat-label">Running</div><div class="stat-value accent">${q.counts.running}</div></div>
        <div class="stat"><div class="stat-label">Completed</div><div class="stat-value ok">${q.counts.completed}</div></div>
        <div class="stat"><div class="stat-label">Failed</div><div class="stat-value ${q.counts.failed ? 'err' : ''}">${q.counts.failed}</div></div>
        <div class="stat"><div class="stat-label">Canceled</div><div class="stat-value">${q.counts.canceled}</div></div>
      </div>
      ${active.length ? `<div class="card" style="padding:12px 16px;margin-bottom:12px"><div class="row-between"><span class="small muted">Overall progress of unfinished tasks</span><span class="small">${overall}%</span></div><div class="progress" style="height:8px"><span style="width:${overall}%"></span></div></div>` : ''}
      ${q.tasks.length ? `<div class="row-between mb-10"><span class="small muted">${q.tasks.length} task(s) shown (latest 300)</span><button class="btn small" data-action="queue-clear">Clear finished</button></div>
        <div class="table-wrap"><table class="tbl"><thead><tr><th>#</th><th>Task</th><th>Account</th><th>Status</th><th>Result</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table></div>`
        : emptyState('queue', 'The queue is empty', 'Queued uploads, migrations and permission grants appear here with progress, errors and retries. Upload something from Audio Uploader, or start a migration in Audio Reuploader.', `<button class="btn primary" data-action="nav" data-view="uploader">Open Audio Uploader</button>`)}`;
  }

  // ------------------------------------------------------------------ Accounts
  async function renderAccounts(root) {
    const [dash, settings] = await Promise.all([call('app:dashboard'), call('settings:get')]);
    state.dashboard = dash; state.settings = settings; state.accounts = dash.accounts; state.activeAccountId = settings.activeAccountId;
    const accts = dash.accounts;
    const cards = accts.length ? accts.map((a) => {
      const isActive = Number(a.id) === Number(settings.activeAccountId);
      const quota = a.quota;
      return `<div class="account-card ${isActive ? 'active' : ''}">
        ${avatarHtml(a, 42)}
        <div style="flex:1;min-width:0">
          <div class="account-name">${esc(a.display_name || a.username)} <span class="muted" style="font-weight:400">@${esc(a.username)}</span> ${isActive ? '<span class="chip accent">Active</span>' : ''}</div>
          <div class="account-meta">User ID ${esc(a.user_id)} · ${statusChip(a.status)} ${a.last_used_at ? '· last used ' + esc(timeAgo(a.last_used_at)) : ''}</div>
          <div class="mt-8">${quotaHtml(a)}</div>
        </div>
        <div class="actions" style="max-width:300px;justify-content:flex-end">
          ${a.status === 'needs_reauth' || a.status === 'disconnected' ? `<button class="btn small primary" data-action="account-connect" ${ui.accounts.busy ? 'disabled' : ''}>${ui.accounts.busy ? 'Waiting for browser…' : 'Reconnect'}</button>` : `<button class="btn small" data-action="account-refresh" data-id="${a.id}">Refresh quota</button>`}
          ${!isActive && a.status !== 'disconnected' ? `<button class="btn small" data-action="account-set-active" data-id="${a.id}">Set active</button>` : ''}
          ${a.status !== 'disconnected' ? `<button class="btn small" data-action="account-disconnect" data-id="${a.id}">Disconnect</button>` : ''}
          <button class="btn small danger" data-action="account-remove" data-id="${a.id}">Remove</button>
        </div>
      </div>`;
    }).join('<div style="height:10px"></div>') : emptyState('accounts', 'No Roblox accounts connected', 'Connect an account with Roblox OAuth 2.0. The browser opens Roblox\'s own sign-in and consent page. This app never asks for your password and never stores a .ROBLOSECURITY cookie.');

    const oauthReady = Boolean(settings.oauthClientId);
    root.innerHTML = pageHead('Accounts', 'Link one or more Roblox accounts through official OAuth 2.0. Each account keeps its own upload history, queue, library, quota and tokens (encrypted with Windows secure storage).',
      `<button class="btn primary" data-action="account-connect" ${oauthReady && !ui.accounts.busy ? '' : 'disabled'}>${ui.accounts.busy ? 'Waiting for browser sign-in…' : 'Connect Roblox account'}</button>`) + `
      ${!oauthReady ? `<div class="note warn mb-10"><div class="note-title">OAuth app setup needed first</div>Create an OAuth 2.0 app in the Roblox Creator Dashboard (one time), then paste its Client ID in Settings. The redirect URL is <span class="mono">${esc(settings.oauthRedirectUri)}</span>.</div>` : ''}
      ${ui.accounts.busy ? `<div class="card mb-10"><div class="loading"><span class="spinner"></span>Complete the Roblox sign-in in your browser. This window continues when Roblox redirects back.</div></div>` : ''}
      ${cards}
      <div class="card mt-14">
        <h3 class="card-title">How account limits are handled</h3>
        <div class="note">Roblox limits audio uploads per account (10 per month, or 100 for ID-verified creators, per current Roblox docs). When an account reaches its limit, its queue pauses, the quota and reset date are shown, and you can choose another connected account for queued items yourself. The app never rotates accounts or moves tasks automatically.</div>
      </div>`;
  }

  // ------------------------------------------------------------------ Audio Library
  async function renderLibrary(root) {
    const f = ui.library.filters;
    const data = await call('library:data', { filters: f });
    state.accounts = data.accounts;
    const folderOpts = [`<option value="">All folders</option>`, `<option value="none" ${f.folderId === 'none' ? 'selected' : ''}>No folder</option>`]
      .concat(data.folders.map((fl) => `<option value="${fl.id}" ${String(f.folderId) === String(fl.id) ? 'selected' : ''}>${esc(fl.name)}</option>`)).join('');
    const accountOpts = `<option value="">All accounts</option>` + data.accounts.map((a) => `<option value="${a.id}" ${String(f.accountId) === String(a.id) ? 'selected' : ''}>@${esc(a.username)}</option>`).join('');
    const catOpts = `<option value="">All categories</option>` + data.categories.map((c) => `<option value="${esc(c)}" ${f.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('');
    const migByNew = new Map();
    for (const m of data.migrations) if (m.new_asset_id) migByNew.set(String(m.new_asset_id), m);
    const rows = data.assets.length ? data.assets.map((a) => {
      const mig = migByNew.get(String(a.asset_id));
      const rel = a.old_asset_id ? `<div class="small"><span class="chip accent">Migrated from ${esc(a.old_asset_id)}</span></div>${mig ? `<div class="small muted">Studio: ${esc(({ applied: 'replaced in place', not_applied: 'not applied yet', undone: 'undone' })[mig.replacement_status] || mig.replacement_status)}</div>` : ''}` : '';
      return `<tr>
        <td style="min-width:180px"><div style="font-weight:550">${esc(a.display_name)}</div>${a.description ? `<div class="small muted" style="max-width:320px">${esc(a.description)}</div>` : ''}${rel}</td>
        <td><div class="mono">${esc(a.asset_id)}</div><div class="row mt-8">${copyButtons(a.asset_id)}</div></td>
        <td>${a.account_username ? '@' + esc(a.account_username) : '<span class="muted">—</span>'}</td>
        <td><span class="chip ${a.moderation_state === 'Approved' ? 'ok' : a.moderation_state === 'Rejected' ? 'err' : a.moderation_state && a.moderation_state !== 'Unknown' ? 'warn' : ''}">${esc(a.moderation_state || 'Unknown')}</span><div class="small muted">${esc(fmtDateOnly(a.uploaded_at))}</div></td>
        <td><span class="chip">${esc(a.folder_name || 'No folder')}</span> <span class="chip">${esc(a.category || 'Uncategorized')}</span></td>
        <td>${statusChip(a.permission_status === 'granted' ? 'granted' : 'pending')}</td>
        <td><div class="actions">
          <button class="btn tiny" data-action="library-preview" data-id="${a.id}" title="Preview audio">▶</button>
          <button class="btn tiny" data-action="library-edit" data-id="${a.id}">Edit</button>
        </div></td>
      </tr>`;
    }).join('') : '';

    root.innerHTML = pageHead('Audio Library', 'Every audio asset uploaded or migrated by this app, stored locally. Search, organise into folders, copy IDs, preview and export.',
      `<button class="btn" data-action="library-export" data-format="csv">Export CSV</button><button class="btn" data-action="library-export" data-format="json">Export JSON</button>`) + `
      <div class="card mb-10" style="padding:12px 14px">
        <div class="row">
          <input class="input" id="lib-search" style="flex:2;min-width:200px" placeholder="Search by audio name, asset ID or old asset ID" value="${esc(f.search)}" data-input="library-search">
          <select class="select sm" data-change="library-filter" data-key="accountId" style="min-width:140px">${accountOpts}</select>
          <select class="select sm" data-change="library-filter" data-key="folderId" style="min-width:140px">${folderOpts}</select>
          <select class="select sm" data-change="library-filter" data-key="category" style="min-width:140px">${catOpts}</select>
          <input class="input sm" type="date" data-change="library-filter" data-key="dateFrom" value="${esc(f.dateFrom)}" title="Uploaded from">
          <input class="input sm" type="date" data-change="library-filter" data-key="dateTo" value="${esc(f.dateTo)}" title="Uploaded to">
        </div>
        <div class="row mt-8">
          <button class="btn small" data-action="library-new-folder">New folder</button>
          ${f.folderId && f.folderId !== 'none' ? `<button class="btn small danger" data-action="library-delete-folder" data-id="${f.folderId}">Delete selected folder</button>` : ''}
          <button class="btn small ghost" data-action="library-clear-filters">Clear filters</button>
          <div class="spacer"></div>
          <span class="small muted">${data.assets.length} asset(s) · ${data.folders.length} folder(s)</span>
        </div>
      </div>
      ${data.assets.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Audio</th><th>Asset ID</th><th>Account</th><th>Uploaded / moderation</th><th>Organisation</th><th>Permissions</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`
        : emptyState('library', 'No uploaded audio yet', 'Assets appear here after Roblox confirms an upload or migration. You can also adjust the filters above.')}
      ${data.migrationCount ? `<div class="mt-14 note info">This library has ${data.migrationCount} migration record(s). Old → new audio ID mappings are stored permanently; see Audio Reuploader for the full migration history and report export.</div>` : ''}`;

    if (ui.library.focusSearch) {
      ui.library.focusSearch = false;
      const input = $('#lib-search', root);
      if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
    }
  }

  // ------------------------------------------------------------------ Experience Scanner
  async function renderScanner(root) {
    const [data, info] = await Promise.all([call('scanner:data'), call('bridge:info')]);
    state.accounts = data.accounts;
    const scans = data.scans;
    if (!ui.scanner.scanId || !scans.some((s) => s.id === ui.scanner.scanId)) ui.scanner.scanId = scans.length ? scans[0].id : null;
    if (!ui.scanner.accountId || !data.accounts.some((a) => Number(a.id) === Number(ui.scanner.accountId))) {
      ui.scanner.accountId = state.activeAccountId || (data.accounts[0] || {}).id || null;
    }
    const selectedScan = scans.find((s) => s.id === ui.scanner.scanId);
    const scanOpts = scans.map((s) => `<option value="${s.id}" ${s.id === ui.scanner.scanId ? 'selected' : ''}>#${s.id} · ${esc(s.place_name || s.game_name || 'Place')} · ${s.instance_count} Sounds · ${esc(fmtDate(s.created_at))}</option>`).join('');
    let analysisHtml = '';
    if (ui.scanner.loading) analysisHtml = loadingState('Reading the scan and checking audio ownership with Roblox…');
    else if (ui.scanner.analysis) {
      const an = ui.scanner.analysis;
      analysisHtml = `
        <div class="note info mb-10">Scan of <b>${esc(an.gameName || an.placeName || 'experience')}</b> (universe ${esc(an.universeId || 'unknown')}) · ${an.totalInstances} Sound instance(s) · ${an.uniqueIds} unique ID(s) · ${an.withoutId} instance(s) with no audio ID in the SoundId. Analysis account: ${an.account ? '@' + esc(an.account.username) : 'none — ownership cannot be checked'}.</div>
        <div class="table-wrap"><table class="tbl">
          <thead><tr><th>Audio ID</th><th>Name</th><th>Owner (public info)</th><th>Instances</th><th>Hierarchy paths</th><th>Migration</th></tr></thead>
          <tbody>${an.rows.map((r) => {
            const owner = r.details ? `${esc(r.details.creatorName || 'Unknown')} (${esc(r.details.creatorType || '?')} ${esc(r.details.creatorId || '')})${r.ownership === 'owned_by_account' ? ' <span class="chip ok">You</span>' : ''}` : `<span class="muted">${r.raw ? 'No Roblox asset ID' : 'Details unavailable'}</span>`;
            const mig = r.migration ? `${statusChip('uploaded')} <div class="small mono" style="margin-top:4px">→ ${esc(r.migration.newAssetId)}</div> ${statusChip(r.migration.replacementStatus)}` : (r.assetId ? `<span class="chip warn">Not migrated</span>${r.ownership === 'other' ? '<div class="small muted" style="margin-top:4px">Owned by another creator. Migrate only if you have permission.</div>' : ''}` : '<span class="chip">Skipped</span>');
            return `<tr>
              <td>${r.assetId ? `<div class="mono">${esc(r.assetId)}</div><div class="row mt-8">${copyButtons(r.assetId)}</div>` : `<span class="muted small">${esc(r.raw ? r.soundIds.join(', ') || '(empty)' : '—')}</span>`}</td>
              <td>${r.name ? esc(r.name) : '<span class="muted">—</span>'}</td>
              <td>${owner}</td>
              <td><b>${r.count}</b><div class="small muted">${esc(r.containers.join(', '))}</div></td>
              <td><details class="paths"><summary>Show ${r.instances.length} path(s)</summary>${r.instances.slice(0, 200).map((i) => `<div class="path-line">${esc(i.path)}</div>`).join('')}</details></td>
              <td>${mig}</td>
            </tr>`;
          }).join('')}</tbody>
        </table></div>`;
    } else if (selectedScan) {
      analysisHtml = `<div class="note">Press <b>Analyze scan</b> to group duplicate IDs, count how many Sound instances use each one, and check which audio is already owned by the selected account.</div>`;
    }

    root.innerHTML = pageHead('Experience Scanner', 'Scan Sound instances in Roblox Studio with the companion plugin, then analyze the manifest here. The plugin only reads Sound properties; it changes nothing while scanning.',
      `<button class="btn" data-action="bridge-install">${info.pluginInstalled ? 'Reinstall Studio plugin' : 'Install Studio plugin'}</button><button class="btn" data-action="bridge-open">Open Plugins folder</button>`) + `
      <div class="card mb-10">
        <div class="row-between">
          <div><div class="card-title" style="margin-bottom:4px">Studio bridge ${info.running ? statusChip('connected') : statusChip('failed')}</div>
            <div class="small muted">The plugin sends manifests to <span class="mono">http://127.0.0.1:${esc(info.port)}</span> with the pairing token from Settings. ${info.pluginInstalled ? 'The plugin is installed in your Roblox Plugins folder.' : 'The plugin is not installed yet.'} Studio must be restarted after installing.</div></div>
          <div class="row"><button class="btn small" data-action="bridge-restart">Restart bridge</button><button class="btn small" data-action="nav" data-view="settings">Bridge settings</button></div>
        </div>
        ${info.error ? `<div class="note err mt-8">The bridge is not listening: ${esc(info.error)}. Change the port in Settings.</div>` : ''}
      </div>
      ${scans.length ? `<div class="card mb-10" style="padding:12px 14px"><div class="row">
          <select class="select sm" id="scan-select" data-change="scanner-scan" style="flex:1;min-width:240px">${scanOpts}</select>
          <select class="select sm" id="scan-account" data-change="scanner-account" style="min-width:200px">${accountOptions(data.accounts, ui.scanner.accountId, { connectedOnly: false })}</select>
          <button class="btn primary small" data-action="scanner-analyze">Analyze scan</button>
          <button class="btn small" data-action="scanner-to-reuploader" data-id="${ui.scanner.scanId}">Open in Audio Reuploader</button>
        </div></div>${analysisHtml}`
        : emptyState('scan', 'No scan manifests yet', 'Install the Studio plugin and restart Studio. In Studio, open the Plugins tab > Audio Manager, paste the pairing token from Settings, click <b>Scan Entire Experience</b>, then <b>Export Audio Manifest</b>. The scan appears here automatically.', `<button class="btn primary" data-action="bridge-install">Install Studio plugin</button>`)}
      <div class="card mt-14">
        <div class="row-between mb-10"><h3 class="card-title" style="margin:0">Import manifest JSON (manual fallback)</h3><button class="btn small" data-action="scanner-toggle-import">${ui.scanner.showImport ? 'Hide' : 'Show'}</button></div>
        ${ui.scanner.showImport ? `<div class="field"><div class="field-hint">If the localhost connection is blocked, copy the Manifest JSON from the plugin (it is copied to your clipboard automatically on failure) and paste it here.</div>
          <textarea class="textarea mono" id="scanner-json" style="min-height:130px" placeholder='{"source":"entire","placeName":"...","instances":[{"name":"...","path":"...","soundId":"rbxassetid://123","assetId":"123"}]}'></textarea>
          ${ui.scanner.importError ? `<div class="note err">${esc(ui.scanner.importError)}</div>` : ''}
          <div><button class="btn primary small" data-action="scanner-import">Import manifest</button></div></div>` : ''}
      </div>`;
  }

  async function loadReuploaderAnalysis() {
    if (ui.reuploader.loading) return;
    const scanId = ui.reuploader.scanId;
    if (!scanId) return;
    const accountId = ui.reuploader.accountId;
    ui.reuploader.loading = true;
    await renderView();
    try {
      const an = await call('scanner:analyze', { scanId: Number(scanId), accountId: accountId ? Number(accountId) : null });
      ui.reuploader.analysis = an;
      ui.reuploader.analysisKey = `${scanId}|${accountId}`;
    } catch (err) {
      toast(err.message, 'error');
      ui.reuploader.analysis = null;
    } finally {
      ui.reuploader.loading = false;
      await renderView();
    }
  }

  function eligibleForMigration(row) {
    return Boolean(row.assetId && !row.migration);
  }

  // ------------------------------------------------------------------ Audio Reuploader
  async function renderReuploader(root) {
    const [data, migs, files] = await Promise.all([call('scanner:data'), call('migration:list'), call('files:list')]);
    state.accounts = data.accounts;
    const scans = data.scans;
          if (!ui.reuploader.scanId || !scans.some((s) => s.id === ui.reuploader.scanId)) { ui.reuploader.scanId = scans.length ? scans[0].id : null; ui.reuploader.prepared = null; }
    if (!ui.reuploader.accountId || !data.accounts.some((a) => Number(a.id) === Number(ui.reuploader.accountId))) {
      const preferred = data.accounts.find((a) => Number(a.id) === Number(state.activeAccountId) && a.status === 'connected') || data.accounts.find((a) => a.status === 'connected') || data.accounts[0];
      ui.reuploader.accountId = preferred ? preferred.id : null;
    }
    const key = `${ui.reuploader.scanId}|${ui.reuploader.accountId}`;
    if (ui.reuploader.scanId && ui.reuploader.analysisKey !== key && !ui.reuploader.loading) {
      setTimeout(() => { loadReuploaderAnalysis(); }, 10);
    }
    const an = ui.reuploader.analysis && ui.reuploader.analysisKey === key ? ui.reuploader.analysis : null;
    const validFiles = files.filter((f) => f.valid);
    const fileOptsFor = (selectedId) => `<option value="">Choose original audio file…</option>` + validFiles.map((f) => `<option value="${f.id}" ${Number(selectedId) === f.id ? 'selected' : ''}>${esc(f.asset_name || f.file_name)} · ${fmtDur(f.duration)} · ${fmtBytes(f.size)}</option>`).join('');
    let bodyHtml = '';
    if (!scans.length) {
      bodyHtml = emptyState('reupload', 'No Studio scan yet', 'The reuploader works from a scan of your own experience. Open Experience Scanner, install the Studio plugin, scan your place and send the manifest. Then return here to choose which audio to migrate.',
        `<button class="btn primary" data-action="nav" data-view="scanner">Open Experience Scanner</button>`);
    } else if (ui.reuploader.loading) {
      bodyHtml = loadingState('Analyzing the scan and checking audio ownership with Roblox…');
    } else if (an) {
      const eligible = an.rows.filter(eligibleForMigration);
      for (const id of Array.from(ui.reuploader.selected)) if (!eligible.some((r) => r.assetId === id)) ui.reuploader.selected.delete(id);
      const selectedRows = eligible.filter((r) => ui.reuploader.selected.has(r.assetId));
      const allSelected = eligible.length > 0 && selectedRows.length === eligible.length;
      const prepared = ui.reuploader.prepared;
      const rowsHtml = an.rows.map((r) => {
        const canMigrate = eligibleForMigration(r);
        const checked = ui.reuploader.selected.has(r.assetId);
        let mig = '';
        if (r.migration) mig = `${statusChip('uploaded')} <span class="mono small">→ ${esc(r.migration.newAssetId)}</span> ${statusChip(r.migration.replacementStatus)}`;
        else if (!r.assetId) mig = `<span class="chip">No asset ID (skipped)</span>`;
        else mig = `<span class="chip warn">Not migrated</span>`;
        const owner = r.details ? `${esc(r.details.creatorName || '?')} (${esc(r.details.creatorType || '?')})${r.ownership === 'owned_by_account' ? ' <span class="chip ok">Selected account</span>' : ''}` : '<span class="muted">unavailable</span>';
        return `<tr>
          <td class="col-check">${canMigrate ? `<input type="checkbox" data-change="reupload-toggle" data-id="${esc(r.assetId)}" ${checked ? 'checked' : ''}>` : ''}</td>
          <td>${r.assetId ? `<div class="mono">${esc(r.assetId)}</div>` : '<span class="muted small">—</span>'}</td>
          <td>${r.name ? esc(r.name) : '<span class="muted">—</span>'}${r.ownership === 'other' ? '<div class="small muted">Owned by another creator</div>' : ''}</td>
          <td>${owner}</td>
          <td><b>${r.count}</b><div class="small muted">${esc(r.containers.join(', '))}</div></td>
          <td>${mig}</td>
        </tr>`;
      }).join('');

      let panelHtml = '';
      if (selectedRows.length) {
        const itemsAssigned = selectedRows.every((r) => {
          const fid = ui.reuploader.files[r.assetId];
          return fid && validFiles.some((f) => f.id === Number(fid));
        });
        panelHtml = `<div class="card mt-14">
          <h3 class="card-title">Prepare migration (${selectedRows.length} audio ID${selectedRows.length === 1 ? '' : 's'})</h3>
          <div class="note warn mb-10"><div class="note-title">Roblox does not give the original audio file from a Sound ID.</div>This app never downloads audio from Roblox and cannot recover files you do not have. For each audio ID you must supply the original audio file yourself (or a file you are authorized to reuse). If you do not have the file, that audio cannot be migrated.</div>
          ${selectedRows.map((r) => {
            const fid = ui.reuploader.files[r.assetId] || '';
            return `<div class="row" style="padding:7px 0;border-top:1px solid rgba(35,42,56,.6)">
              <div style="min-width:170px"><div class="mono">${esc(r.assetId)}</div><div class="small muted">${esc(r.name || 'Audio')} · used by ${r.count} Sound(s)</div></div>
              <select class="select sm" style="flex:1;min-width:220px" data-change="reupload-file" data-id="${esc(r.assetId)}">${fileOptsFor(fid)}</select>
              <button class="btn tiny" data-action="reupload-import-file" data-id="${esc(r.assetId)}">Import file…</button>
            </div>`;
          }).join('')}
          <label class="checkbox-row mt-8"><input type="checkbox" data-change="reupload-confirm" ${ui.reuploader.confirmOwnership ? 'checked' : ''}>
            <span>I own this audio or have permission from the rights holder to reuse it, and I will respect Roblox's Terms of Use and upload limits.</span></label>
          <div class="row mt-14">
            <button class="btn primary" data-action="reupload-start" ${ui.reuploader.confirmOwnership && itemsAssigned ? '' : 'disabled'}>Queue ${selectedRows.length} migration${selectedRows.length === 1 ? '' : 's'} as @${esc((an.account || {}).username || '')}</button>
            ${!itemsAssigned ? '<span class="small muted">Choose a ready audio file for each selected ID.</span>' : ''}
          </div>
        </div>`;
      }

      const preparedHtml = prepared ? `<div class="note ok mb-10"><div class="note-title">Migration queued</div>${prepared.created.length} task(s) are now in the Upload Queue.${prepared.reused.length ? ` ${prepared.reused.length} ID(s) already had a completed migration and were reused.` : ''} When the upload is done, open Studio &gt; Audio Manager &gt; Import Replacement Mappings to replace the old IDs.</div>` : '';
      bodyHtml = `
        <div class="card mb-10" style="padding:12px 14px"><div class="row">
          <select class="select sm" id="reupload-scan" data-change="reupload-scan" style="flex:1;min-width:230px">${scans.map((s) => `<option value="${s.id}" ${s.id === ui.reuploader.scanId ? 'selected' : ''}>#${s.id} · ${esc(s.place_name || s.game_name || 'Place')} · ${s.instance_count} Sounds · ${esc(fmtDate(s.created_at))}</option>`).join('')}</select>
          <select class="select sm" id="reupload-account" data-change="reupload-account" style="min-width:210px">${accountOptions(data.accounts, ui.reuploader.accountId, { connectedOnly: false })}</select>
          <button class="btn small" data-action="reupload-analyze">Re-analyze</button>
          <button class="btn small" data-action="nav" data-view="scanner">Scanner details</button>
        </div>
        ${an.account && an.account.status !== 'connected' ? `<div class="note warn mt-8">@${esc(an.account.username)} is not ready (${esc(statusText(an.account.status))}). Choose a connected account before starting migrations.</div>` : ''}
        ${!an.account ? `<div class="note warn mt-8">No account connected. Ownership cannot be checked and migrations cannot start until you connect an account.</div>` : ''}
        </div>
        ${preparedHtml}
        <div class="note info mb-10">Scan: <b>${esc(an.gameName || an.placeName || 'experience')}</b> · ${an.totalInstances} Sound instance(s) · ${an.uniqueIds} unique ID(s) · ${eligible.length} can be migrated, ${an.rows.filter((r) => r.migration).length} already migrated. Check the original audio ID before migrating: an asset owned by another creator can only be migrated if you have permission.</div>
        <div class="table-wrap"><table class="tbl">
          <thead><tr><th class="col-check"><input type="checkbox" data-change="reupload-select-all" ${allSelected ? 'checked' : ''} ${eligible.length ? '' : 'disabled'} title="Select all migratable audio IDs"></th><th>Old audio ID</th><th>Original Sound name / catalog name</th><th>Owner</th><th>Used by</th><th>Migration</th></tr></thead>
          <tbody>${rowsHtml}</tbody>
        </table></div>
        ${panelHtml}`;
    } else {
      bodyHtml = `<div class="note">Choose a scan and account, then press <b>Re-analyze</b> to load the grouped audio IDs.</div>`;
    }

    const migRows = migs.length ? migs.map((m) => `<tr>
        <td class="mono">${esc(m.old_asset_id)}</td>
        <td>${m.new_asset_id ? `<div class="mono">${esc(m.new_asset_id)}</div><div class="row mt-8">${copyButtons(m.new_asset_id)}</div>` : '<span class="muted">—</span>'}</td>
        <td>${esc(m.old_name || '')}<div class="small muted">${m.instance_paths.length} Sound path(s)</div></td>
        <td>${m.account_username ? '@' + esc(m.account_username) : '—'}</td>
        <td class="nowrap">${esc(fmtDate(m.uploaded_at))}</td>
        <td>${statusChip(m.upload_status)}</td>
        <td>${statusChip(m.permission_status === 'granted' ? 'granted' : 'pending')}</td>
        <td>${statusChip(m.replacement_status)}</td>
      </tr>`).join('') : '';

    root.innerHTML = pageHead('Audio Reuploader', 'Migrate audio IDs in your own Roblox experiences: map an old Sound ID to a new upload, send the mapping to Studio and replace it with one click (and undo).',
      `<button class="btn" data-action="reupload-export" data-format="json">Export report JSON</button><button class="btn" data-action="reupload-export" data-format="csv">Export report CSV</button>`) + bodyHtml + `
      <div class="card mt-14">
        <h3 class="card-title">Migration history</h3>
        <div class="small muted mb-10">Each mapping is stored permanently: original ID → replacement ID, Sound paths, destination account, upload date, upload status, permission status and Studio replacement status.</div>
        ${migs.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Old ID</th><th>New ID</th><th>Sound</th><th>Account</th><th>Uploaded</th><th>Upload</th><th>Permission</th><th>Replacement</th></tr></thead><tbody>${migRows}</tbody></table></div>`
          : `<div class="muted small">No migrations yet. After Roblox confirms a migration upload it appears here and becomes available to the Studio plugin under Import Replacement Mappings.</div>`}
      </div>
      <div class="card mt-14">
        <h3 class="card-title">Replace IDs in Roblox Studio</h3>
        <div class="note">1. Upload a migration here and wait for <b>Completed</b> in Upload Queue.<br>2. In Studio, open <b>Plugins > Audio Manager</b> and click <b>Import Replacement Mappings</b>.<br>3. Click <b>Preview Changes</b>, review the old → new IDs and select rows.<br>4. Click <b>Apply Replacements</b> and confirm. Only <span class="mono">Sound.SoundId</span> changes; volume, playback speed, looping, roll-off and other properties stay the same.<br>5. A backup is saved first. <b>Undo Replacements</b> restores the old IDs. Studio reports applied/undone changes back to this app.</div>
      </div>
      <div class="card mt-14">
        <div class="row-between"><div><h3 class="card-title" style="margin:0">Advanced: upload a new audio file without a scan</h3><div class="small muted">Use Audio Uploader for normal uploads. Migrations need an old asset ID from a scan.</div></div><button class="btn small" data-action="nav" data-view="uploader">Open Audio Uploader</button></div>
      </div>`;
  }

  // ------------------------------------------------------------------ Experience Permissions
  async function renderPermissions(root) {
    const data = await call('experiences:data');
    state.accounts = data.accounts;
    if (!ui.permissions.grantAccountId || !data.accounts.some((a) => Number(a.id) === Number(ui.permissions.grantAccountId))) {
      ui.permissions.grantAccountId = state.activeAccountId || (data.accounts.find((a) => a.status === 'connected') || {}).id || null;
    }
    for (const id of Array.from(ui.permissions.selectedExp)) if (!data.experiences.some((e) => e.id === id)) ui.permissions.selectedExp.delete(id);
    const selectedExps = data.experiences.filter((e) => ui.permissions.selectedExp.has(e.id));
    const byExp = new Map();
    for (const row of data.associations) {
      if (!byExp.has(row.experience_id)) byExp.set(row.experience_id, []);
      byExp.get(row.experience_id).push(row);
    }
    const cards = data.experiences.length ? data.experiences.map((e) => {
      const assoc = byExp.get(e.id) || [];
      const pendingCount = assoc.filter((a) => a.status !== 'granted').length;
      const expanded = ui.permissions.expanded.has(e.id);
      return `<div class="account-card" style="align-items:flex-start;flex-wrap:wrap">
        <input type="checkbox" data-change="perm-toggle-exp" data-id="${e.id}" ${ui.permissions.selectedExp.has(e.id) ? 'checked' : ''} title="Select experience" style="margin-top:3px">
        <div style="flex:1;min-width:220px">
          <div class="account-name">${esc(e.name || ('Experience ' + e.universe_id))} <span class="muted mono" style="font-weight:400">#${esc(e.universe_id)}</span></div>
          <div class="account-meta">${e.creator_name ? esc(e.creator_name) + ' · ' : ''}${e.group_name ? 'Folder: ' + esc(e.group_name) + ' · ' : ''}${assoc.length} audio asset(s) associated · <span class="chip ok">${assoc.filter((a) => a.status === 'granted').length} granted</span>${pendingCount ? ` <span class="chip warn">${pendingCount} not granted</span>` : ''}</div>
          ${e.notes ? `<div class="small muted mt-8">${esc(e.notes)}</div>` : ''}
          ${expanded && assoc.length ? `<div class="mt-8">${assoc.map((a) => `<div class="exp-asset-row">
              <span class="mono">${esc(a.asset_id)}</span><span style="flex:1">${esc(a.asset_name || '(not in library)')}</span>
              ${statusChip(a.status === 'granted' ? 'granted' : a.status === 'failed' ? 'failed' : 'pending')}
              ${a.error ? `<span class="issue">${esc(a.error)}</span>` : ''}
              <button class="btn tiny" data-action="perm-unassociate" data-exp="${e.id}" data-asset="${esc(a.asset_id)}">Remove</button>
            </div>`).join('')}</div>` : (expanded ? '<div class="small muted mt-8">No audio assets associated yet. Click Associate audio.</div>' : '')}
          <div class="row mt-8">
            <button class="btn tiny" data-action="perm-associate" data-id="${e.id}">Associate audio…</button>
            <button class="btn tiny" data-action="perm-toggle" data-id="${e.id}">${expanded ? 'Hide assets' : 'Show assets (' + assoc.length + ')'}</button>
            <button class="btn tiny primary" data-action="perm-grant" data-id="${e.id}" ${assoc.length ? '' : 'disabled'}>Grant permissions</button>
            <button class="btn tiny" data-action="perm-edit" data-id="${e.id}">Edit</button>
            <button class="btn tiny danger" data-action="perm-delete" data-id="${e.id}">Delete</button>
          </div>
        </div>
      </div>`;
    }).join('<div style="height:10px"></div>') : emptyState('permissions', 'No experiences saved', 'Add a Roblox experience by its universe ID (the number in the Creator Dashboard URL, or game.GameId in Studio). Then associate library audio and grant "Use" permissions.', '');

    root.innerHTML = pageHead('Experience Permissions', 'Grant uploaded audio assets permission to play in specific experiences through Roblox\'s official Asset Permissions API. Only Roblox-confirmed grants are marked as granted.') + `
      <div class="card mb-10" style="padding:12px 14px"><div class="row">
        <input class="input" id="exp-id-input" placeholder="Experience (universe) ID, e.g. 1234567890" style="flex:1;min-width:220px" inputmode="numeric">
        <input class="input" id="exp-name-input" placeholder="Optional name (looked up automatically)" style="flex:1;min-width:200px">
        <button class="btn primary" data-action="perm-add">Add experience</button>
      </div>
      <div class="row mt-8"><span class="small muted">Grant permissions as</span>
        <select class="select sm" data-change="perm-grant-account" style="min-width:220px">${accountOptions(data.accounts, ui.permissions.grantAccountId, { connectedOnly: false })}</select>
        <span class="small muted">The account that owns the audio.</span></div>
      </div>
      ${selectedExps.length ? `<div class="card mb-10" style="padding:11px 14px"><div class="row-between"><div><b>${selectedExps.length} experience(s) selected</b><div class="small muted">Bulk actions apply to all selected experiences.</div></div>
        <div class="row"><button class="btn small primary" data-action="perm-associate-bulk">Associate audio with selected…</button><button class="btn small" data-action="perm-grant-bulk">Grant pending for selected</button></div></div></div>` : ''}
      ${cards}
      <div class="card mt-14">
        <h3 class="card-title">Permissions: how it works</h3>
        <div class="note info">The app uses <span class="mono">PATCH https://apis.roblox.com/asset-permissions-api/v1/assets/permissions</span> with subjectType <b>Universe</b>, action <b>Use</b>, in batches of up to 50 assets. An asset is marked <b>Granted</b> only when its ID is in Roblox's <span class="mono">successAssetIds</span> response.</div>
        <div class="note warn"><div class="note-title">If grants are refused or the API is unavailable</div>Your OAuth app may be refused the <span class="mono">asset-permissions:write</span> scope (for example in limited app categories). Use the official manual workflow: Creator Hub &gt; Creations &gt; Development Items &gt; Audio &gt; select the asset &gt; Permissions &gt; add the experience. You must own the audio and have edit access to the experience. The app shows the exact assets and experiences to select.</div>
        <div class="row mt-8"><button class="btn small" data-action="permissions-open-hub">Open Creator Hub audio</button></div>
      </div>`;
  }

  // ------------------------------------------------------------------ Settings
  async function renderSettings(root) {
    const [settings, info] = await Promise.all([call('settings:get'), call('bridge:info')]);
    state.settings = settings;
    root.innerHTML = pageHead('Settings', 'Local configuration. Everything is stored on this computer: database, encrypted tokens and the Studio bridge token.') + `
      <div class="grid grid-2">
        <div>
          <div class="card">
            <h3 class="card-title">Roblox OAuth 2.0 app</h3>
            <div class="note info mb-10"><div class="note-title">One-time setup in Roblox</div>
              1. Open the <button class="link-btn" data-action="open-external" data-url="https://create.roblox.com/dashboard/credentials?activeTab=OAuthTab">Creator Dashboard &gt; OAuth 2.0 Apps</button> and click <b>Create App</b>.<br>
              2. App category: choose <b>Creation &amp; Productivity Tools</b> (for asset upload and permissions).<br>
              3. Add permission scopes: <span class="mono">openid</span>, <span class="mono">profile</span>, <span class="mono">asset:read</span>, <span class="mono">asset:write</span>, and <span class="mono">asset-permissions:write</span> if your category offers it.<br>
              4. Add redirect URL: <span class="mono selectable">${esc(settings.oauthRedirectUri)}</span> <button class="btn tiny" data-action="copy" data-text="${esc(settings.oauthRedirectUri)}">Copy</button><br>
              5. Copy the <b>Client ID</b> and <b>Secret</b> into the fields below. Keep the redirect port the same as in the URL.<br>
              Apps in private mode allow up to 10 Roblox users, which is enough for your own accounts.
            </div>
            <div class="field"><label class="field-label">Client ID</label><input class="input" id="set-client-id" value="${esc(settings.oauthClientId)}" placeholder="OAuth app Client ID" autocomplete="off"></div>
            <div class="field mt-14"><label class="field-label">Client secret ${settings.hasClientSecret ? '<span class="chip ok">Stored in Windows secure storage</span>' : '<span class="muted">(optional for PKCE public clients, but recommended if Roblox shows one)</span>'}</label>
              <input class="input" id="set-client-secret" type="password" placeholder="Leave blank to keep the current secret" autocomplete="off">
              <label class="checkbox-row mt-8"><input type="checkbox" id="set-remove-secret"> <span>Remove the stored client secret</span></label>
              <div class="field-hint">The secret is encrypted with Windows secure storage and never written to the database, logs or the interface.</div>
            </div>
            <div class="row mt-14">
              <div class="field" style="flex:1"><label class="field-label">Redirect / callback port</label><input class="input" id="set-redirect-port" type="number" min="1024" max="65535" value="${esc(settings.oauthRedirectPort)}"></div>
              <div class="field" style="flex:2"><label class="field-label">Scopes</label><input class="input mono" id="set-scopes" value="${esc(settings.oauthScopes)}"></div>
            </div>
            <div class="field-hint mt-8">Redirect URL to register in Roblox: <span class="mono selectable">${esc(settings.oauthRedirectUri)}</span>. If you change the port, update the redirect URL in the Roblox OAuth app too.</div>
            <div class="row mt-14"><button class="btn primary" data-action="settings-save-oauth">Save OAuth settings</button></div>
          </div>
          <div class="card">
            <h3 class="card-title">FFmpeg (local audio validation and conversion)</h3>
            <div class="row"><div>${settings.ffmpegAvailable ? '<span class="chip ok">FFmpeg found</span>' : '<span class="chip err">FFmpeg not found</span>'}</div><div>${settings.ffprobeAvailable ? '<span class="chip ok">FFprobe found</span>' : '<span class="chip err">FFprobe not found</span>'}</div></div>
            <div class="field mt-14"><label class="field-label">FFmpeg path (leave empty to use PATH)</label><input class="input mono" id="set-ffmpeg" value="${esc(settings.ffmpegPath)}" placeholder="ffmpeg"></div>
            <div class="field mt-14"><label class="field-label">FFprobe path (leave empty to use PATH)</label><input class="input mono" id="set-ffprobe" value="${esc(settings.ffprobePath)}" placeholder="ffprobe"></div>
            <div class="field-hint mt-8">FFmpeg is free and runs only on this computer. It reads audio details (duration, sample rate, channels) and converts files to MP3 when needed. No paid conversion service is used.</div>
            <div class="row mt-14"><button class="btn primary" data-action="settings-save-ffmpeg">Save FFmpeg settings</button></div>
          </div>
        </div>
        <div>
          <div class="card">
            <h3 class="card-title">Roblox Studio bridge ${info.running ? statusChip('connected') : statusChip('failed')}</h3>
            <div class="small muted">The Studio companion plugin connects only to <span class="mono">127.0.0.1</span> and must send this pairing token with every request. Keep the token private; it is stored locally.</div>
            <div class="field mt-14"><label class="field-label">Port</label><div class="input-group"><input class="input" id="set-bridge-port" type="number" min="1024" max="65535" value="${esc(settings.bridgePort)}" style="max-width:130px"><button class="btn" data-action="settings-save-bridge">Save port</button><button class="btn" data-action="bridge-restart">Restart bridge</button></div></div>
            <div class="field mt-14"><label class="field-label">Pairing token</label><div class="input-group"><input class="input mono" id="bridge-token" readonly value="${esc(info.token)}"><button class="btn" data-action="copy" data-text="${esc(info.token)}">Copy token</button></div>
              ${info.error ? `<div class="note err mt-8">${esc(info.error)}</div>` : ''}</div>
            <div class="row mt-14"><button class="btn primary" data-action="bridge-install">${info.pluginInstalled ? 'Reinstall Studio plugin' : 'Install Studio plugin'}</button><button class="btn" data-action="bridge-open">Open Plugins folder</button></div>
            <div class="note mt-14">1. Click <b>Install Studio plugin</b> (copies <span class="mono">RobloxAudioManager.lua</span> to <span class="mono">%LOCALAPPDATA%\\Roblox\\Plugins</span>).<br>2. Restart Roblox Studio. Studio loads the plugin without a place restart.<br>3. Open <b>Plugins > Audio Manager</b>, paste the pairing token and port above, then scan.<br>4. The first plugin request asks Studio for permission to reach 127.0.0.1 — allow it.</div>
            <div class="small muted mt-8">Plugin path: <span class="mono selectable">${esc(info.installedPath)}</span></div>
          </div>
          <div class="card">
            <h3 class="card-title">Local data</h3>
            <dl class="kv"><dt>Data folder</dt><dd class="mono selectable">${esc(settings.dataDir)}</dd><dt>Converted audio</dt><dd class="mono selectable">${esc(settings.conversionDir)}</dd><dt>App version</dt><dd>${esc(settings.version)}</dd></dl>
            <div class="row mt-14"><button class="btn small" data-action="app-open-data">Open data folder</button></div>
            <div class="note mt-14">Database: <span class="mono">ram.db</span> (SQLite, local). Secrets: <span class="mono">secrets.dat</span> (encrypted with Windows secure storage / DPAPI). Roblox passwords and .ROBLOSECURITY cookies are never requested or stored.</div>
          </div>
          <div class="card">
            <h3 class="card-title">Roblox audio limits (checked December 2026)</h3>
            <dl class="kv">
              <dt>Formats</dt><dd>MP3, OGG, WAV, FLAC</dd>
              <dt>Max file size</dt><dd>Less than 20 MB</dd>
              <dt>Max duration</dt><dd>7 minutes</dd>
              <dt>Sample rate</dt><dd>48 kHz or less</dd>
              <dt>Channels</dt><dd>Mono or stereo 2.0, 3.0, 5.1</dd>
              <dt>Monthly uploads</dt><dd>100 per 30 days (ID-verified) or 10 (not verified), per current Roblox docs</dd>
              <dt>Upload API</dt><dd>Open Cloud Assets API (POST /assets/v1/assets), async operation polling</dd>
            </dl>
            <div class="field-hint mt-8">Limits come from Roblox documentation and can change. Quota information is read from Roblox when available; otherwise the app relies on Roblox's response at upload time.</div>
          </div>
        </div>
      </div>`;
  }

  // ================================================================== ACTIONS
  async function handleAction(action, el) {
    const id = el.dataset.id ? Number(el.dataset.id) : null;
    switch (action) {
      case 'nav': await go(el.dataset.view); return;
      case 'refresh': await renderView(); await refreshChrome(); return;
      case 'copy': await call('clipboard:copy', { text: el.dataset.text || '' }); toast('Copied: ' + (el.dataset.text || '')); return;
      case 'open-external': await call('open:external', { url: el.dataset.url }); return;

      // ----- accounts -----
      case 'account-connect': {
        if (ui.accounts.busy) return;
        ui.accounts.busy = true;
        await renderView();
        try {
          const account = await call('account:connect');
          toast(`Connected @${account.username}.`, 'success');
          if (account.status === 'quota_exhausted') toast(`@${account.username} has no audio uploads left this period.`, 'warn');
        } finally {
          ui.accounts.busy = false;
          await renderView();
          await refreshChrome();
        }
        return;
      }
      case 'account-set-active': await call('account:setActive', { id }); toast('Active account changed.'); await renderView(); await refreshChrome(); return;
      case 'account-refresh': {
        const res = await call('account:refreshQuota', { id });
        if (res.warning) toast(res.warning, 'warn'); else toast('Quota refreshed.');
        await renderView(); await refreshChrome(); return;
      }
      case 'account-disconnect': {
        const acct = state.accounts.find((a) => a.id === id);
        confirmModal('Disconnect account', `Disconnect @${esc(acct ? acct.username : id)}? Its saved tokens are revoked and deleted. Upload history and library stay on this computer; you can reconnect later.`, 'Disconnect', async () => {
          await call('account:disconnect', { id });
          toast('Account disconnected.');
          await renderView(); await refreshChrome();
        }, false);
        return;
      }
      case 'account-remove': {
        const acct = state.accounts.find((a) => a.id === id);
        confirmModal('Remove account', `Remove @${esc(acct ? acct.username : id)} from the app? Its tokens are revoked and deleted. Library items already uploaded stay in the library.`, 'Remove account', async () => {
          await call('account:remove', { id });
          toast('Account removed.');
          await renderView(); await refreshChrome();
        });
        return;
      }

      // ----- uploader -----
      case 'uploader-pick': {
        const mode = el.dataset.mode || 'files';
        const paths = await call('files:pick', { mode });
        if (paths && paths.length) await importPaths(paths);
        return;
      }
      case 'uploader-clear-result': ui.uploader.importResult = null; await renderView(); return;
      case 'uploader-clear-selection': ui.uploader.selected.clear(); await renderView(); return;
      case 'uploader-preview': {
        const fid = Number(el.dataset.id);
        togglePreview(el, window.ram.mediaUrl('audio', fid), 'file:' + fid);
        return;
      }
      case 'uploader-upload': {
        if (!ui.uploader.accountId) { toast('Choose a connected account first.', 'warn'); return; }
        const fileIds = Array.from(ui.uploader.selected);
        if (!fileIds.length) return;
        const res = await call('upload:enqueue', { fileIds, accountId: ui.uploader.accountId });
        ui.uploader.selected.clear();
        ui.uploader.importResult = null;
        toast(`Queued ${res.taskIds.length} upload(s).`, 'success');
        await go('queue');
        return;
      }
      case 'file-convert': {
        const trim = el.dataset.trim === '1';
        ui.uploader.converting.add(id);
        await renderView();
        try {
          const res = await call('files:convert', { id, trim });
          if (res.valid) toast('Converted to a Roblox-compatible MP3 copy. The original file is unchanged.', 'success');
          else if (res.issues.some((i) => i.code === 'DURATION')) toast('Converted, but the audio is still longer than 7:00. Use "Trim & convert to 7:00".', 'warn');
          else toast('Converted, but some issues remain: ' + res.issues.map((i) => i.message).join(' '), 'warn');
        } finally {
          ui.uploader.converting.delete(id);
          await renderView();
        }
        return;
      }
      case 'file-details': {
        const files = await call('files:list');
        const f = files.find((x) => x.id === id);
        if (!f) return;
        modal({
          title: 'Audio details', confirmText: 'Save',
          body: `<div class="field"><label class="field-label">Asset name (shown in Roblox and the library)</label><input class="input" id="fd-name" value="${esc(f.asset_name || '')}" maxlength="120"></div>
            <div class="field"><label class="field-label">Description (optional)</label><textarea class="textarea" id="fd-desc" maxlength="1000">${esc(f.description || '')}</textarea></div>
            <div class="field-hint">File: ${esc(f.file_name)} · ${esc(String(f.format || '').toUpperCase())} · ${fmtDur(f.duration)} · ${fmtBytes(f.size)}</div>`,
          onConfirm: async (wrap) => {
            await call('files:update', { id, fields: { asset_name: $('#fd-name', wrap).value.trim(), description: $('#fd-desc', wrap).value } });
            await renderView();
          },
        });
        return;
      }
      case 'file-remove': {
        const f = el.closest('tr');
        try {
          await call('files:remove', { id });
          ui.uploader.selected.delete(id);
          toast('Removed from the queue. The file on disk is untouched.');
          await renderView();
        } catch (err) { toast(err.message, 'error'); }
        void f;
        return;
      }

      // ----- queue -----
      case 'queue-pause': await call('queue:pause'); await renderView(); await refreshChrome(); return;
      case 'queue-resume': await call('queue:resume'); await renderView(); await refreshChrome(); return;
      case 'queue-cancel': await call('queue:cancel', { id }); await renderView(); return;
      case 'queue-retry': await call('queue:retry', { id }); toast('Task queued again.'); await renderView(); return;
      case 'queue-remove': await call('queue:remove', { id }); await renderView(); return;
      case 'queue-clear': {
        confirmModal('Clear finished tasks', 'Remove all completed, failed and canceled tasks from the queue list? Uploaded audio and migrations stay in the library and migration history.', 'Clear finished', async () => {
          await call('queue:clearFinished');
          await renderView(); await refreshChrome();
        }, false);
        return;
      }
      case 'queue-move': {
        const sel = $('#move-' + el.dataset.id);
        if (!sel || !sel.value) { toast('Choose an account to move this task to.', 'warn'); return; }
        await call('queue:move', { id, accountId: Number(sel.value) });
        toast('Task moved to the account you chose.');
        await renderView(); return;
      }

      // ----- library -----
      case 'library-preview': togglePreview(el, window.ram.mediaUrl('asset', id), 'asset:' + id); return;
      case 'library-edit': {
        const data = await call('library:data', { filters: ui.library.filters });
        const a = data.assets.find((x) => x.id === id);
        if (!a) return;
        const folderOpts = `<option value="">No folder</option>` + data.folders.map((fl) => `<option value="${fl.id}" ${Number(a.folder_id) === fl.id ? 'selected' : ''}>${esc(fl.name)}</option>`).join('');
        modal({
          title: 'Edit library item', confirmText: 'Save',
          body: `<div class="field"><label class="field-label">Display name</label><input class="input" id="le-name" value="${esc(a.display_name)}" maxlength="200"></div>
            <div class="field"><label class="field-label">Description</label><textarea class="textarea" id="le-desc">${esc(a.description || '')}</textarea></div>
            <div class="row"><div class="field" style="flex:1"><label class="field-label">Category</label><input class="input" id="le-cat" value="${esc(a.category || 'Uncategorized')}" maxlength="60" list="cat-list"><datalist id="cat-list">${data.categories.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></div>
            <div class="field" style="flex:1"><label class="field-label">Folder</label><select class="select" id="le-folder">${folderOpts}</select></div></div>
            <dl class="kv"><dt>Asset ID</dt><dd class="mono">${esc(a.asset_id)}</dd><dt>Uploaded by</dt><dd>${a.account_username ? '@' + esc(a.account_username) : '—'}</dd><dt>Moderation</dt><dd>${esc(a.moderation_state || 'Unknown')}</dd>${a.old_asset_id ? `<dt>Migrated from</dt><dd class="mono">${esc(a.old_asset_id)}</dd>` : ''}</dl>`,
          onConfirm: async (wrap) => {
            await call('library:update', { id, fields: { display_name: $('#le-name', wrap).value.trim(), description: $('#le-desc', wrap).value, category: $('#le-cat', wrap).value.trim(), folder_id: $('#le-folder', wrap).value || null } });
            await renderView();
          },
        });
        return;
      }
      case 'library-new-folder': {
        modal({
          title: 'New folder', confirmText: 'Create',
          body: `<div class="field"><label class="field-label">Folder name</label><input class="input" id="nf-name" placeholder="e.g. Aircraft sounds" maxlength="60"></div>`,
          onConfirm: async (wrap) => {
            const name = $('#nf-name', wrap).value.trim();
            if (!name) throw new Error('Enter a folder name.');
            await call('library:folders:add', { name });
            toast('Folder created.');
            await renderView();
          },
        });
        return;
      }
      case 'library-delete-folder': {
        confirmModal('Delete folder', 'Delete this folder? Audio assets inside it are kept, but they move to "No folder".', 'Delete folder', async () => {
          await call('library:folders:delete', { id });
          ui.library.filters.folderId = '';
          await renderView();
        });
        return;
      }
      case 'library-clear-filters': ui.library.filters = { search: '', accountId: '', folderId: '', category: '', dateFrom: '', dateTo: '' }; await renderView(); return;
      case 'library-export': {
        const res = await call('library:export', { format: el.dataset.format, filters: ui.library.filters });
        if (!res.canceled) toast(`Exported ${res.count} item(s) to ${res.path}`, 'success');
        return;
      }

      // ----- scanner -----
      case 'bridge-install': {
        const res = await call('bridge:install');
        toast('Studio plugin installed to ' + res.path + '. Restart Roblox Studio to load it.', 'success');
        await renderView(); return;
      }
      case 'bridge-open': await call('bridge:openFolder'); return;
      case 'bridge-restart': {
        const res = await call('bridge:restart');
        if (res && res.ok) toast('Studio bridge restarted on port ' + res.port + '.', 'success'); else toast('Bridge failed to start: ' + (res && res.error ? res.error : 'unknown error'), 'error');
        await renderView(); await refreshChrome(); return;
      }
      case 'scanner-toggle-import': ui.scanner.showImport = !ui.scanner.showImport; ui.scanner.importError = null; await renderView(); return;
      case 'scanner-analyze': {
        const scanSel = $('#scan-select');
        const accSel = $('#scan-account');
        if (scanSel) ui.scanner.scanId = Number(scanSel.value);
        if (accSel) ui.scanner.accountId = accSel.value ? Number(accSel.value) : null;
        ui.scanner.loading = true;
        ui.scanner.analysis = null;
        await renderView();
        try {
          ui.scanner.analysis = await call('scanner:analyze', { scanId: ui.scanner.scanId, accountId: ui.scanner.accountId });
        } finally {
          ui.scanner.loading = false;
          await renderView();
        }
        return;
      }
      case 'scanner-to-reuploader': {
        ui.reuploader.scanId = Number(el.dataset.id);
        ui.reuploader.analysis = null; ui.reuploader.analysisKey = null; ui.reuploader.selected.clear(); ui.reuploader.prepared = null;
        ui.reuploader.accountId = ui.scanner.accountId;
        await go('reuploader');
        return;
      }
      case 'scanner-import': {
        const json = ($('#scanner-json') || {}).value || '';
        ui.scanner.importError = null;
        try {
          const res = await call('scanner:importManifest', { json });
          ui.scanner.scanId = res.scanId;
          ui.scanner.analysis = null;
          ui.scanner.showImport = false;
          toast(`Manifest imported: ${res.instanceCount} Sound instance(s). Click Analyze scan.`, 'success');
        } catch (err) {
          ui.scanner.importError = err.message;
        }
        await renderView();
        return;
      }

      // ----- reuploader -----
      case 'reupload-analyze': {
        ui.reuploader.analysis = null; ui.reuploader.analysisKey = null; ui.reuploader.selected.clear(); ui.reuploader.prepared = null;
        await loadReuploaderAnalysis();
        return;
      }
      case 'reupload-import-file': {
        const oldId = el.dataset.id;
        const paths = await call('files:pick', { mode: 'files' });
        if (!paths || !paths.length) return;
        const res = await call('files:add', { paths });
        const pick = res.added.find((f) => f.valid) || (res.duplicates[0] ? null : null);
        let fileId = pick ? pick.id : null;
        if (!fileId && res.duplicates.length) {
          const files = await call('files:list');
          const existing = files.find((f) => f.id === res.duplicates[0].duplicateOf && f.valid);
          if (existing) fileId = existing.id;
        }
        if (!fileId && res.added.length) {
          const invalid = res.added[0];
          toast(`Imported ${invalid.file_name}, but it needs attention: ${(invalid.issues || []).map((i) => i.message).join(' ')} Open Audio Uploader to convert or fix it.`, 'warn');
          fileId = invalid.id;
        }
        if (fileId) { ui.reuploader.files[oldId] = fileId; toast('Original audio file assigned.'); }
        else if (res.errors.length) toast('Import failed: ' + res.errors[0].error, 'error');
        else if (!res.added.length && !res.duplicates.length) toast('No audio file was imported.', 'warn');
        await renderView();
        return;
      }
      case 'reupload-start': {
        const an = ui.reuploader.analysis;
        if (!an) return;
        const selected = an.rows.filter((r) => ui.reuploader.selected.has(r.assetId) && eligibleForMigration(r));
        if (!selected.length) { toast('Select at least one audio ID.', 'warn'); return; }
        const items = selected.map((r) => ({
          oldAssetId: r.assetId, oldName: r.name || '', fileId: Number(ui.reuploader.files[r.assetId]),
          instancePaths: r.instances.map((i) => i.path),
        }));
        if (items.some((i) => !i.fileId)) { toast('Choose an audio file for every selected ID.', 'warn'); return; }
        const res = await call('migration:prepare', { scanId: ui.reuploader.scanId, accountId: ui.reuploader.accountId, items, confirmOwnership: ui.reuploader.confirmOwnership });
        ui.reuploader.prepared = { ...res, at: new Date().toISOString() };
        ui.reuploader.selected.clear();
        ui.reuploader.confirmOwnership = false;
        toast(`Queued ${res.created.length} migration(s)${res.reused.length ? `, reused ${res.reused.length}` : ''}.`, 'success');
        await renderView();
        await refreshChrome();
        return;
      }
      case 'reupload-export': {
        const res = await call('migration:export', { format: el.dataset.format });
        if (!res.canceled) toast(`Migration report exported (${res.count} row(s)) to ${res.path}`, 'success');
        return;
      }

      // ----- permissions -----
      case 'perm-add': {
        const idVal = ($('#exp-id-input') || {}).value || '';
        const nameVal = ($('#exp-name-input') || {}).value || '';
        const res = await call('experiences:add', { universeId: idVal, name: nameVal.trim() || undefined });
        toast(res.resolved ? `Added "${res.experience.name}".` : `Added experience ${res.experience.universe_id}. Roblox public lookup failed, so you can edit the name.`, res.resolved ? 'success' : 'warn');
        await renderView();
        return;
      }
      case 'perm-toggle': {
        if (ui.permissions.expanded.has(id)) ui.permissions.expanded.delete(id); else ui.permissions.expanded.add(id);
        await renderView(); return;
      }
      case 'perm-edit': {
        const data = await call('experiences:data');
        const e = data.experiences.find((x) => x.id === id);
        if (!e) return;
        modal({
          title: 'Edit experience', confirmText: 'Save',
          body: `<div class="field"><label class="field-label">Name</label><input class="input" id="pe-name" value="${esc(e.name || '')}" maxlength="200"></div>
            <div class="field"><label class="field-label">Folder / group (optional)</label><input class="input" id="pe-group" value="${esc(e.group_name || '')}" placeholder="e.g. Live games" maxlength="200"></div>
            <div class="field"><label class="field-label">Notes</label><textarea class="textarea" id="pe-notes" maxlength="200">${esc(e.notes || '')}</textarea></div>
            <div class="small muted">Universe ID: <span class="mono">${esc(e.universe_id)}</span></div>`,
          onConfirm: async (wrap) => {
            await call('experiences:update', { id, fields: { name: $('#pe-name', wrap).value.trim(), group_name: $('#pe-group', wrap).value.trim(), notes: $('#pe-notes', wrap).value.trim() } });
            await renderView();
          },
        });
        return;
      }
      case 'perm-delete': {
        confirmModal('Delete experience', 'Remove this experience and its audio associations from the app? Permissions already granted in Roblox are not changed.', 'Delete', async () => {
          await call('experiences:remove', { id });
          ui.permissions.selectedExp.delete(id);
          await renderView();
        });
        return;
      }
      case 'perm-unassociate': {
        await call('permissions:unassociate', { experienceId: Number(el.dataset.exp), assetId: el.dataset.asset });
        await renderView(); return;
      }
      case 'perm-associate': await openAssociateModal([id]); return;
      case 'perm-associate-bulk': {
        const ids = Array.from(ui.permissions.selectedExp);
        if (!ids.length) return;
        await openAssociateModal(ids); return;
      }
      case 'perm-grant': {
        if (!ui.permissions.grantAccountId) { toast('Connect and choose an account first.', 'warn'); return; }
        try {
          const task = await call('permissions:grant', { experienceId: id, accountId: Number(ui.permissions.grantAccountId) });
          toast(`Permission grant queued (task #${task.id}). Roblox confirms each asset; statuses update when the task finishes.`);
        } catch (err) { toast(err.message, 'error'); }
        await renderView(); await refreshChrome(); return;
      }
      case 'perm-grant-bulk': {
        const exps = Array.from(ui.permissions.selectedExp);
        if (!exps.length) return;
        let queued = 0; const errors = [];
        for (const expId of exps) {
          try { await call('permissions:grant', { experienceId: expId, accountId: Number(ui.permissions.grantAccountId) }); queued += 1; }
          catch (err) { errors.push(err.message); }
        }
        if (queued) toast(`Queued permission grants for ${queued} experience(s).`, 'success');
        if (errors.length) toast(errors[0], 'warn');
        await renderView(); await refreshChrome(); return;
      }
      case 'permissions-open-hub': await call('permissions:openCreatorHub'); return;

      // ----- settings -----
      case 'settings-save-oauth': {
        const removeSecret = $('#set-remove-secret').checked;
        const secret = $('#set-client-secret').value.trim();
        const patch = {
          oauthClientId: $('#set-client-id').value.trim(),
          oauthRedirectPort: Number($('#set-redirect-port').value),
          oauthScopes: $('#set-scopes').value.trim(),
        };
        if (removeSecret) patch.oauthClientSecret = '';
        else if (secret) patch.oauthClientSecret = secret;
        await call('settings:save', patch);
        toast('OAuth settings saved.', 'success');
        await renderView(); await refreshChrome();
        return;
      }
      case 'settings-save-bridge': {
        await call('settings:save', { bridgePort: Number($('#set-bridge-port').value) });
        toast('Studio bridge port saved.', 'success');
        await renderView(); await refreshChrome();
        return;
      }
      case 'settings-save-ffmpeg': {
        await call('settings:save', { ffmpegPath: $('#set-ffmpeg').value.trim(), ffprobePath: $('#set-ffprobe').value.trim() });
        toast('FFmpeg settings saved.', 'success');
        await renderView();
        return;
      }
      case 'app-open-data': await call('app:openDataFolder'); return;
      default:
        console.warn('Unhandled action:', action);
    }
  }

  async function openAssociateModal(experienceIds) {
    const data = await call('experiences:data');
    const already = new Set(data.associations.filter((a) => experienceIds.includes(a.experience_id)).map((a) => String(a.asset_id)));
    const list = data.assets.map((a) => {
      const isIn = already.has(String(a.asset_id));
      return `<label class="asset-pick" data-pick-text="${esc((a.display_name + ' ' + a.asset_id).toLowerCase())}">
        <input type="checkbox" value="${esc(a.asset_id)}" ${isIn ? 'checked disabled' : ''}>
        <span>${esc(a.display_name || '(no name)')}</span>
        <span class="pick-meta">${esc(a.asset_id)}${isIn ? ' · already associated' : ''}</span>
      </label>`;
    }).join('');
    modal({
      title: `Associate audio with ${experienceIds.length} experience${experienceIds.length === 1 ? '' : 's'}`, confirmText: 'Associate selected', wide: true,
      body: data.assets.length
        ? `<div class="field"><input class="input" id="ap-search" placeholder="Filter audio assets…"></div>
           <div class="asset-pick-list" id="ap-list">${list}</div>
           <div class="field-hint">Associated assets start as <b>Not requested</b>. Nothing is granted until you run Grant permissions and Roblox confirms it.</div>`
        : `<div class="note">The audio library is empty. Upload or migrate audio first.</div>`,
      onConfirm: async (wrap) => {
        const ids = $$('#ap-list input[type=checkbox]:checked', wrap).filter((c) => !c.disabled).map((c) => c.value);
        if (!ids.length) throw new Error('Select at least one audio asset.');
        const res = await call('permissions:associate', { experienceIds, assetIds: ids });
        ui.permissions.selectedExp.clear();
        for (const expId of experienceIds) ui.permissions.expanded.add(expId);
        toast(`Associated ${res.count} link(s).`, 'success');
        await renderView();
      },
    });
    const search = $('#ap-search');
    if (search) search.addEventListener('input', () => {
      const q = search.value.trim().toLowerCase();
      $$('#ap-list .asset-pick').forEach((row) => { row.style.display = !q || row.dataset.pickText.includes(q) ? '' : 'none'; });
    });
  }

  // ================================================================== CHANGE / INPUT
  async function handleChange(change, el) {
    const id = el.dataset.id ? Number(el.dataset.id) : null;
    switch (change) {
      case 'uploader-account': ui.uploader.accountId = el.value ? Number(el.value) : null; await renderView(); return;
      case 'uploader-toggle': if (el.checked) ui.uploader.selected.add(id); else ui.uploader.selected.delete(id); await renderView(); return;
      case 'uploader-select-all': {
        const files = await call('files:list');
        for (const f of files) {
          if (!f.valid) continue;
          if (el.checked) ui.uploader.selected.add(f.id); else ui.uploader.selected.delete(f.id);
        }
        await renderView(); return;
      }
      case 'uploader-name': {
        await call('files:update', { id, fields: { asset_name: el.value.trim() } });
        const f = el.closest('tr');
        if (f) el.blur();
        return;
      }
      case 'library-filter': ui.library.filters[el.dataset.key] = el.value; await renderView(); return;
      case 'scanner-scan': ui.scanner.scanId = Number(el.value); ui.scanner.analysis = null; await renderView(); return;
      case 'scanner-account': ui.scanner.accountId = el.value ? Number(el.value) : null; ui.scanner.analysis = null; await renderView(); return;
      case 'reupload-scan': ui.reuploader.scanId = Number(el.value); ui.reuploader.analysis = null; ui.reuploader.analysisKey = null; ui.reuploader.selected.clear(); ui.reuploader.prepared = null; await renderView(); return;
      case 'reupload-account': ui.reuploader.accountId = el.value ? Number(el.value) : null; ui.reuploader.analysis = null; ui.reuploader.analysisKey = null; await renderView(); return;
      case 'reupload-toggle': if (el.checked) ui.reuploader.selected.add(el.dataset.id); else ui.reuploader.selected.delete(el.dataset.id); await renderView(); return;
      case 'reupload-select-all': {
        const an = ui.reuploader.analysis;
        if (!an) return;
        if (el.checked) for (const r of an.rows) { if (eligibleForMigration(r)) ui.reuploader.selected.add(r.assetId); }
        else ui.reuploader.selected.clear();
        await renderView(); return;
      }
      case 'reupload-file': if (el.value) ui.reuploader.files[el.dataset.id] = Number(el.value); else delete ui.reuploader.files[el.dataset.id]; ui.reuploader.prepared = null; await renderView(); return;
      case 'reupload-confirm': ui.reuploader.confirmOwnership = el.checked; await renderView(); return;
      case 'perm-toggle-exp': if (el.checked) ui.permissions.selectedExp.add(id); else ui.permissions.selectedExp.delete(id); await renderView(); return;
      case 'perm-grant-account': ui.permissions.grantAccountId = el.value ? Number(el.value) : null; await renderView(); return;
      default: void 0;
    }
  }

  let searchTimer = null;
  function handleInput(input, el) {
    if (input === 'library-search') {
      ui.library.filters.search = el.value;
      ui.library.focusSearch = true;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { if (state.view === 'library') renderView(); }, 300);
    }
  }

  // ================================================================== events / init
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    if (el.tagName === 'BUTTON' || el.tagName === 'A') e.preventDefault();
    Promise.resolve(handleAction(el.dataset.action, el)).catch((err) => {
      console.error(err);
      toast(err.message || String(err), 'error');
    });
  });
  document.addEventListener('change', (e) => {
    const el = e.target.closest('[data-change]');
    if (!el) return;
    Promise.resolve(handleChange(el.dataset.change, el)).catch((err) => toast(err.message || String(err), 'error'));
  });
  document.addEventListener('input', (e) => {
    const el = e.target.closest('[data-input]');
    if (el) handleInput(el.dataset.input, el);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { const m = $('.modal-backdrop'); if (m) m.remove(); }
    if (e.key === 'Enter' && state.view === 'permissions' && e.target && e.target.id === 'exp-id-input') {
      const btn = $('[data-action="perm-add"]');
      if (btn) btn.click();
    }
  });

  // Drag and drop anywhere on the Audio Uploader view.
  let dragDepth = 0;
  const mainEl = $('#main');
  mainEl.addEventListener('dragover', (e) => {
    if (state.view !== 'uploader') return;
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) { e.preventDefault(); const dz = $('#dropzone'); if (dz) dz.classList.add('drag'); }
  });
  mainEl.addEventListener('dragenter', (e) => { if (state.view === 'uploader') dragDepth += 1; });
  mainEl.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (dragDepth === 0) { const dz = $('#dropzone'); if (dz) dz.classList.remove('drag'); } });
  mainEl.addEventListener('drop', (e) => {
    if (state.view !== 'uploader') return;
    e.preventDefault(); dragDepth = 0;
    const dz = $('#dropzone'); if (dz) dz.classList.remove('drag');
    handleDrop(e);
  });

  // Auto refresh on main-process events (queue progress, scans, permission results).
  let changedTimer = null;
  window.ram.onChanged(() => {
    if (changedTimer) return;
    changedTimer = setTimeout(async () => {
      changedTimer = null;
      const autoViews = ['dashboard', 'queue', 'accounts', 'permissions', 'settings'];
      if (autoViews.includes(state.view) && !isTyping() && !$('.modal-backdrop')) {
        await renderView();
      }
      await refreshChrome();
    }, 300);
  });

  // Debug hook used by the automated local smoke check.
  window.__ramGo = go;

  // initial load
  (async function init() {
    updateNav();
    await refreshChrome();
    await go('dashboard');
  })().catch((err) => {
    const root = $('#view');
    if (root) root.innerHTML = `<div class="note err"><div class="note-title">Startup error</div>${esc(err.message || String(err))}</div>`;
  });
})();
