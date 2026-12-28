/* Rune shell skin runtime.
 * Complements rune\shell.css: window title + drag, keeping the nav in the rail,
 * small label aliases, and the "Getting started" checklist on the Home tab.
 * Loaded as a classic deferred script from ui\index.html; works on the live DOM
 * through a MutationObserver so Svelte re-renders never strip the additions.
 */
(function () {
  'use strict';

  var VERSION = '1.0.0';
  // injected / pid come from the backend (get_roblox_instances): a client only counts once it
  // answers on its control socket AND the frontend actually attached to it (inject_done), so
  // the overlay always mirrors what the editor backend knows about.
  var RS = { executed: false, injected: false, pid: '', live: [], liveBusy: false };

  function internals() { return window.__TAURI_INTERNALS__; }
  function invoke(cmd, args) {
    try {
      var api = internals();
      if (api && typeof api.invoke === 'function') {
        var p = api.invoke(cmd, args || {});
        if (p && typeof p.catch === 'function') p.catch(function () {});
        return p;
      }
    } catch (e) { /* ignore */ }
    return Promise.resolve(null);
  }

  /* ------------------------------------------------------------------ *
   * Bridge tap: notice Execute / Inject calls for the checklist.
   * ------------------------------------------------------------------ */
  function wrapInvoke() {
    var api = internals();
    if (!api || typeof api.invoke !== 'function' || api.invoke.__runeShell) return;
    var orig = api.invoke;
    var wrapped = function (cmd) {
      var p = orig.apply(this, arguments);
      if (cmd === 'execute_in_instance' || cmd === 'write_execute_file') {
        // Only count an execute that the host accepted; rejected calls (for
        // example an empty script) must leave the checklist step open.
        if (p && typeof p.then === 'function') {
          p.then(function () { RS.executed = true; schedule(); }, function () {});
        } else {
          RS.executed = true;
          schedule();
        }
      }
      return p;
    };
    wrapped.__runeShell = true;
    api.invoke = wrapped;
    try {
      if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke === orig) {
        window.__TAURI__.core.invoke = wrapped;
      }
    } catch (e) { /* ignore */ }
  }

  /* ------------------------------------------------------------------ *
   * Titlebar: "Rune 1.0.0" left-aligned beside the Rune mark + drag +
   * double-click to maximize.
   * ------------------------------------------------------------------ */
  function ensureTitle() {
    var tb = document.querySelector('.app-shell > .root > .tb');
    if (!tb) return;
    var t = document.getElementById('rune-title');
    if (!t) {
      t = document.createElement('div');
      t.id = 'rune-title';
      t.textContent = 'Rune ' + VERSION;
    }
    if (t.parentNode !== tb) tb.appendChild(t);
  }


  function interactive(target) {
    return !!(target && target.closest && target.closest('button, a, input, select, textarea, label, nav.tb-nav, [data-no-drag], .wc-area'));
  }

  document.addEventListener('pointerdown', function (e) {
    if (e.button !== 0) return;
    var t = e.target;
    if (!t || !t.closest || interactive(t)) return;
    var onBar = t.closest('.app-shell > .root > .tb');
    var onRegion = t.closest('[data-tauri-drag-region]');
    if (!onBar && !onRegion) return;
    // start_dragging runs a modal move loop on the Win32 side; fire and forget.
    invoke('plugin:window|start_dragging');
  }, true);

  document.addEventListener('dblclick', function (e) {
    var t = e.target;
    if (!t || !t.closest || interactive(t)) return;
    if (!t.closest('.app-shell > .root > .tb') && !t.closest('[data-tauri-drag-region]')) return;
    invoke('plugin:window|toggle_maximize');
  }, true);

  /* ------------------------------------------------------------------ *
   * The rail is the only nav layout in this shell: undo "Navbar Position".
   * ------------------------------------------------------------------ */
  window.addEventListener('navPositionChange', function () {
    var pos = null;
    try { pos = localStorage.getItem('setting_navPosition'); } catch (e) { /* ignore */ }
    if (pos && pos !== 'top') {
      try { localStorage.setItem('setting_navPosition', 'top'); } catch (e) { /* ignore */ }
      window.dispatchEvent(new Event('navPositionChange'));
    }
  });

  /* ------------------------------------------------------------------ *
   * Label aliases (text nodes Svelte owns; re-applied after re-renders).
   * ------------------------------------------------------------------ */
  function aliasText(scope, from, to) {
    if (!scope) return;
    var walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, null);
    var n;
    while ((n = walker.nextNode())) {
      var v = n.nodeValue;
      if (v && v.trim() === from) n.nodeValue = v.replace(from, to);
    }
  }

  function applyAliases() {
    var explorer = document.querySelector('.explorer-shell');
    if (explorer) aliasText(explorer, 'Auto-Execute', 'Auto Execute');
    var names = document.querySelectorAll('.editor-main-shell .tab-pill .tab-name');
    for (var i = 0; i < names.length; i++) {
      var nm = names[i];
      if (nm.firstChild && nm.firstChild.nodeType === 3 && nm.textContent.trim() === 'Welcome') {
        aliasText(nm, 'Welcome', 'Home');
      }
    }
  }

  /* ------------------------------------------------------------------ *
   * Home tab: "Getting started" checklist driven by real app state.
   * ------------------------------------------------------------------ */
  var ICON_PLUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';

  function applyLiveInstances(list) {
    var att = [];
    if (list && typeof list.length === 'number') {
      for (var i = 0; i < list.length; i++) {
        var it = list[i];
        if (it && it.injected === true && Number(it.pid) > 0) att.push(it);
      }
    }
    var pick = null;
    for (var k = 0; k < att.length; k++) { if (att[k].in_game) { pick = att[k]; break; } }
    if (!pick) pick = att.length ? att[0] : null;
    var was = RS.injected, wasPid = RS.pid;
    RS.live = att;
    RS.injected = !!pick;
    RS.pid = pick ? String(pick.pid) : '';
    if (!RS.injected) RS.executed = false;
    if (was !== RS.injected || wasPid !== RS.pid) schedule();
  }

  function refreshLive() {
    if (RS.liveBusy) return;
    RS.liveBusy = true;
    invoke('get_roblox_instances').then(function (res) {
      RS.liveBusy = false;
      applyLiveInstances(res);
    }, function () { RS.liveBusy = false; });
  }

  function readState() {
    var injected = !!RS.injected;
    var pid = RS.pid || '';
    var hasScriptTab = false;
    var pills = document.querySelectorAll('.editor-main-shell .tab-pill');
    for (var i = 0; i < pills.length; i++) {
      var nm = pills[i].querySelector('.tab-name');
      var t = nm ? nm.textContent.trim() : '';
      if (t && t !== 'Home' && t !== 'Welcome') { hasScriptTab = true; break; }
    }
    return { injected: injected, pid: pid, hasScriptTab: hasScriptTab, executed: RS.executed };
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function renderGs(panel, st) {
    var sig = [st.injected, st.pid, st.hasScriptTab, st.executed].join('|');
    if (panel.getAttribute('data-sig') === sig) return;

    var steps = [
      {
        title: 'Roblox client',
        done: st.injected,
        detail: st.injected
          ? 'Injected into Roblox' + (st.pid ? ' (pid ' + esc(st.pid) + ')' : '') + '.'
          : 'Open Roblox through Exploitstrap with Rune selected, then press Inject.',
        action: st.injected ? '' : 'inject'
      },
      {
        title: 'Write a script',
        done: st.hasScriptTab,
        detail: st.hasScriptTab
          ? 'Your script is open in the editor.'
          : 'Create a new script or open one from the Scripts tab.',
        action: st.hasScriptTab ? '' : 'new'
      },
      {
        title: 'Execute',
        done: st.executed,
        detail: st.executed
          ? 'Your script ran in the attached client.'
          : 'Press Execute in the toolbar to run your script.',
        action: st.executed ? '' : 'exec'
      }
    ];

    var done = 0, current = -1;
    for (var i = 0; i < steps.length; i++) {
      if (steps[i].done) done++;
      else if (current < 0) current = i;
    }

    var html = '<div class="rune-gs-inner">' +
      '<div class="rune-gs-head">' +
        '<div class="rune-gs-heading">' +
          '<h1 class="rune-gs-title">Getting started</h1>' +
          '<span class="rune-gs-count">' + done + ' of ' + steps.length + '</span>' +
        '</div>' +
        '<button type="button" class="rune-gs-btn" data-gs-action="new">' + ICON_PLUS + 'New Script</button>' +
      '</div>' +
      '<p class="rune-gs-sub">Set up Rune and execute your first script.</p>' +
      '<ol class="rune-gs-steps">';

    for (var j = 0; j < steps.length; j++) {
      var s = steps[j];
      var cls = s.done ? ' rune-gs-done' : (j === current ? ' rune-gs-current' : '');
      var glyph = s.done ? '&#10003;' : (j === current ? '!' : '');
      var act = '';
      if (j === current && s.action) {
        var label = s.action === 'inject' ? 'Inject' : (s.action === 'new' ? 'New Script' : 'Execute');
        act = '<div class="rune-gs-step-actions"><button type="button" class="rune-gs-btn rune-gs-btn-sm" data-gs-action="' + s.action + '">' + label + '</button></div>';
      }
      html += '<li class="rune-gs-step' + cls + '">' +
        '<span class="rune-gs-dot" aria-hidden="true">' + glyph + '</span>' +
        '<div class="rune-gs-body">' +
          '<div class="rune-gs-step-title">' + s.title + '</div>' +
          '<div class="rune-gs-step-detail">' + s.detail + '</div>' +
          act +
        '</div>' +
      '</li>';
    }
    html += '</ol></div>';
    panel.innerHTML = html;
    panel.setAttribute('data-sig', sig);
  }

  function clickToolbar(label) {
    var btns = document.querySelectorAll('.editor-main-shell .toolbar-top button');
    for (var i = 0; i < btns.length; i++) {
      if ((btns[i].textContent || '').trim() === label) { btns[i].click(); return true; }
    }
    return false;
  }

  function onGsClick(e) {
    var btn = e.target && e.target.closest ? e.target.closest('[data-gs-action]') : null;
    if (!btn) return;
    var act = btn.getAttribute('data-gs-action');
    if (act === 'new') {
      var add = document.querySelector('.editor-main-shell .tab-add');
      if (add) add.click();
    } else if (act === 'inject') {
      clickToolbar('Inject');
    } else if (act === 'exec') {
      // Execute is only enabled while a script tab is active, so switch to the
      // first script tab before pressing the toolbar button.
      var pills = document.querySelectorAll('.editor-main-shell .tab-pill');
      var target = null;
      for (var i = 0; i < pills.length; i++) {
        var nm = pills[i].querySelector('.tab-name');
        var t = nm ? nm.textContent.trim() : '';
        if (t && t !== 'Home' && t !== 'Welcome') { target = pills[i]; break; }
      }
      if (target && !target.classList.contains('tab-active')) {
        target.click();
        window.setTimeout(function () { clickToolbar('Execute'); }, 400);
      } else {
        clickToolbar('Execute');
      }
    }
  }

  /* The output panel is absolutely positioned over the bottom of the workspace,
     * so reserve its height as bottom padding while the checklist is on screen:
     * that keeps the centered checklist (and its action button) clear of it. */
  var ro = typeof ResizeObserver === 'function' ? new ResizeObserver(function () { schedule(); }) : null;
  var roPanel = null, roWelcome = null;

  function syncSpace(w) {
    var pad = 0;
    var panel = document.querySelector('.editor-main-shell .output-panel');
    if (panel) {
      var pr = panel.getBoundingClientRect();
      var wr = w.getBoundingClientRect();
      if (pr.width > 0 && pr.height > 0 && pr.top > wr.top && pr.top < wr.bottom) {
        pad = Math.round(wr.bottom - pr.top) + 10;
      }
    }
    var next = pad ? pad + 'px' : '';
    if (w.style.paddingBottom !== next) w.style.paddingBottom = next;
    if (ro) {
      if (roPanel !== panel) { if (roPanel) ro.unobserve(roPanel); roPanel = panel; if (panel) ro.observe(panel); }
      if (roWelcome !== w) { if (roWelcome) ro.unobserve(roWelcome); roWelcome = w; ro.observe(w); }
    }
  }

  function applyGs() {
    var w = document.querySelector('.editor-main-shell .welcome');
    if (!w) return;
    if (!w.classList.contains('rune-gs-on')) w.classList.add('rune-gs-on');
    syncSpace(w);
    var panel = null;
    for (var c = w.firstElementChild; c; c = c.nextElementSibling) {
      if (c.id === 'rune-gs') { panel = c; break; }
    }
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'rune-gs';
      panel.addEventListener('click', onGsClick);
      w.appendChild(panel);
    }
    renderGs(panel, readState());
  }

  /* ================================================================== *
   * Rune: settings cleanup (Discord / GitHub Gists / VS Code removed)
   * ================================================================== */
  // Roblox HWID Spoofer is hidden too: the spoofer commands are not available in Rune.
  var HIDE_SECTION_TITLES = { 'github gists': 1, 'discord account': 1, 'vs code integration': 1, 'roblox hwid spoofer': 1 };

  function applySettingsCleanup() {
    var root = document.querySelector('.settings-root');
    if (!root) return;
    var sections = root.querySelectorAll('section.settings-section');
    for (var i = 0; i < sections.length; i++) {
      var sec = sections[i];
      if (sec.classList.contains('rune-hide')) continue;
      var titleEl = sec.querySelector('.section-header .section-title');
      var t = titleEl ? (titleEl.textContent || '').trim().toLowerCase() : '';
      if (HIDE_SECTION_TITLES[t] === 1) sec.classList.add('rune-hide');
    }
  }

  /* ================================================================== *
   * Accounts: cleaned-up sidebar + Roblox page (installer / versions).
   * The Roblox page is the real Settings > Roblox pane: the hidden Settings
   * view keeps the Roblox tab mounted and its pane is surfaced over the
   * Accounts content area while the Roblox item is selected.
   * ================================================================== */
  var DL = { active: false, mount: null, priming: null, activating: null, guarding: false };

  function errText(e) {
    var s;
    if (!e) s = 'Something went wrong.';
    else if (typeof e === 'string') s = e;
    else if (e.message) s = String(e.message);
    else { try { s = JSON.stringify(e); } catch (x) { s = String(e); } }
    s = s.replace(/^(System\.)?([A-Za-z_][\w]*\.)*[A-Za-z_]*Exception:\s*/, '');
    return s;
  }

  function runeRaf() {
    return new Promise(function (res) {
      var done = false;
      var fin = function () { if (!done) { done = true; res(); } };
      (window.requestAnimationFrame || window.setTimeout)(function () { fin(); }, 16);
      window.setTimeout(fin, 80); // rAF can stall while the window is hidden
    });
  }

  function railTab() {
    var on = document.querySelector('nav.tb-nav .nb.nb-on');
    return on ? (on.getAttribute('data-tb-tab') || '') : '';
  }

  function cleanAccountsSidebar(view) {
    var items = view.querySelectorAll('.acc-sub-nav .nav-item');
    for (var i = 0; i < items.length; i++) {
      var b = items[i];
      if (b.classList.contains('rune-dl-nav') || b.classList.contains('rune-hide')) continue;
      var label = (b.textContent || '').trim();
      if (label === 'Multi Launch' || label === 'Generator') b.classList.add('rune-hide');
    }
    var hb = view.querySelectorAll('.acc-header-btn');
    for (var j = 0; j < hb.length; j++) {
      var h = hb[j];
      if (h.classList.contains('rune-hide')) continue;
      var aria = h.getAttribute('aria-label') || '';
      if (aria === 'Filter accounts' || aria === 'Remove all accounts' || h.classList.contains('acc-header-btn--danger')) {
        h.classList.add('rune-hide');
      }
    }
  }

  /* ---- Locating the real Settings > Roblox pane ---------------------- */
  function settingsRootEl() { return document.querySelector('.settings-root'); }

  function robBtn(root) {
    return root.querySelector('.settings-sidebar button.nav-item[aria-label="Roblox"]');
  }

  // Every Settings tab keeps its own .pane-wrap mounted side by side; only the selected
  // one is displayed. Find the Roblox pane by its sections (Download + Installed Versions)
  // instead of assuming it is the first pane in the content area.
  function isRobPane(pane) {
    if (!pane) return false;
    var titles = pane.querySelectorAll('section.settings-section .section-header .section-title');
    var dl = false, iv = false;
    for (var i = 0; i < titles.length; i++) {
      var t = (titles[i].textContent || '').trim().toLowerCase();
      if (t === 'download') dl = true;
      else if (t === 'installed versions') iv = true;
    }
    return dl && iv;
  }

  function robPane(root) {
    var panes = root.querySelectorAll('.settings-content > .pane-wrap');
    for (var i = 0; i < panes.length; i++) {
      if (isRobPane(panes[i])) return panes[i];
    }
    return null;
  }

  // True when the hidden Settings sidebar is actually on its Roblox tab, i.e. the pane
  // above is the displayed one and can be surfaced over the Accounts content area.
  function robActive(root) {
    var active = root.querySelector('.settings-sidebar button.nav-item.nav-active');
    return !!active && active.getAttribute('aria-label') === 'Roblox';
  }

  function robReady(root) {
    return !!(root && robPane(root) && robActive(root));
  }

  // Click the (hidden) Roblox tab in the Settings sidebar until its pane is rendered
  // AND selected.
  function ensureRobloxPane() {
    if (DL.activating) return DL.activating;
    var tries = 0;
    function step() {
      var root = settingsRootEl();
      if (!root) return Promise.resolve(false);
      if (robReady(root)) return Promise.resolve(true);
      var rb = robBtn(root);
      if (!rb || ++tries > 12) return Promise.resolve(false);
      rb.click();
      return runeRaf().then(function () { return runeRaf(); }).then(step);
    }
    var p = step();
    DL.activating = p;
    p.then(function () { if (DL.activating === p) DL.activating = null; }, function () { if (DL.activating === p) DL.activating = null; });
    return p;
  }

  // Settings is mounted lazily. Visit it once in the background (visually frozen on
  // the current view), open the Roblox tab so its pane exists, then go back.
  function primeSettings() {
    if (DL.priming) return DL.priming;
    if (settingsRootEl()) return Promise.resolve(true);
    var htmlEl = document.documentElement;
    var nav = document.querySelector('nav.tb-nav');
    var st = nav ? nav.querySelector('.nb[data-tb-tab="settings"]') : null;
    if (!st) return Promise.resolve(false);
    var prevNb = nav.querySelector('.nb.nb-on');
    var keep = null;
    var stage = document.querySelector('.midshell .content > div');
    var fills = stage ? stage.querySelectorAll(':scope > .abs-fill') : [];
    for (var i = 0; i < fills.length; i++) {
      if (fills[i].style.display !== 'none' && !fills[i].querySelector('.settings-root')) { keep = fills[i]; break; }
    }
    if (stage) stage.classList.add('rune-dl-stage');
    htmlEl.classList.add('rune-prime');
    if (keep) keep.classList.add('rune-prime-keep');
    if (prevNb) prevNb.classList.add('rune-prime-nb');

    var tries = 0;
    function finish() {
      var back = (prevNb && document.contains(prevNb)) ? prevNb : nav.querySelector('.nb[data-tb-tab="editor"]');
      if (back) {
        var cur = nav.querySelector('.nb.nb-on');
        if (cur !== back) back.click();
      }
      return runeRaf().then(function () { return runeRaf(); }).then(function () {
        if (keep) keep.classList.remove('rune-prime-keep');
        if (prevNb) prevNb.classList.remove('rune-prime-nb');
        htmlEl.classList.remove('rune-prime');
        return !!settingsRootEl();
      });
    }
    function step() {
      var root = settingsRootEl();
      if (root) {
        if (robReady(root)) return finish();
        var rb = robBtn(root);
        if (rb && tries < 10) rb.click();
      }
      if (++tries > 18) return finish();
      return runeRaf().then(function () { return runeRaf(); }).then(step);
    }
    st.click();
    var p = runeRaf().then(function () { return runeRaf(); }).then(step);
    DL.priming = p;
    p.then(function () { if (DL.priming === p) DL.priming = null; }, function () { if (DL.priming === p) DL.priming = null; });
    return p;
  }

  function markHost(root) {
    var fill = root.closest ? root.closest('.abs-fill') : null;
    if (!fill) return false;
    var stage = fill.parentElement;
    if (stage) stage.classList.add('rune-dl-stage');
    var old = document.querySelectorAll('.abs-fill.rune-dl-host');
    for (var i = 0; i < old.length; i++) if (old[i] !== fill) old[i].classList.remove('rune-dl-host');
    if (!fill.classList.contains('rune-dl-host')) fill.classList.add('rune-dl-host');
    return true;
  }

  // Settings must never sit on the hidden Roblox tab while it is on screen
  // (e.g. if the Settings view was remounted while the Settings rail is active).
  function guardSettingsTab() {
    if (DL.guarding || railTab() !== 'settings') return;
    if (document.documentElement.classList.contains('rune-dl-view')) return;
    var root = settingsRootEl();
    if (!root) return;
    var active = root.querySelector('.settings-sidebar button.nav-item.nav-active');
    if (!active || active.getAttribute('aria-label') !== 'Roblox') return;
    var keep = root.querySelector('.settings-sidebar button.nav-item[aria-label="Client"]');
    if (!keep) return;
    DL.guarding = true;
    try { keep.click(); } catch (e) { /* ignore */ }
    runeRaf().then(function () { DL.guarding = false; });
  }

  // Surface (or hide) the relocated pane over the Accounts content area.
  function syncDlHost() {
    var htmlEl = document.documentElement;
    guardSettingsTab();
    if (DL.active) htmlEl.classList.add('rune-dl-on'); else htmlEl.classList.remove('rune-dl-on');
    if (!DL.active || railTab() !== 'accounts') { htmlEl.classList.remove('rune-dl-view'); return; }
    var root = settingsRootEl();
    if (!root) {
      htmlEl.classList.remove('rune-dl-view');
      primeSettings().then(function (ok) { if (ok) schedule(); });
      return;
    }
    if (robReady(root)) {
      if (markHost(root) && !htmlEl.classList.contains('rune-dl-view')) htmlEl.classList.add('rune-dl-view');
      return;
    }
    htmlEl.classList.remove('rune-dl-view');
    markHost(root);
    ensureRobloxPane().then(function (ok) {
      if (!ok || !DL.active || railTab() !== 'accounts') return;
      var r2 = settingsRootEl();
      if (robReady(r2) && markHost(r2)) document.documentElement.classList.add('rune-dl-view');
    });
  }

  function bindAccountsNav(view, side, content) {
    var btn = side.querySelector('.rune-dl-nav');
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'nav-item rune-dl-nav';
      btn.setAttribute('aria-label', 'Roblox');
      btn.innerHTML = '<span class="nav-icon-wrap rune-dl-ico-wrap"><span class="rune-nav-mask" aria-hidden="true"></span></span><span class="nav-label">Roblox</span>';
      var games = null, items = side.querySelectorAll('.nav-item');
      for (var i = 0; i < items.length; i++) {
        if ((items[i].textContent || '').trim() === 'Games') { games = items[i]; break; }
      }
      if (games && games.parentNode === side) side.insertBefore(btn, games.nextSibling);
      else side.appendChild(btn);
    }
    if (side.classList.contains('rune-dl-active') !== DL.active) side.classList.toggle('rune-dl-active', DL.active);
    if (btn.classList.contains('nav-active') !== DL.active) btn.classList.toggle('nav-active', DL.active);
    if (DL.active) {
      var others = side.querySelectorAll('.nav-item:not(.rune-dl-nav).nav-active');
      for (var j = 0; j < others.length; j++) others[j].classList.remove('nav-active');
    }
    if (side.__runeDlBound) return;
    side.__runeDlBound = true;
    side.addEventListener('click', function (e) {
      var t = e.target && e.target.closest ? e.target.closest('.nav-item') : null;
      if (!t || !side.contains(t)) return;
      if (t.classList.contains('rune-dl-nav')) {
        if (!DL.active) {
          DL.active = true;
          var cur = side.querySelectorAll('.nav-item:not(.rune-dl-nav).nav-active');
          for (var k = 0; k < cur.length; k++) cur[k].classList.remove('nav-active');
          var sb = side.parentElement;
          if (sb) sb.classList.add('rune-dl-active');
          t.classList.add('nav-active');
          syncDlHost();
        }
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (DL.active) {
        DL.active = false;
        var sb2 = side.parentElement;
        if (sb2) sb2.classList.remove('rune-dl-active');
        var b0 = side.querySelector('.rune-dl-nav');
        if (b0) b0.classList.remove('nav-active');
        syncDlHost();
        // Svelte already toggles nav-active for the clicked item; make sure it is the only one.
        var sib = side.querySelectorAll('.nav-item:not(.rune-dl-nav)');
        for (var m = 0; m < sib.length; m++) sib[m].classList.toggle('nav-active', sib[m] === t);
      }
    });
  }

  function syncDownloader() {
    var view = document.querySelector('.accounts-view');
    if (!view) { DL.mount = null; syncDlHost(); return; }
    var side = view.querySelector('.acc-sub-nav');
    var content = view.querySelector('.acc-shell-content');
    if (!side || !content) return;
    if (DL.mount !== side) {
      // Fresh Accounts mount (first visit or the view was rebuilt): start on the normal list.
      DL.mount = side;
      DL.active = false;
    }
    cleanAccountsSidebar(view);
    bindAccountsNav(view, side, content);
    syncDlHost();
  }

  // Rail switches: leaving Accounts hides the relocated pane at once; opening
  // Settings must never land on the hidden Roblox tab.
  function onRailClick(e) {
    var t = e.target;
    var nb = t && t.closest ? t.closest('nav.tb-nav .nb') : null;
    if (!nb) return;
    var tab = nb.getAttribute('data-tb-tab');
    if (tab === 'accounts') {
      if (DL.active) schedule();
      return;
    }
    var htmlEl = document.documentElement;
    if (htmlEl.classList.contains('rune-dl-view')) htmlEl.classList.remove('rune-dl-view');
    if (tab === 'settings') {
      var root = settingsRootEl();
      if (root) {
        var active = root.querySelector('.settings-sidebar button.nav-item.nav-active');
        if (active && active.getAttribute('aria-label') === 'Roblox') {
          var keep = root.querySelector('.settings-sidebar button.nav-item[aria-label="Client"]');
          if (keep) keep.click();
        }
      }
    }
  }
  document.addEventListener('click', onRailClick, true);

  // Called once the shell is up: get the hidden Settings view ready in the background.
  var primeTimer = null;
  function primeSettingsSoon() {
    if (primeTimer || DL.priming || settingsRootEl()) return;
    if (!document.querySelector('nav.tb-nav .nb[data-tb-tab="settings"]')) return;
    if (railTab() === 'settings') return; // the user is already there
    primeTimer = window.setTimeout(function () {
      primeTimer = null;
      if (settingsRootEl() || DL.priming || railTab() === 'settings') return;
      primeSettings().then(function (ok) { if (ok) schedule(); });
    }, 900);
  }

  /* ================================================================== *
   * Settings > Client: "Libraries" card.
   * Mirrors the internal menu's switches (OTH, RakNet, Net / Volt API, FPS
   * overlay, logs, internal menu, auto update). Rune stores them as the same
   * %APPDATA%\Rune marker files the Module reads and pushes them to running
   * clients through the local bridge, so the internal menu shows the same.
   * ================================================================== */
  var GATES = {
    defs: [
      { key: 'oth', title: 'OTH', desc: 'Over-the-horizon library. On unless disabled here.', lib: true },
      { key: 'raknet', title: 'RakNet', desc: 'RakNet networking library.', lib: true },
      { key: 'net', title: 'Net (Volt API)', desc: 'Volt-style packet API for hooking and sending packets.', lib: true },
      { key: 'fpsOverlay', title: 'FPS overlay', desc: 'Frame-rate overlay drawn over the game.' },
      { key: 'logs', title: 'Internal logs', desc: 'Write logs from the internal menu for troubleshooting.' },
      { key: 'internalUI', title: 'Internal menu', desc: 'The in-game internal menu. On unless disabled here.' },
      { key: 'autoUpdate', title: 'Module auto update', desc: 'Let the internal menu update itself.' }
    ],
    values: null,
    busy: {},
    failed: false,
    note: ''
  };

  function gateDef(key) {
    for (var i = 0; i < GATES.defs.length; i++) if (GATES.defs[i].key === key) return GATES.defs[i];
    return null;
  }

  function gateFootText() {
    if (GATES.failed) return 'Couldn\u2019t read the internal menu settings.';
    if (GATES.note) return GATES.note;
    return 'Shared with the internal menu. OTH, RakNet and Net load on the next inject or teleport.';
  }

  function renderGates(sec) {
    var switches = sec.querySelectorAll('button.rune-sw[data-gate]');
    for (var i = 0; i < switches.length; i++) {
      var b = switches[i];
      var key = b.getAttribute('data-gate');
      var on = !!(GATES.values && GATES.values[key]);
      var busy = !!GATES.busy[key];
      var next = on ? 'true' : 'false';
      if (b.getAttribute('aria-checked') !== next) b.setAttribute('aria-checked', next);
      if (b.classList.contains('rune-sw-on') !== on) b.classList.toggle('rune-sw-on', on);
      if (b.disabled !== busy) b.disabled = busy;
    }
    var foot = sec.querySelector('.rune-lib-foot');
    var txt = gateFootText();
    if (foot && foot.textContent !== txt) foot.textContent = txt;
  }

  function loadGates(force) {
    if (GATES.busy.__loading) return;
    if (GATES.values && !force) return;
    GATES.busy.__loading = true;
    invoke('rune_get_gates').then(function (res) {
      GATES.busy.__loading = false;
      if (res && typeof res === 'object' && !Array.isArray(res) && typeof res.then !== 'function') {
        // Merge over defaults so a missing key still shows its real default state.
        var v = {};
        for (var i = 0; i < GATES.defs.length; i++) {
          var k = GATES.defs[i].key;
          v[k] = typeof res[k] === 'boolean' ? res[k] : false;
        }
        GATES.values = v;
        GATES.failed = false;
      } else if (!GATES.values && res === true) {
        // Preview mock without a backend: keep neutral off states so the card is still usable.
        var d = {};
        for (var j = 0; j < GATES.defs.length; j++) d[GATES.defs[j].key] = false;
        GATES.values = d;
      }
      schedule();
    }, function () {
      GATES.busy.__loading = false;
      GATES.failed = !GATES.values;
      schedule();
    });
  }

  function onGateClick(e) {
    var btn = e.target && e.target.closest ? e.target.closest('button.rune-sw[data-gate]') : null;
    if (!btn || btn.disabled) return;
    var key = btn.getAttribute('data-gate');
    if (!GATES.values || GATES.busy[key]) return;
    var want = !GATES.values[key];
    GATES.values[key] = want;
    GATES.busy[key] = true;
    GATES.note = '';
    schedule();
    invoke('rune_set_gate', { key: key, value: want }).then(function (res) {
      GATES.busy[key] = false;
      if (res && typeof res === 'object') {
        if (res.gates && typeof res.gates === 'object') {
          for (var i = 0; i < GATES.defs.length; i++) {
            var k = GATES.defs[i].key;
            if (typeof res.gates[k] === 'boolean') GATES.values[k] = res.gates[k];
          }
        }
        var pushed = typeof res.pushed === 'number' ? res.pushed : 0;
        var def = gateDef(key);
        if (pushed > 0) GATES.note = 'Applied to ' + pushed + ' running client' + (pushed > 1 ? 's' : '') + '.';
        else if (def && def.lib) GATES.note = 'Saved. Takes effect on the next inject or teleport.';
        else GATES.note = 'Saved.';
      } else {
        GATES.note = 'Saved.';
      }
      schedule();
    }, function (err) {
      GATES.busy[key] = false;
      GATES.values[key] = !want;
      GATES.note = errText(err);
      schedule();
    });
  }

  function buildGatesSection() {
    var sec = document.createElement('section');
    sec.className = 'settings-section rune-lib-section';
    sec.setAttribute('data-rune-lib', '1');
    sec.style.order = '50';
    var html = '<div class="section-header"><h3 class="section-title">Libraries</h3></div><div class="section-body rune-lib-body">';
    for (var i = 0; i < GATES.defs.length; i++) {
      var d = GATES.defs[i];
      html += '<div class="rune-lib-row" data-gate-row="' + d.key + '">' +
        '<div class="rune-lib-copy"><div class="rune-lib-name">' + esc(d.title) + '</div><div class="rune-lib-desc">' + esc(d.desc) + '</div></div>' +
        '<button type="button" role="switch" aria-checked="false" aria-label="' + esc(d.title) + '" class="rune-sw" data-gate="' + d.key + '"><span class="rune-sw-knob"></span></button>' +
      '</div>';
    }
    html += '</div><div class="rune-lib-foot"></div>';
    sec.innerHTML = html;
    sec.addEventListener('click', onGateClick);
    return sec;
  }

  function activeClientPane(root) {
    var active = root.querySelector('.settings-sidebar button.nav-item.nav-active');
    if (!active || active.getAttribute('aria-label') !== 'Client') return null;
    var panes = root.querySelectorAll('.settings-content > .pane-wrap');
    for (var i = 0; i < panes.length; i++) {
      if (getComputedStyle(panes[i]).display === 'none') continue;
      var host = panes[i].querySelector(':scope > .w-full');
      return host || null;
    }
    return null;
  }

  function syncGatesCard() {
    var root = settingsRootEl();
    if (!root) return;
    var host = activeClientPane(root);
    if (!host) return;
    var sec = host.querySelector('section.rune-lib-section[data-rune-lib]');
    if (!sec) {
      sec = buildGatesSection();
      host.appendChild(sec);
    }
    if (!GATES.values) loadGates(false);
    renderGates(sec);
  }

  /* ================================================================== *
   * Luau completions: Roblox globals, classes, services, enums and members.
   * The dataset lives in rune/lua-data.js (window.__RUNE_LUA_DATA).
   * ================================================================== */
  var LUA_KEYWORDS = ['and', 'break', 'continue', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function', 'if', 'in', 'local', 'nil', 'not', 'or', 'repeat', 'return', 'then', 'true', 'until', 'while'];

  function luaSetup() {
    var m = window.__runeMonaco, D = window.__RUNE_LUA_DATA;
    if (!m || !m.languages) return false;
    if (m.__runeLuaDone) return true;
    if (!D || !D.classes || !D.enums || typeof m.languages.registerCompletionItemProvider !== 'function') return false;

    var K = m.languages.CompletionItemKind || {};
    var SNIPPET = (m.languages.CompletionItemInsertTextRule && m.languages.CompletionItemInsertTextRule.InsertAsSnippet) || 4;
    var classes = D.classes, enums = D.enums, libraries = D.libraries || {};
    var classNames = Object.keys(classes), enumNames = Object.keys(enums);
    var services = D.services || [], globals = D.globals || [];
    var kind = function (name, fallback) { return K[name] || fallback; };

    function item(range, label, k, detail, sortPrefix, insert) {
      var it = { label: label, kind: k, detail: detail || '', sortText: sortPrefix + label, filterText: label, range: range };
      if (insert) { it.insertText = insert; it.insertTextRules = SNIPPET; }
      return it;
    }

    function inferLocals(text) {
      var types = {}, mm;
      var re1 = /local\s+([A-Za-z_]\w*)\s*=\s*Instance\s*\.\s*new\s*\(\s*["']([A-Za-z0-9_]+)["']/g;
      var re2 = /local\s+([A-Za-z_]\w*)\s*=\s*game\s*:\s*GetService\s*\(\s*["']([A-Za-z0-9_]+)["']\s*\)/g;
      var re3 = /local\s+([A-Za-z_]\w*)\s*=\s*([A-Z]\w*)\s*\.\s*(?:new|from[A-Za-z]*)\s*\(/g;
      var re4 = /local\s+([A-Za-z_]\w*)\s*=\s*(?:workspace|Workspace)\b/g;
      while ((mm = re3.exec(text))) { if (mm[2] !== 'Instance' && classes[mm[2]]) types[mm[1]] = mm[2]; }
      while ((mm = re1.exec(text))) { if (classes[mm[2]]) types[mm[1]] = mm[2]; }
      while ((mm = re2.exec(text))) { if (classes[mm[2]]) types[mm[1]] = mm[2]; }
      while ((mm = re4.exec(text))) types[mm[1]] = 'Workspace';
      return types;
    }

    function resolveBase(raw, locals) {
      var mm;
      var expr = raw.replace(/\s+/g, '');
      if (!expr) return null;
      if (expr === 'Enum') return { enumNames: true };
      mm = /^Enum\.([A-Za-z_]\w*)$/.exec(expr);
      if (mm) return enums[mm[1]] ? { enumItems: mm[1] } : null;
      mm = /(?:^|:)GetService\(["']([A-Za-z0-9_]+)["']\)$/.exec(expr);
      if (mm) return classes[mm[1]] ? { cls: mm[1], game: mm[1] === 'DataModel' } : null;
      mm = /Instance\.new\(["']([A-Za-z0-9_]+)["']/.exec(expr);
      if (mm && /\)$/.test(expr)) return classes[mm[1]] ? { cls: mm[1] } : null;
      mm = /^([A-Z]\w*)\.\w+\(.*\)$/.exec(expr);
      if (mm && mm[1] !== 'Instance' && mm[1] !== 'Enum' && classes[mm[1]]) return { cls: mm[1] };
      if (!/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(expr)) return null;
      var parts = expr.split('.');
      var root = parts[0], cur = null;
      if (root === 'game') cur = { cls: 'DataModel', game: true };
      else if (root === 'workspace' || root === 'Workspace') cur = { cls: 'Workspace' };
      else if (root === 'script') cur = { cls: 'Script' };
      else if (libraries[root]) cur = { lib: root };
      else if (locals[root]) cur = { cls: locals[root] };
      else if (classes[root]) cur = { cls: root };
      if (!cur) return null;
      for (var i = 1; i < parts.length; i++) {
        var n = parts[i];
        if (cur.cls && classes[n]) { cur = { cls: n, game: false }; continue; }
        return null;
      }
      return cur;
    }

    function pushMembers(out, range, list, sortPrefix) {
      for (var i = 0; i < list.length; i++) {
        var e = list[i], nm = e[0], k = e[1], sig = e[2];
        var isFn = k === 'f';
        var kk = isFn ? kind('Method', 1) : k === 'e' ? kind('Event', 22) : kind('Property', 9);
        var detail = isFn ? (nm + (sig || '()')) : (k === 'e' ? 'Event' : k === 'c' ? 'Callback' : 'Property');
        out.push(item(range, nm, kk, detail, sortPrefix, isFn ? nm + '($0)' : ''));
      }
    }

    function provide(model, position) {
      var line = model.getLineContent(position.lineNumber);
      var before = line.slice(0, position.column - 1);
      var ws = before.length;
      while (ws > 0 && /[\w]/.test(before.charAt(ws - 1))) ws--;
      var word = before.slice(ws);
      var prefix = before.slice(0, ws);
      var range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: ws + 1, endColumn: position.column };
      var out = [], i;
      var locals = inferLocals(model.getValue());
      if (/[.:]\s*$/.test(prefix)) {
        var base = resolveBase(prefix.replace(/[.:]\s*$/, ''), locals);
        if (!base) return { suggestions: [] };
        if (base.enumNames) {
          for (i = 0; i < enumNames.length; i++) out.push(item(range, enumNames[i], kind('Enum', 12), 'Enum', '0'));
        } else if (base.enumItems) {
          var items = enums[base.enumItems] || [];
          for (i = 0; i < items.length; i++) out.push(item(range, items[i], kind('EnumMember', 19), base.enumItems + '.' + items[i], '0'));
        } else if (base.lib) {
          pushMembers(out, range, libraries[base.lib] || [], '0');
        } else if (base.cls) {
          pushMembers(out, range, classes[base.cls] || [], '0');
          if (base.game) {
            for (i = 0; i < services.length; i++) out.push(item(range, services[i], kind('Class', 5), 'Roblox service', '1'));
          }
        }
        return { suggestions: out };
      }
      // Plain identifier position: locals, then Roblox globals, then class / enum names.
      var lnames = Object.keys(locals);
      for (i = 0; i < lnames.length; i++) out.push(item(range, lnames[i], kind('Variable', 4), locals[lnames[i]], '0', lnames[i] + ' = $0'));
      for (i = 0; i < globals.length; i++) {
        var g = globals[i];
        if (g[1] === 'fn') out.push(item(range, g[0], kind('Function', 2), g[2] || '', '0', g[0] + '($0)'));
        else out.push(item(range, g[0], classes[g[0]] ? kind('Class', 5) : kind('Variable', 4), g[2] || '', '0', ''));
      }
      for (i = 0; i < classNames.length; i++) out.push(item(range, classNames[i], kind('Class', 5), 'Roblox class', '1', ''));
      for (i = 0; i < enumNames.length; i++) out.push(item(range, enumNames[i], kind('Enum', 12), 'Enum', '2', ''));
      for (i = 0; i < LUA_KEYWORDS.length; i++) out.push(item(range, LUA_KEYWORDS[i], kind('Keyword', 17), 'keyword', '3', ''));
      return { suggestions: out };
    }

    m.languages.registerCompletionItemProvider('luau', {
      triggerCharacters: ['.', ':', '"', "'"],
      provideCompletionItems: function (model, position) {
        try { return provide(model, position); } catch (e) { return { suggestions: [] }; }
      }
    });
    m.__runeLuaDone = true;
    return true;
  }

  var luaTries = 0;
  var luaTimer = window.setInterval(function () {
    if (luaSetup() || ++luaTries > 120) window.clearInterval(luaTimer);
  }, 500);
  /* ------------------------------------------------------------------ *
   * Apply + observe.
   * ------------------------------------------------------------------ */
  var scheduled = false;
  function apply() {
    scheduled = false;
    wrapInvoke();
    ensureTitle();
    applyAliases();
    applyGs();
    applySettingsCleanup();
    syncDownloader();
    syncGatesCard();
    primeSettingsSoon();
    luaSetup();
  }
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    (window.requestAnimationFrame || window.setTimeout)(function () {
      if (scheduled) apply();
    }, 0);
  }

  function start() {
    document.documentElement.classList.add('rune-shell');
    wrapInvoke();
    var root = document.getElementById('svelte-root') || document.body;
    var mo = new MutationObserver(function () { schedule(); });
    mo.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'] });
    window.addEventListener('resize', schedule);
    apply();
    // Attach state follows the backend: poll the verified instance list (cheap; the
    // host caches each client's ping briefly) so the checklist flips as soon as a client
    // is really attached or goes away.
    refreshLive();
    window.setInterval(refreshLive, 2000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
