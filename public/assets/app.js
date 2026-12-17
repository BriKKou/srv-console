(() => {
  'use strict';

  const boot = JSON.parse(document.getElementById('boot').textContent);
  const strings = boot.strings;
  const locale = boot.lang === 'fr' ? 'fr-FR' : 'en-GB';
  const SVGNS = 'http://www.w3.org/2000/svg';
  const SIZE_UNITS = boot.lang === 'fr' ? ['o', 'Ko', 'Mo', 'Go', 'To', 'Po'] : ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const HISTORY_EVERY = 60;
  const $ = (id) => document.getElementById(id);

  let data = null;
  let history = [];
  const netPrev = {};

  const t = (key, vars = {}) => String(strings[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? ''));

  // DOM building without innerHTML
  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value == null || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
      else el.setAttribute(key, value);
    }
    for (const child of children.flat()) {
      if (child == null || child === false) continue;
      el.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return el;
  }

  function svg(tag, attrs) {
    const el = document.createElementNS(SVGNS, tag);
    for (const [key, value] of Object.entries(attrs || {})) el.setAttribute(key, value);
    return el;
  }

  function icon(name) {
    const el = svg('svg', { class: 'ic', 'aria-hidden': 'true' });
    el.append(svg('use', { href: `#i-${name}` }));
    return el;
  }

  const badge = (lvl, text, dot = true) => h('span', { class: `sc-badge ${lvl}` }, dot && h('i', { class: 'dot' }), text);
  const level = (value, warn, err) => (value >= err ? 'err' : value >= warn ? 'warn' : 'ok');
  const show = (el, visible) => { el.hidden = !visible; };
  const now = () => Date.now() / 1000;
  const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

  // Formatting
  function fmtNumber(value, digits) {
    return new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value);
  }

  function fmtBytes(bytes) {
    if (bytes == null) return '—';
    let value = bytes;
    let i = 0;
    while (value >= 1024 && i < SIZE_UNITS.length - 1) {
      value /= 1024;
      i++;
    }
    return `${fmtNumber(value, i === 0 || value >= 100 ? 0 : 1)} ${SIZE_UNITS[i]}`;
  }

  function fmtDuration(seconds) {
    const sec = Math.max(0, Math.round(seconds));
    const d = Math.floor(sec / 86400);
    const hh = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (d) return `${d} ${t('unit.d')} ${hh} ${t('unit.h')}`;
    if (hh) return `${hh} ${t('unit.h')} ${m} ${t('unit.min')}`;
    if (m) return `${m} ${t('unit.min')}`;
    return `${sec} ${t('unit.s')}`;
  }

  const ago = (ts) => t('time.ago', { d: fmtDuration(now() - ts) });
  const clock = (ts) => new Date(ts * 1000).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const dateTime = (ts) => new Date(ts * 1000).toLocaleString(locale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

  // Actions
  function toast(message) {
    const el = $('toast');
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => el.classList.remove('show'), 3500);
  }

  // Sends an action and returns the answer; throws with the server's reason on refusal
  async function callAction(verb, target) {
    const res = await fetch('api/action.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Console-Action': '1' },
      body: JSON.stringify({ verb, target }),
    });
    const body = await res.json().catch(() => ({}));
    if (!body.ok) throw new Error(body.error || res.statusText);
    return body;
  }

  // Same, reporting a refusal in a toast; true when the server accepted
  async function action(verb, target) {
    try {
      await callAction(verb, target);
      return true;
    } catch (err) {
      toast(t('toast.failed', { error: err.message }));
      return false;
    }
  }

  // Modal window, shared by every dialog: one native <dialog> (focus trap, Esc) filled on demand
  const modal = {
    el: $('modal'),
    onClose: null,
    open(title, onClose) {
      $('modal-title').textContent = title;
      $('modal-body').replaceChildren();
      $('modal-foot').replaceChildren();
      this.onClose = onClose || null;
      if (!this.el.open) this.el.showModal();
    },
    // Falsy entries are skipped, so callers can write `condition && node`
    body(...nodes) {
      $('modal-body').replaceChildren(...nodes.flat().filter(Boolean));
    },
    foot(...nodes) {
      $('modal-foot').replaceChildren(...nodes.flat().filter(Boolean));
    },
    close() {
      this.el.close();
    },
  };
  modal.el.addEventListener('close', () => {
    const done = modal.onClose;
    modal.onClose = null;
    if (done) done();
  });
  // The box fills the dialog, so a click on the dialog itself is a click on the backdrop
  modal.el.addEventListener('click', (e) => { if (e.target === modal.el) modal.close(); });
  $('modal-close').addEventListener('click', () => modal.close());
  const closeButton = () => h('button', { type: 'button', class: 'sc-btn sc-btn--sm', onclick: () => modal.close() }, t('modal.close'));

  // Confirmation in its own small dialog, stacked above an open modal if there is one.
  // typed: a word to type before the button unlocks (the reboot). Resolves true or false.
  modal.confirm = ({ title, text, ok, danger = false, typed = null }) => new Promise((resolve) => {
    const el = $('confirm');
    let answer = false;
    const close = (value) => {
      answer = value;
      el.close();
    };
    const input = typed && h('input', { class: 'sc-input mono', type: 'text', autocomplete: 'off', spellcheck: 'false' });
    const okButton = h('button', { type: 'button', class: `sc-btn sc-btn--sm ${danger ? 'sc-btn--danger' : 'sc-btn--primary'}`, disabled: Boolean(typed), onclick: () => close(true) }, ok);
    const cancel = h('button', { type: 'button', class: 'sc-btn sc-btn--sm', onclick: () => close(false) }, t('confirm.cancel'));
    if (input) {
      input.addEventListener('input', () => { okButton.disabled = input.value.trim() !== typed; });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !okButton.disabled) close(true); });
    }
    $('confirm-title').textContent = title;
    $('confirm-body').replaceChildren(...[h('p', {}, text), input && h('label', { class: 'sc-confirm__type' }, t('confirm.type', { word: typed }), input)].filter(Boolean));
    $('confirm-foot').replaceChildren(cancel, okButton);
    el.onclick = (e) => { if (e.target === el) close(false); };
    el.addEventListener('close', () => resolve(answer), { once: true });
    el.showModal();
    // Safe default: the risky choice is never the one Enter picks by accident
    (input || (danger ? cancel : okButton)).focus();
  });

  // Rows waiting for the outcome of an action, "container:<name>" or "unit:<name>"
  const pending = new Set();
  const findContainer = (name) => (data.docker?.containers || []).find((c) => c.name === name);

  function renderBusy() {
    renderServices();
    renderContainers();
  }

  // After an accepted action: refresh until the row shows the new state, then say how it went
  async function follow(key, check, done, timeout = 60000) {
    pending.add(key);
    renderBusy();
    const until = Date.now() + timeout;
    let ok = false;
    while (!ok && Date.now() < until) {
      await refresh();
      ok = check();
      if (!ok) await sleep(3000);
    }
    pending.delete(key);
    renderBusy();
    toast(ok ? done : t('toast.waiting'));
  }

  // Runs an action on a row: busy marker at once, then follow() until check() holds
  async function rowAction(verb, target, key, check, done) {
    pending.add(key);
    renderBusy();
    const accepted = await action(verb, target);
    if (accepted && data.demo) {
      toast(t('toast.demo'));
    } else if (accepted) {
      await follow(key, check, done);
      return;
    }
    pending.delete(key);
    renderBusy();
  }

  // SMART dialog: report on open, short self-test on request, polled until it ends
  const SMART_POLL = 15000;

  function smartButton(drive, label, several) {
    const name = several ? `${label} (${drive})` : label;
    return h('button', {
      type: 'button',
      class: 'sc-btn sc-btn--ghost sc-disk__smart',
      title: t('smart.open', { name }),
      'aria-label': t('smart.open', { name }),
      onclick: () => openSmart(drive, label),
    }, several ? `${t('smart.button')} ${drive}` : t('smart.button'));
  }

  function openSmart(drive, label) {
    let timer = null;
    let closed = false;
    let wasRunning = false;
    modal.open(t('smart.title', { name: label, drive }), () => {
      closed = true;
      clearTimeout(timer);
    });
    modal.body(h('p', { class: 'sc-modal__note' }, t('smart.loading')));
    modal.foot(closeButton());
    const load = async (verb) => {
      clearTimeout(timer);
      try {
        const { data: report } = await callAction(verb, drive);
        if (closed) return;
        const running = Boolean(report.test && report.test.running);
        if (wasRunning && !running) toast(t('smart.test_done', { drive }));
        wasRunning = running;
        renderSmart(report, () => load('smart-test'));
        if (running) timer = setTimeout(() => load('smart'), SMART_POLL);
      } catch (err) {
        if (closed) return;
        modal.body(h('p', { class: 'sc-modal__note err' }, t('toast.failed', { error: err.message })));
        modal.foot(closeButton());
      }
    };
    load('smart');
  }

  function smartCounter(c) {
    const value = c.key === 'wear' || c.key === 'spare' ? `${c.value}%` : fmtNumber(c.value, 0);
    return [t(`smart.c.${c.key}`), h('span', { class: c.bad ? 'warn' : '' }, value)];
  }

  function renderSmart(r, startTest) {
    const nodes = [];
    if (r.excluded) nodes.push(h('p', { class: 'sc-modal__note' }, t('smart.excluded')));
    const rows = [
      [t('smart.model'), r.model],
      [t('smart.serial'), r.serial],
      [t('smart.firmware'), r.firmware],
      [t('smart.capacity'), r.capacity != null ? fmtBytes(r.capacity) : null],
      [t('smart.link'), [r.protocol, r.type].filter(Boolean).join(' · ') || null],
    ];
    if (!r.available) {
      nodes.unshift(h('p', { class: 'sc-modal__note warn' }, t('smart.unavailable')));
      nodes.push(h('dl', { class: 'sc-kv' }, rows.filter(([, v]) => v != null).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])));
      if (r.messages.length) nodes.push(h('pre', { class: 'sc-modal__raw mono' }, r.messages.join('\n')));
      modal.body(...nodes);
      modal.foot(closeButton());
      return;
    }

    const health = r.passed === false ? badge('err', t('smart.failed')) : r.passed ? badge('ok', t('smart.ok')) : badge('', t('smart.unknown'));
    rows.unshift([t('smart.health'), health]);
    rows.push(
      [t('smart.temp'), r.temp != null ? `${r.temp} °C` : null],
      [t('smart.hours'), r.hours != null ? t('smart.hours_value', { h: fmtNumber(r.hours, 0), y: fmtNumber(r.hours / 8760, 1) }) : null],
      [t('smart.cycles'), r.cycles != null ? fmtNumber(r.cycles, 0) : null],
      ...r.counters.map(smartCounter),
    );
    nodes.push(h('dl', { class: 'sc-kv' }, rows.filter(([, v]) => v != null).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])));

    const test = r.test;
    const section = [h('h3', {}, t('smart.test'))];
    if (!test.supported) {
      section.push(h('p', {}, t('smart.test_unsupported')));
    } else {
      if (test.running) {
        const bar = h('i', {});
        bar.style.width = `${test.remaining == null ? 10 : 100 - test.remaining}%`;
        section.push(
          h('p', {}, test.remaining == null ? t('smart.test_running_nopct') : t('smart.test_running', { n: test.remaining })),
          h('div', { class: 'sc-meter' }, bar),
        );
      }
      const last = test.last;
      section.push(last
        ? h('p', {}, badge(last.passed === false ? 'err' : last.passed ? 'ok' : '', last.result || '—'), ' ',
          t('smart.test_last', { kind: last.kind || '—', h: last.hours != null ? fmtNumber(last.hours, 0) : '—' }))
        : h('p', {}, t('smart.test_none')));
    }
    nodes.push(h('section', { class: 'sc-modal__section' }, section));

    if (r.attributes.length) {
      const head = ['id', 'name', 'value', 'worst', 'thresh', 'raw'].map((k) => h('th', { class: k === 'name' ? '' : 'num' }, t(`smart.attr.${k}`)));
      nodes.push(h('details', { class: 'sc-modal__section' },
        h('summary', {}, t('smart.attributes', { n: r.attributes.length })),
        h('div', { class: 'sc-attrs-wrap' }, h('table', { class: 'sc-attrs mono' },
          h('thead', {}, h('tr', {}, head)),
          h('tbody', {}, r.attributes.map((a) => h('tr', { class: a.failed ? 'err' : '' },
            h('td', { class: 'num' }, a.id), h('td', {}, a.name), h('td', { class: 'num' }, a.value ?? '—'),
            h('td', { class: 'num' }, a.worst ?? '—'), h('td', { class: 'num' }, a.thresh ?? '—'), h('td', { class: 'num' }, a.raw))))))));
    }
    modal.body(...nodes);

    const foot = [];
    if (test.supported) {
      foot.push(h('button', {
        type: 'button',
        class: 'sc-btn sc-btn--sm sc-btn--primary',
        disabled: test.running,
        onclick: (e) => {
          e.currentTarget.disabled = true;
          startTest();
        },
      }, test.running ? t('smart.test_wait') : test.minutes ? t('smart.test_start_min', { n: test.minutes }) : t('smart.test_start')));
    }
    foot.push(closeButton());
    modal.foot(...foot);
  }

  // System updates dialog: the plan, the background job followed live, its result and the way back
  const APT_POLL = 3000;
  const APT_PHASES = { upgrade: ['prepare', 'snapshot', 'install', 'checks'], rollback: ['install', 'checks'] };
  const note = (lvl, text) => h('p', { class: `sc-modal__note ${lvl}` }, text);

  async function fetchApt() {
    const res = await fetch('api/apt.php', { cache: 'no-store', credentials: 'same-origin' });
    if (!res.ok) throw new Error(res.statusText);
    return res.json();
  }

  function openApt() {
    const session = { closed: false, timer: null, lastJob: null, waitFor: null, waited: 0 };
    modal.open(t('apt.title'), () => {
      session.closed = true;
      clearTimeout(session.timer);
    });
    modal.body(note('', t('apt.loading')));
    modal.foot(closeButton());
    aptHome(session);
  }

  async function aptHome(session) {
    try {
      const status = await fetchApt();
      if (session.closed) return;
      session.lastJob = status.job?.id || null;
      if (status.running) {
        followApt(session);
        return;
      }
      modal.body(note('', t('apt.searching')));
      const { data: plan } = await callAction('apt-preview', 'now');
      if (!session.closed) renderAptHome(session, status, plan);
    } catch (err) {
      if (session.closed) return;
      modal.body(note('err', t('toast.failed', { error: err.message })));
      modal.foot(closeButton());
    }
  }

  function renderAptHome(session, status, plan) {
    const pkgs = plan.packages || [];
    const nodes = [];
    if (plan.error) nodes.push(note('warn', t('apt.list_error', { error: plan.error })));
    if (!pkgs.length) {
      nodes.push(h('p', {}, t('apt.none')));
    } else {
      const notes = [t('apt.note_snapshot')];
      if (pkgs.some((p) => p.kernel)) notes.push(t('apt.note_kernel'));
      if (plan.docker) notes.push(t('apt.note_docker'));
      if (plan.web) notes.push(t('apt.note_web'));
      nodes.push(h('ul', { class: 'sc-modal__notes' }, notes.map((n) => h('li', {}, n))));
      nodes.push(h('div', { class: 'sc-attrs-wrap' }, h('table', { class: 'sc-attrs' },
        h('thead', {}, h('tr', {}, h('th', {}, t('apt.col_package')), h('th', {}, t('apt.col_from')), h('th', {}, t('apt.col_to')), h('th', {}))),
        h('tbody', {}, pkgs.map((p) => h('tr', {},
          h('td', { class: 'mono' }, p.name), h('td', { class: 'mono' }, p.from), h('td', { class: 'mono' }, p.to),
          h('td', {}, p.security && badge('warn', t('apt.security'), false), p.kernel && badge('info', t('apt.kernel'), false))))))));
    }
    if (plan.kept_back?.length) nodes.push(h('p', { class: 'sc-caption' }, t('apt.kept_back', { names: plan.kept_back.join(', ') })));
    nodes.push(...aptHistory(session, status));
    modal.body(...nodes);
    modal.foot(pkgs.length > 0 && h('button', { type: 'button', class: 'sc-btn sc-btn--sm sc-btn--primary', onclick: (e) => {
      e.currentTarget.disabled = true;
      startApt(session, 'apt-upgrade', 'now');
    } }, t('apt.start', { n: pkgs.length })), closeButton());
  }

  // Last run, rollback snapshot and held packages, under the plan
  function aptHistory(session, status) {
    const out = [];
    const job = status.job;
    if (job && job.finished) {
      out.push(h('section', { class: 'sc-modal__section' }, h('h3', {}, t('apt.last')), aptResultLine(job), aptProblems(job)));
    }
    const snap = status.snapshots?.[0];
    if (snap) {
      out.push(h('section', { class: 'sc-modal__section' }, h('h3', {}, t('apt.rollback_title')),
        h('p', {}, t('apt.snapshot', { date: dateTime(snap.created), n: snap.count })),
        h('div', {}, h('button', { type: 'button', class: 'sc-btn sc-btn--sm sc-btn--danger', onclick: () => rollbackApt(session, snap) }, t('apt.rollback_btn')))));
    }
    const held = status.held;
    if (held?.packages?.length) {
      out.push(h('section', { class: 'sc-modal__section' }, h('h3', {}, t('apt.held_title')),
        h('p', {}, t('apt.held', { n: held.packages.length, date: held.since ? dateTime(held.since) : '—', names: held.packages.join(', ') })),
        h('div', {}, h('button', { type: 'button', class: 'sc-btn sc-btn--sm', onclick: () => releaseApt(session) }, t('apt.release_btn')))));
    }
    return out;
  }

  function aptResultText(job) {
    if (job.error) return t('apt.result_error', { error: job.error });
    return t(`apt.result_${job.mode === 'rollback' ? 'rollback' : 'upgrade'}_${job.ok ? 'ok' : 'problems'}`, { n: (job.packages || []).length, p: (job.problems || []).length });
  }

  function aptResultLine(job) {
    return h('p', {}, badge(job.ok ? 'ok' : 'warn', dateTime(job.finished), false), ' ', aptResultText(job));
  }

  function aptProblems(job) {
    const list = job.problems || [];
    return list.length > 0 && h('ul', { class: 'sc-modal__notes' }, list.map((p) => h('li', {}, t('apt.problem', { kind: t(`apt.kind.${p.kind}`), name: p.name }))));
  }

  async function startApt(session, verb, target) {
    try {
      await callAction(verb, target);
      if (data.demo) {
        toast(t('toast.demo'));
        return;
      }
      // Until the new job writes its first state, the file still holds the previous one
      session.waitFor = session.lastJob;
      session.waited = 0;
      followApt(session);
      refresh();
    } catch (err) {
      toast(t('toast.failed', { error: err.message }));
    }
  }

  async function followApt(session) {
    try {
      const status = await fetchApt();
      if (session.closed) return;
      const job = status.job;
      const stale = !status.running && job && job.id === session.waitFor && session.waited++ < 10;
      if (!stale && !status.running && job && job.finished) {
        session.lastJob = job.id;
        renderAptDone(session, status);
        refresh();
        return;
      }
      renderAptProgress(stale ? null : status);
    } catch (err) {
      // The job may be restarting the web server: keep the last view and try again
      if (session.closed) return;
      const lost = $('apt-lost');
      if (lost) lost.hidden = false;
    }
    session.timer = setTimeout(() => followApt(session), APT_POLL);
  }

  function renderAptProgress(status) {
    const job = status?.job || { mode: 'upgrade', phase: 'prepare' };
    const phases = APT_PHASES[job.mode] || APT_PHASES.upgrade;
    const current = phases.indexOf(job.phase);
    const label = (p) => t(`apt.phase.${job.mode === 'rollback' && p === 'install' ? 'reinstall' : p}`);
    const log = h('pre', { class: 'sc-modal__raw sc-modal__log mono' }, (status?.log || []).join('\n'));
    modal.body(
      h('p', {}, t('apt.running_note')),
      h('ol', { class: 'sc-steps' }, phases.map((p, i) => h('li', { class: i < current ? 'done' : i === current ? 'now' : '' },
        i === current ? h('span', { class: 'spin' }, icon('rotate')) : h('i', { class: 'dot' }), label(p)))),
      h('p', { id: 'apt-lost', class: 'sc-modal__note warn', hidden: true }, t('apt.lost')),
      log,
    );
    log.scrollTop = log.scrollHeight;
    modal.foot(closeButton());
  }

  function renderAptDone(session, status) {
    const job = status.job;
    const nodes = [note(job.error ? 'err' : job.ok ? 'ok' : 'warn', aptResultText(job)), aptProblems(job)];
    if (!job.ok && !job.error) nodes.push(h('p', {}, t('apt.problems_hint')));
    if (job.reboot_required) nodes.push(note('info', t('apt.reboot')));
    if (job.skipped?.length) nodes.push(h('p', { class: 'sc-caption' }, t('apt.skipped', { names: job.skipped.join(', ') })));
    nodes.push(h('details', { class: 'sc-modal__section' }, h('summary', {}, t('apt.log')),
      h('pre', { class: 'sc-modal__raw sc-modal__log mono' }, (status.log || []).join('\n'))));
    modal.body(...nodes);
    const snap = status.snapshots?.[0];
    const canUndo = job.mode === 'upgrade' && snap && snap.id === job.snapshot;
    modal.foot(canUndo && h('button', { type: 'button', class: 'sc-btn sc-btn--sm sc-btn--danger', onclick: () => rollbackApt(session, snap) }, t('apt.rollback_btn')), closeButton());
    toast(aptResultText(job));
  }

  async function rollbackApt(session, snap) {
    const ok = await modal.confirm({ title: t('apt.rollback_title'), text: t('apt.rollback_confirm', { n: snap.count, date: dateTime(snap.created) }), ok: t('apt.rollback_btn'), danger: true });
    if (ok) startApt(session, 'apt-rollback', snap.id);
  }

  async function releaseApt(session) {
    const ok = await modal.confirm({ title: t('apt.held_title'), text: t('apt.release_confirm'), ok: t('apt.release_btn') });
    if (!ok || !(await action('apt-release', 'now'))) return;
    toast(t('apt.released'));
    refresh();
    aptHome(session);
  }

  // kind: "container" (followed until it has restarted) or "unit" (systemd, refreshed once)
  function restartButton(target, kind, label, withText) {
    const key = `${kind}:${target}`;
    const busy = pending.has(key);
    return h('button', {
      type: 'button',
      class: `sc-btn sc-btn--sm${withText ? '' : ' sc-btn--icon sc-btn--ghost'}${busy ? ' spin' : ''}`,
      disabled: busy,
      title: t('svc.restart', { name: label }),
      'aria-label': t('svc.restart', { name: label }),
      onclick: async () => {
        const ok = await modal.confirm({ title: t('confirm.restart_title'), text: t('confirm.restart', { name: label }), ok: t('containers.restart') });
        if (!ok) return;
        const before = findContainer(target)?.started_at;
        const check = kind === 'container'
          ? () => { const c = findContainer(target); return Boolean(c) && c.state === 'running' && c.started_at !== before; }
          : () => true;
        rowAction('restart', target, key, check, t('toast.restarted', { name: label }));
      },
    }, icon('rotate'), withText && t('containers.restart'));
  }

  // Waiting image update: a badge (table) or an icon button (services list), clickable when the
  // container may be acted on; recreates it on the image already pulled
  function updateBadge(target, label, compact) {
    if (!target) return h('span', { class: compact ? 'sc-upd-dot' : '', title: t('svc.update_title') }, compact ? icon('download') : badge('info', t('svc.update'), false));
    return h('button', {
      type: 'button',
      class: compact ? 'sc-btn sc-btn--sm sc-btn--icon sc-btn--ghost sc-btn--update info' : 'sc-badge info sc-badge--btn',
      title: t('svc.update_apply', { name: label }),
      'aria-label': t('svc.update_apply', { name: label }),
      onclick: async () => {
        const ok = await modal.confirm({ title: t('confirm.update_title'), text: t('confirm.update', { name: label }), ok: t('svc.update_ok') });
        if (!ok) return;
        const check = () => { const c = findContainer(target); return Boolean(c) && !c.update && c.state === 'running'; };
        rowAction('update', target, `container:${target}`, check, t('toast.updated', { name: label }));
      },
    }, icon('download'), !compact && t('svc.update'));
  }

  // Charts
  function linePath(points, height, max) {
    return points.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${(height - (Math.min(p[1], max) / max) * height).toFixed(1)}`).join(' ');
  }

  function spark(el, values, max) {
    const box = el.viewBox.baseVal;
    const clean = values.filter((v) => v != null);
    el.replaceChildren();
    if (clean.length < 2) return;
    const top = max || Math.max(...clean) * 1.15 || 1;
    const points = clean.map((v, i) => [(i / (clean.length - 1)) * box.width, v]);
    const line = linePath(points, box.height, top);
    el.append(svg('path', { class: 'area', d: `${line} L${box.width},${box.height} L0,${box.height} Z` }), svg('path', { class: 'line', d: line }));
  }

  function rxRates(points) {
    const out = [];
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      const dt = b.t - a.t;
      out.push(dt > 0 && a.rx != null && b.rx != null && b.rx >= a.rx ? (b.rx - a.rx) / dt : null);
    }
    return out;
  }

  function renderChart() {
    const el = $('chart');
    const W = 560;
    const H = 180;
    const from = now() - 86400;
    el.replaceChildren();
    for (let i = 0; i <= 4; i++) el.append(svg('line', { class: 'grid', x1: 0, x2: W, y1: (H / 4) * i, y2: (H / 4) * i }));
    const points = history.filter((p) => p.t >= from);
    const x = (ts) => ((ts - from) / 86400) * W;
    const series = (key) => points.filter((p) => p[key] != null).map((p) => [x(p.t), p[key]]);

    const cpu = series('cpu');
    if (cpu.length > 1) {
      const line = linePath(cpu, H, 100);
      el.append(svg('path', { class: 'cpu-area', d: `${line} L${cpu[cpu.length - 1][0]},${H} L${cpu[0][0]},${H} Z` }), svg('path', { class: 'cpu', d: line }));
    }
    const ram = series('ram');
    if (ram.length > 1) el.append(svg('path', { class: 'ram', d: linePath(ram, H, 100) }));
    const temp = series('temp');
    if (temp.length > 1) el.append(svg('path', { class: 'temp', d: linePath(temp, H, 100) }));

    const labels = [];
    for (let i = 0; i <= 8; i++) {
      const hour = new Date((from + 10800 * i) * 1000).getHours();
      labels.push(h('span', {}, i === 8 ? t('chart.now') : `${String(hour).padStart(2, '0')}h`));
    }
    $('chart-x').replaceChildren(...labels);
  }

  // Panels
  function renderHeader() {
    const sys = data.system;
    $('host').textContent = sys.hostname;
    $('updated').textContent = t('header.updated', { time: clock(now()) });
    $('side-uptime').textContent = t('side.uptime', { d: fmtDuration(sys.uptime) });
    const root = data.disks.find((d) => d.mount === '/');
    if (root) {
      $('side-disk').textContent = `${root.percent}%`;
      const bar = $('side-disk-bar');
      bar.style.width = `${root.percent}%`;
      bar.className = root.percent >= 95 ? 'err' : root.percent >= 85 ? 'warn' : '';
    }
    show($('reboot-btn'), data.capabilities.reboot);
  }

  function setKpi(id, value, lvl, badgeText, sub) {
    const card = $(id);
    show(card, true);
    card.querySelector('.sc-kpi__value').textContent = value;
    const b = card.querySelector('.sc-badge');
    b.className = `sc-badge ${lvl || ''}`;
    b.textContent = badgeText || '';
    const subEl = card.querySelector('.sc-kpi__sub');
    if (subEl) subEl.textContent = sub || '';
  }

  function renderKpis() {
    const recent = history.slice(-120);
    const load = data.load.percent;
    setKpi('kpi-cpu', `${load[0]}%`, level(load[0], 70, 90), t('kpi.cpu_badge', { p: load[2] }));
    spark($('kpi-cpu').querySelector('.sc-spark'), recent.map((p) => p.cpu), 100);

    const mem = data.memory;
    setKpi('kpi-ram', `${mem.percent}%`, level(mem.percent, 80, 92), t('kpi.ram_badge', { used: fmtBytes(mem.used) }));
    spark($('kpi-ram').querySelector('.sc-spark'), recent.map((p) => p.ram), 100);

    const temp = data.cpu.temp;
    if (temp == null) {
      show($('kpi-temp'), false);
    } else {
      const lvl = level(temp, 80, 95);
      setKpi('kpi-temp', `${temp} °C`, lvl, t(`kpi.temp_${lvl}`));
      spark($('kpi-temp').querySelector('.sc-spark'), recent.map((p) => p.temp), 100);
    }

    const svcs = data.services;
    if (!svcs.length) {
      show($('kpi-services'), false);
    } else {
      const down = svcs.filter((s) => !s.up);
      setKpi('kpi-services', `${svcs.length - down.length}/${svcs.length}`, down.length ? 'err' : 'ok',
        down.length ? t('kpi.services_down', { n: down.length }) : t('kpi.services_all'),
        down.map((s) => s.name).join(', '));
    }

    const b = data.backup;
    if (!b) {
      show($('kpi-backup'), false);
    } else if (!b.present) {
      setKpi('kpi-backup', '—', 'warn', t('kpi.backup_missing'), '');
    } else {
      const age = b.last_success ? now() - b.last_success : null;
      const tooOld = data.alerts.some((a) => a.key === 'backup_old');
      const lvl = !b.ok ? 'err' : tooOld ? 'warn' : 'ok';
      const text = !b.ok ? t('kpi.backup_failed') : tooOld ? t('kpi.backup_old') : t('kpi.backup_ok');
      setKpi('kpi-backup', age == null ? t('kpi.backup_never') : fmtDuration(age).replace(/ \d+ \S+$/, ''), lvl, text, b.detail || '');
    }

    const u = data.updates;
    if (!u) {
      show($('kpi-updates'), false);
    } else {
      const lvl = u.security ? 'warn' : u.reboot_required ? 'info' : 'ok';
      const text = u.security ? t('kpi.updates_security', { n: u.security }) : u.reboot_required ? t('kpi.updates_reboot') : t('kpi.updates_ok');
      const images = data.images?.available?.length || 0;
      const sub = [u.reboot_required ? t('kpi.updates_reboot_sub') : t('kpi.updates_sub'), images && t('kpi.images_sub', { n: images })];
      setKpi('kpi-updates', u.total == null ? '—' : String(u.total), lvl, text, sub.filter(Boolean).join(' · '));
    }
    renderAptButton();
  }

  // Button of the updates tile: apply, follow a job, or reach the rollback and held packages
  function renderAptButton() {
    const box = $('kpi-updates-acts');
    const ap = data.capabilities.apt ? data.apt : null;
    const total = data.updates?.total || 0;
    let kind = null;
    if (ap && ap.running) kind = 'running';
    else if (ap && total > 0) kind = 'update';
    else if (ap && (ap.snapshot || ap.held)) kind = 'details';
    // Rebuilt only when it changes: the tile is redrawn every few seconds
    if (box.dataset.kind === String(kind)) return;
    box.dataset.kind = String(kind);
    box.replaceChildren(kind && h('button', {
      type: 'button',
      class: `sc-btn sc-btn--sm${kind === 'update' ? ' sc-btn--primary' : ''}${kind === 'running' ? ' spin' : ''}`,
      onclick: () => openApt(),
    }, icon(kind === 'running' ? 'rotate' : 'download'), t(`apt.btn_${kind}`)));
  }

  function renderServices() {
    const list = data.services;
    show($('services'), list.length > 0);
    $('split').classList.toggle('sc-split--single', list.length === 0);
    if (!list.length) return;
    $('services-count').textContent = t('services.count', { up: list.filter((s) => s.up).length, total: list.length });
    $('services-list').replaceChildren(...list.map((s) => {
      const busy = Boolean(s.target) && pending.has(`${s.kind}:${s.target}`);
      return h('li', {},
        busy ? badge('info', t('state.working')) : badge(s.up ? 'ok' : 'err', s.up ? t('svc.online') : t('svc.offline')),
        h('code', { title: s.name }, s.name),
        h('span', { class: 'port' }, `:${s.port}`),
        h('span', { class: 'acts' },
          s.update && !busy && updateBadge(s.kind === 'container' ? s.target : null, s.name, true),
          s.url && h('a', { class: 'sc-btn sc-btn--sm sc-btn--icon sc-btn--ghost', href: s.url, target: '_blank', rel: 'noopener noreferrer', title: t('svc.open', { name: s.name }), 'aria-label': t('svc.open', { name: s.name }) }, icon('external')),
          s.target && restartButton(s.target, s.kind, s.name, false)),
      );
    }));
  }

  function containerState(c) {
    if (c.state === 'running') {
      if (c.health === 'unhealthy') return { lvl: 'err', text: t('state.unhealthy') };
      if (c.health === 'starting') return { lvl: 'warn', text: t('state.starting') };
      return { lvl: 'ok', text: c.health === 'healthy' ? t('state.healthy') : t('state.running') };
    }
    const key = `state.${c.state}`;
    return { lvl: ['restarting', 'dead'].includes(c.state) ? 'err' : 'warn', text: key in strings ? t(key) : c.state };
  }

  function renderContainers() {
    const docker = data.docker;
    show($('containers'), Boolean(docker && docker.available));
    if (!docker || !docker.available) return;
    const list = docker.containers;
    $('containers-count').textContent = t('containers.count', { up: list.filter((c) => c.state === 'running').length, total: list.length });
    $('containers-body').replaceChildren(...list.map((c) => {
      const busy = pending.has(`container:${c.name}`);
      const st = busy ? { lvl: 'info', text: t('state.working') } : containerState(c);
      const upd = c.update && !busy;
      return h('tr', {},
        h('td', {}, h('strong', { title: c.image }, c.name), h('small', {}, c.image)),
        h('td', { class: 'mono sc-col-wide' }, c.version || '—'),
        h('td', {}, badge(st.lvl, st.text), upd && ' ', upd && updateBadge(c.restartable ? c.name : null, c.name)),
        h('td', { class: 'mono' }, c.state === 'running' && c.started_at ? fmtDuration(now() - c.started_at) : '—'),
        h('td', { class: 'num mono' }, c.cpu == null ? '—' : `${fmtNumber(c.cpu, 2)}%`),
        h('td', { class: 'num mono' }, fmtBytes(c.mem)),
        h('td', { class: 'mono sc-col-scroll' }, c.version || '—'),
        h('td', { class: 'num' }, c.restartable && restartButton(c.name, 'container', c.name, true)),
      );
    }));
    fitTables();
  }

  // Flags tables that overflow; measured without the flag, since it hides the image and narrows the table
  function fitTables() {
    document.querySelectorAll('.sc-table-wrap').forEach((wrap) => {
      wrap.classList.remove('is-scroll');
      wrap.classList.toggle('is-scroll', wrap.scrollWidth > wrap.clientWidth);
    });
  }

  function renderStorage() {
    const disks = data.disks;
    const smart = data.smart || [];
    show($('storage'), disks.length > 0 || smart.length > 0);
    $('disks').replaceChildren(...disks.map((d) => {
      // Width set through CSSOM: a style attribute would be blocked by the CSP
      const bar = h('i', { class: d.percent >= 95 ? 'err' : d.percent >= 85 ? 'warn' : '' });
      bar.style.width = `${d.percent}%`;
      const label = d.label || d.mount;
      const drives = data.capabilities.smart ? d.drives || [] : [];
      return h('div', { class: 'sc-disk' },
        h('div', { class: 'sc-disk__head' },
          h('span', { class: 'sc-disk__name' }, label, drives.map((drive) => smartButton(drive, label, drives.length > 1))),
          h('span', {}, `${d.percent}% · ${fmtBytes(d.used)} / ${fmtBytes(d.used + d.avail)}`)),
        h('div', { class: 'sc-meter' }, bar));
    }));
    $('smart').replaceChildren(...smart.map((s) => {
      const parts = [s.label, s.passed === false ? t('smart.failed') : s.standby ? t('smart.standby') : t('smart.ok')];
      if (s.temp != null) parts.push(`${s.temp} °C`);
      if (s.wear != null) parts.push(t('smart.wear', { n: s.wear }));
      return badge(s.passed === false ? 'err' : s.standby ? '' : 'ok', parts.join(' · '));
    }));
  }

  function renderNetwork() {
    const stamp = now();
    $('net-list').replaceChildren(...data.network.map((n) => {
      // First render has no previous sample: borrow the last two history points
      const last = history.slice(-2);
      const prev = netPrev[n.name] || (last.length === 2 && last[0].rx != null ? { rx: last[0].rx, tx: last[0].tx, t: last[0].t, end: last[1] } : null);
      let down = '—';
      let up = '—';
      if (prev) {
        const end = prev.end ? { rx: prev.end.rx, tx: prev.end.tx, t: prev.end.t } : { rx: n.rx, tx: n.tx, t: stamp };
        const dt = end.t - prev.t;
        if (dt > 0) {
          down = `${fmtBytes(Math.max(0, (end.rx - prev.rx) / dt))}/s`;
          up = `${fmtBytes(Math.max(0, (end.tx - prev.tx) / dt))}/s`;
        }
      }
      netPrev[n.name] = { rx: n.rx, tx: n.tx, t: stamp };
      return h('div', { class: 'sc-net' },
        h('div', {}, h('strong', {}, n.name), h('small', {}, [n.ip, n.speed > 0 ? `${n.speed} Mb/s` : null].filter(Boolean).join(' · '))),
        h('div', { class: 'rate' }, `↓ ${down}`, h('small', {}, t('network.total', { n: fmtBytes(n.rx) }))),
        h('div', { class: 'rate' }, `↑ ${up}`, h('small', {}, t('network.total', { n: fmtBytes(n.tx) }))),
      );
    }));
    const rates = rxRates(history);
    spark($('net-spark'), rates);
    const valid = rates.filter((r) => r != null);
    $('net-caption').textContent = valid.length ? t('network.peak', { rate: `${fmtBytes(Math.max(...valid))}/s` }) : '';
  }

  const ALERT_TITLES = {
    backup_missing: 'backup', backup_failed: 'backup', backup_old: 'backup', updates_security: 'updates',
    images_missing: 'images', images_failed: 'images', apt_problems: 'apt', apt_held: 'apt',
    reboot_required: 'reboot', collector_missing: 'collector', collector_stale: 'collector', temp_high: 'temp', api_down: 'api',
  };

  function alertText(a) {
    const p = { ...a.params };
    if ('free' in p) p.free = fmtBytes(p.free);
    if ('seconds' in p) p.seconds = fmtDuration(p.seconds);
    if ('state' in p) p.state = (`state.${p.state}` in strings ? t(`state.${p.state}`) : p.state).toLowerCase();
    if (a.key === 'backup_old' && p.since == null) return t('alert.backup_never');
    if ('since' in p) p.since = ago(p.since);
    return t(`alert.${a.key}`, p);
  }

  const alertTitle = (a) => a.subject || t(`alert.title.${ALERT_TITLES[a.key] || 'api'}`);

  function renderAlerts(alerts) {
    $('alerts').replaceChildren(...alerts.filter((a) => a.level !== 'info').map((a) => h('div', { class: `sc-alert ${a.level}` },
      h('strong', {}, alertTitle(a)), h('span', {}, alertText(a)))));
    const worst = alerts.some((a) => a.level === 'err') ? 'err' : alerts.some((a) => a.level === 'warn') ? 'warn' : 'ok';
    const g = $('global-badge');
    g.className = `sc-badge ${worst}`;
    g.lastElementChild.textContent = t(`status.${worst}`);
    const base = document.title.replace(/^(🔴|🟠) /, '');
    document.title = `${worst === 'err' ? '🔴 ' : worst === 'warn' ? '🟠 ' : ''}${base}`;
  }

  function renderJournal() {
    const lines = [];
    const push = (ts, lvl, text) => lines.push({ ts, lvl, text });
    const LVL = { err: 'ERROR', warn: 'WARN', info: 'INFO' };
    data.alerts.forEach((a) => push(data.time, LVL[a.level], `${alertTitle(a)} — ${alertText(a)}`));
    const b = data.backup;
    if (b && b.present && b.last_run) push(b.last_run, b.ok ? 'INFO' : 'ERROR', [b.ok ? t('log.backup_ok') : t('log.backup_failed'), b.detail].filter(Boolean).join(' · '));
    const im = data.images;
    if (im && im.present && im.ok && im.last_run && im.updated.length) push(im.last_run, 'INFO', t('log.images_updated', { names: im.updated.join(', ') }));
    const job = data.apt?.job;
    if (job && job.finished) {
      push(job.finished, job.ok ? 'INFO' : 'WARN', t(`log.apt_${job.mode === 'rollback' ? 'rollback' : 'upgrade'}_${job.ok ? 'ok' : 'problems'}`, { n: job.count, p: job.problems }));
    }
    (data.docker?.containers || []).forEach((c) => {
      if (c.state === 'running' && c.started_at && now() - c.started_at < 86400) push(c.started_at, 'INFO', t('log.container', { name: c.name }));
    });
    push(data.system.boot_time, 'INFO', t('log.boot', { kernel: data.system.kernel }));
    (data.logins || []).forEach((l) => {
      if (l.at) push(l.at, 'INFO', l.from ? t('log.login', { user: l.user, from: l.from }) : t('log.login_local', { user: l.user }));
    });
    lines.sort((a, b) => b.ts - a.ts);
    const cls = { ERROR: 'err', WARN: 'warn', INFO: 'info' };
    $('log').replaceChildren(...lines.slice(0, 40).map((l) => h('div', { class: `sc-log__line ${cls[l.lvl]}` },
      h('time', {}, dateTime(l.ts)), h('b', {}, l.lvl), h('span', { title: l.text }, l.text))));
  }

  function renderSystemInfo() {
    const sys = data.system;
    const cpu = data.cpu;
    const rows = [
      [t('sys.os'), sys.os],
      [t('sys.kernel'), sys.kernel],
      [t('sys.cpu'), `${cpu.model} · ${t('sys.cores', { n: cpu.cores })}`],
      [t('sys.freq'), cpu.mhz ? `${cpu.mhz} MHz` : null],
      [t('sys.boot'), dateTime(sys.boot_time)],
      [t('sys.uptime'), t(sys.uptime >= 172800 ? 'sys.uptime_days' : 'sys.uptime_day', { n: Math.floor(sys.uptime / 86400) })],
      [t('sys.sessions'), sys.sessions],
      [t('sys.time'), clock(data.time)],
    ];
    $('sys-kv').replaceChildren(...rows.filter(([, v]) => v != null).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
  }

  // Certificates and logins: they only change when the collector writes a new snapshot
  function renderLists() {
    const certs = data.certs || [];
    show($('certs-card'), certs.length > 0);
    $('certs').replaceChildren(...certs.map((c) => h('li', {},
      h('span', { class: 'mono' }, c.name),
      badge(c.days < 7 ? 'err' : c.days < 20 ? 'warn' : 'ok', t('certs.days', { n: c.days }), false))));

    const logins = data.logins || [];
    show($('logins-card'), logins.length > 0);
    $('logins').replaceChildren(...logins.map((l) => h('li', {},
      h('span', { class: 'mono' }, l.from ? `${l.user} · ${l.from}` : l.user),
      h('span', { class: 'sc-caption' }, l.at ? dateTime(l.at) : ''))));
  }

  function renderFooter() {
    const at = data.collector.at;
    const parts = [];
    if (data.demo) parts.push(t('footer.demo'));
    const fast = boot.refresh_fast > 0 && boot.refresh_fast < boot.refresh;
    parts.push(at ? t(fast ? 'footer.collected_fast' : 'footer.collected', { ago: ago(at), s: boot.refresh, f: boot.refresh_fast }) : t('footer.missing'));
    $('footer').textContent = parts.join(' · ');
  }

  function runSteps(steps) {
    for (const step of steps) {
      try {
        step();
      } catch (err) {
        console.error(step.name, err);
      }
    }
  }

  // Panels fed by the collector snapshot are only redrawn when a new one arrives
  let snapshotKey = null;

  function render() {
    const key = `${data.collector.at}|${data.capabilities.smart}`;
    const slow = key !== snapshotKey ? [renderStorage, renderLists] : [];
    snapshotKey = key;
    runSteps([renderHeader, renderKpis, renderServices, renderContainers, ...slow, renderNetwork, renderSystemInfo, renderChart, renderFooter, renderJournal]);
    renderAlerts(data.alerts);
    updateNav();
  }

  // Full refresh: everything, every boot.refresh seconds. Concurrent callers share the same request.
  let inflight = null;

  function refresh() {
    if (!inflight) inflight = fetchState().finally(() => { inflight = null; });
    return inflight;
  }

  async function fetchState() {
    const btn = $('refresh-btn');
    btn.classList.add('spin');
    try {
      const res = await fetch('api/state.php', { cache: 'no-store', credentials: 'same-origin' });
      if (!res.ok) throw new Error(res.statusText);
      data = await res.json();
      render();
    } catch (err) {
      renderAlerts([{ level: 'err', key: 'api_down', subject: null, params: {} }]);
      $('global-badge').lastElementChild.textContent = t('status.offline');
    } finally {
      btn.classList.remove('spin');
    }
  }

  // Quick refresh: CPU, memory, temperature and network only, from /proc, every boot.refresh_fast seconds
  async function refreshFast() {
    if (!data || inflight || document.hidden) return;
    try {
      const res = await fetch('api/state.php?scope=fast', { cache: 'no-store', credentials: 'same-origin' });
      if (!res.ok) return;
      const fast = await res.json();
      fast.system = { ...data.system, ...fast.system };
      Object.assign(data, fast);
      runSteps([renderHeader, renderKpis, renderNetwork, renderSystemInfo]);
    } catch (err) { /* the full refresh reports an outage */ }
  }

  // After a reboot: say what happens until the server answers again with a new boot time
  async function watchReboot(bootBefore) {
    let closed = false;
    const line = h('span', {}, t('reboot.going_down'));
    modal.open(t('reboot.title'), () => { closed = true; });
    modal.body(h('p', { class: 'sc-modal__progress' }, h('span', { class: 'spin' }, icon('rotate')), line));
    modal.foot(closeButton());
    const until = Date.now() + 15 * 60000;
    while (!closed && Date.now() < until) {
      await sleep(5000);
      try {
        const res = await fetch('api/state.php?scope=fast', { cache: 'no-store', credentials: 'same-origin' });
        if (!res.ok) throw new Error(res.statusText);
        const fast = await res.json();
        if (fast.system.boot_time > bootBefore + 30) {
          modal.close();
          toast(t('reboot.back'));
          refresh();
          return;
        }
      } catch (err) {
        line.textContent = t('reboot.offline');
      }
    }
    if (!closed) line.textContent = t('reboot.timeout');
  }

  async function loadHistory() {
    try {
      const res = await fetch('api/history.php', { cache: 'no-store', credentials: 'same-origin' });
      if (res.ok) history = await res.json();
      if (data) render();
    } catch (err) { /* keep the previous history */ }
  }

  // Theme (dark by default) and language
  function initSwitches() {
    let theme = 'dark';
    try {
      theme = localStorage.getItem('srv-console-theme') || 'dark';
    } catch (e) { /* storage blocked */ }
    document.querySelectorAll('input[name="theme"]').forEach((input) => {
      input.checked = input.value === theme;
      input.addEventListener('change', () => {
        if (input.value === 'dark') delete document.documentElement.dataset.theme;
        else document.documentElement.dataset.theme = input.value;
        try {
          localStorage.setItem('srv-console-theme', input.value);
        } catch (e) { /* storage blocked */ }
      });
    });

    show($('lang-switch'), boot.switch);
    document.querySelectorAll('input[name="lang"]').forEach((input) => {
      input.checked = input.value === boot.lang;
      input.addEventListener('change', () => {
        document.cookie = `srv_console_lang=${input.value}; path=/; max-age=31536000; SameSite=Lax`;
        location.reload();
      });
    });
  }

  // Sidebar follows the scroll; links to hidden panels are hidden too
  function updateNav() {
    const links = [...document.querySelectorAll('.sc-nav a')];
    let active = links[0];
    links.slice(1).forEach((a) => {
      const section = $(a.dataset.section);
      show(a, Boolean(section) && !section.hidden);
      if (section && !section.hidden && section.getBoundingClientRect().top < window.innerHeight / 3) active = a;
    });
    if (window.innerHeight + window.scrollY >= document.body.scrollHeight - 4) {
      active = links.filter((a) => !a.hidden).pop();
    }
    links.forEach((a) => (a === active ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  }

  $('refresh-btn').addEventListener('click', () => refresh());
  $('reboot-btn').addEventListener('click', async () => {
    const ok = await modal.confirm({ title: t('confirm.reboot_title'), text: t('confirm.reboot'), ok: t('header.reboot'), danger: true, typed: 'REBOOT' });
    if (!ok) return;
    const bootBefore = data.system.boot_time;
    if (!(await action('reboot', 'now'))) return;
    if (data.demo) toast(t('toast.demo'));
    else watchReboot(bootBefore);
  });
  window.addEventListener('scroll', updateNav, { passive: true });
  window.addEventListener('resize', fitTables, { passive: true });
  // Nothing is fetched while the tab is hidden; catch up as soon as it comes back
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

  initSwitches();
  loadHistory().then(refresh);
  setInterval(() => { if (!document.hidden) refresh(); }, boot.refresh * 1000);
  if (boot.refresh_fast > 0 && boot.refresh_fast < boot.refresh) setInterval(refreshFast, boot.refresh_fast * 1000);
  setInterval(() => { if (!document.hidden) loadHistory(); }, HISTORY_EVERY * 1000);
})();
