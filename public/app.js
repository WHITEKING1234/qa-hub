// QA Hub — фронтенд (без сборки, ванильный JS)
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const app = $('#app');

// ---------- утилиты ----------
async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Ошибка ${res.status}`);
  return data;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function fmtDur(ms) {
  if (!ms) return '0 с';
  const s = Math.round(ms / 1000);
  if (s < 60) return ms < 10_000 ? `${(ms / 1000).toFixed(1)} с` : `${s} с`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} мин ${s % 60} с`;
  return `${Math.floor(m / 60)} ч ${m % 60} мин`;
}
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
const dayKey = (iso) => new Date(iso).toLocaleDateString('sv-SE'); // YYYY-MM-DD в локальной зоне
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);

const STATUS_RU = { passed: 'Passed', failed: 'Failed', skipped: 'Skipped', flaky: 'Flaky', running: 'Идёт', stopped: 'Остановлен', error: 'Ошибка', untested: 'Не пройден', blocked: 'Blocked' };
const SUITE_RU = { smoke: 'Smoke', regression: 'Регресс', all: 'Все', file: 'Файл', other: 'Другое' };
const PRIORITY_RU = { high: 'Высокий', medium: 'Средний', low: 'Низкий' };
const badge = (s) => `<span class="badge b-${esc(s)}">${s === 'running' ? '<span class="dot pulse" style="background:currentColor"></span>' : ''}${esc(STATUS_RU[s] || s)}</span>`;
const suiteTag = (s) => `<span class="tag ${esc(s)}">${esc(SUITE_RU[s] || s)}</span>`;

function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (isError ? ' error' : '');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.add('hidden'), 3500);
}

function css(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function statsBar(st) {
  const total = st.total || 1;
  const parts = [
    ['passed', '--pass'],
    ['flaky', '--flaky'],
    ['failed', '--fail'],
    ['blocked', '--warn'],
    ['skipped', '--skip'],
  ];
  return `<div class="bar" title="${esc(Object.entries(st).map(([k, v]) => `${k}: ${v}`).join(', '))}">${parts
    .map(([k, c]) => (st[k] ? `<span style="width:${(st[k] / total) * 100}%;background:var(${c})"></span>` : ''))
    .join('')}</div>`;
}

function openModal(html) {
  const m = $('#modal');
  m.innerHTML = `<div class="dialog">${html}</div>`;
  m.classList.remove('hidden');
  m.onclick = (e) => e.target === m && closeModal();
  return $('.dialog', m);
}
function closeModal() {
  $('#modal').classList.add('hidden');
  $('#modal').innerHTML = '';
}
document.addEventListener('keydown', (e) => e.key === 'Escape' && closeModal());

// ---------- графики ----------
let charts = [];
let cleanups = [];
function chart(canvas, config) {
  Chart.defaults.color = css('--muted');
  Chart.defaults.borderColor = css('--border');
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  const c = new Chart(canvas, {
    ...config,
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 300 },
      ...config.options,
      plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, boxHeight: 12 } }, ...(config.options?.plugins || {}) },
    },
  });
  charts.push(c);
  return c;
}

// ---------- роутер ----------
const routes = {
  dashboard: renderDashboard,
  runs: renderRuns,
  run: renderRun,
  cases: renderCases,
  specs: renderSpecs,
  time: renderTime,
  settings: renderSettings,
};

async function router() {
  charts.forEach((c) => c.destroy());
  charts = [];
  cleanups.forEach((f) => f());
  cleanups = [];
  const [pathPart, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const [name = 'dashboard', id] = pathPart.split('/');
  const route = name === 'runs' && id ? 'run' : name;
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === name));
  app.innerHTML = '<div class="empty">Загрузка…</div>';
  try {
    await (routes[route] || renderDashboard)(id, new URLSearchParams(query));
  } catch (e) {
    app.innerHTML = `<div class="alert fail">${esc(e.message)}</div>`;
  }
}
window.addEventListener('hashchange', router);

// статус в сайдбаре: идущий ран и мониторинг
async function refreshSideStatus() {
  try {
    const s = await api('GET', '/api/settings');
    const parts = [];
    if (s.activeRunId) parts.push(`<a href="#/runs/${s.activeRunId}"><span class="dot pulse" style="background:var(--run)"></span>Идёт ран #${s.activeRunId}</a>`);
    parts.push(
      s.monitor.enabled
        ? `<span><span class="dot" style="background:var(--pass)"></span>Мониторинг: ${esc(SUITE_RU[s.monitor.suite])} / ${s.monitor.intervalMin} мин</span>`
        : `<span><span class="dot" style="background:var(--skip)"></span>Мониторинг выключен</span>`
    );
    $('#sideStatus').innerHTML = parts.join('');
  } catch {}
}
setInterval(refreshSideStatus, 5000);

// ======================================================================
// ДАШБОРД
// ======================================================================
async function renderDashboard() {
  const [runs, cases, settings] = await Promise.all([api('GET', '/api/runs'), api('GET', '/api/cases'), api('GET', '/api/settings')]);
  const autoRuns = runs.filter((r) => r.type === 'auto' && r.status !== 'running');
  const last = autoRuns[0];
  const weekAgo = Date.now() - 7 * 864e5;
  const week = runs.filter((r) => new Date(r.startedAt) >= weekAgo);
  const automated = cases.filter((c) => c.automated).length;
  const avgAuto = autoRuns.length ? autoRuns.slice(0, 20).reduce((s, r) => s + r.durationMs, 0) / Math.min(20, autoRuns.length) : 0;
  const lastMonitor = runs.find((r) => r.trigger === 'monitor' && r.status !== 'running');

  // самые нестабильные тесты за последние 20 автопрогонов
  const fails = {};
  for (const r of autoRuns.slice(0, 20)) {
    for (const t of r.results) {
      const k = t.fullTitle;
      fails[k] ??= { title: k, failed: 0, flaky: 0, runs: 0 };
      fails[k].runs++;
      if (t.status === 'failed') fails[k].failed++;
      if (t.status === 'flaky') fails[k].flaky++;
    }
  }
  const unstable = Object.values(fails)
    .filter((f) => f.failed || f.flaky)
    .sort((a, b) => b.failed + b.flaky - (a.failed + a.flaky))
    .slice(0, 6);

  app.innerHTML = `
    <div class="page-head">
      <div><h1>Дашборд</h1><div class="sub">Стенд: <a href="${esc(settings.baseURL)}" target="_blank">${esc(settings.baseURL)}</a></div></div>
      <div class="btn-row">
        <button class="primary" data-run="smoke">▶ Smoke</button>
        <button data-run="regression">▶ Регресс</button>
        <button data-run="all">▶ Все автотесты</button>
      </div>
    </div>
    ${lastMonitor && lastMonitor.status === 'failed' ? `<div class="alert fail">⚠ Последний прогон мониторинга <a href="#/runs/${lastMonitor.id}">#${lastMonitor.id}</a> упал: ${lastMonitor.stats.failed} из ${lastMonitor.stats.total} тестов (${fmtDate(lastMonitor.finishedAt)})</div>` : ''}
    <div class="grid kpis">
      <div class="card kpi"><div class="label">Последний автопрогон</div><div class="value" style="color:${last ? (last.stats.failed ? 'var(--fail)' : 'var(--pass)') : 'inherit'}">${last ? pct(last.stats.passed + (last.stats.flaky || 0), last.stats.total) + '%' : '—'}</div><div class="hint">${last ? `${last.stats.passed}/${last.stats.total} passed · ${fmtDate(last.startedAt)}` : 'ещё не запускали'}</div></div>
      <div class="card kpi"><div class="label">Ранов за 7 дней</div><div class="value">${week.length}</div><div class="hint">авто ${week.filter((r) => r.type === 'auto').length} · ручных ${week.filter((r) => r.type === 'manual').length}</div></div>
      <div class="card kpi"><div class="label">Тест-кейсов</div><div class="value">${cases.length}</div><div class="hint">smoke ${cases.filter((c) => c.suite === 'smoke').length} · регресс ${cases.filter((c) => c.suite === 'regression').length}</div></div>
      <div class="card kpi"><div class="label">Автоматизация</div><div class="value">${pct(automated, cases.length)}%</div><div class="hint">${automated} из ${cases.length} кейсов покрыты автотестами</div></div>
      <div class="card kpi"><div class="label">Среднее время прогона</div><div class="value">${avgAuto ? fmtDur(avgAuto) : '—'}</div><div class="hint">по последним 20 автопрогонам</div></div>
    </div>
    <div class="grid cols-3" style="margin-bottom:16px">
      <div class="card"><h2>Результаты автопрогонов</h2><div class="chart-box"><canvas id="cTrend"></canvas></div></div>
      <div class="card"><h2>Последний ран</h2><div class="chart-box"><canvas id="cLast"></canvas></div></div>
    </div>
    <div class="grid cols-2" style="margin-bottom:16px">
      <div class="card"><h2>Длительность прогонов</h2><div class="chart-box small"><canvas id="cDur"></canvas></div></div>
      <div class="card"><h2>Покрытие кейсов автотестами</h2><div class="chart-box small"><canvas id="cCov"></canvas></div></div>
    </div>
    <div class="grid cols-2">
      <div class="card"><h2>Последние раны</h2>${runsTable(runs.slice(0, 8))}</div>
      <div class="card"><h2>Нестабильные тесты</h2>${
        unstable.length
          ? `<div class="table-wrap"><table><tr><th>Тест</th><th class="num">Fail</th><th class="num">Flaky</th><th class="num">Прогонов</th></tr>${unstable
              .map((u) => `<tr><td>${esc(u.title)}</td><td class="num" style="color:var(--fail)">${u.failed}</td><td class="num" style="color:var(--flaky)">${u.flaky}</td><td class="num">${u.runs}</td></tr>`)
              .join('')}</table></div>`
          : '<div class="empty">Падений нет 🎉</div>'
      }</div>
    </div>`;

  bindRunButtons();
  bindRunRows();

  const trend = autoRuns.slice(0, 20).reverse();
  if (trend.length) {
    chart($('#cTrend'), {
      type: 'bar',
      data: {
        labels: trend.map((r) => `#${r.id}`),
        datasets: [
          { label: 'Passed', data: trend.map((r) => r.stats.passed), backgroundColor: css('--pass') },
          { label: 'Flaky', data: trend.map((r) => r.stats.flaky || 0), backgroundColor: css('--flaky') },
          { label: 'Failed', data: trend.map((r) => r.stats.failed), backgroundColor: css('--fail') },
          { label: 'Skipped', data: trend.map((r) => r.stats.skipped), backgroundColor: css('--skip') },
        ],
      },
      options: { scales: { x: { stacked: true }, y: { stacked: true, beginAtZero: true, ticks: { precision: 0 } } }, onClick: (e, el) => el[0] && (location.hash = `#/runs/${trend[el[0].index].id}`) },
    });
    chart($('#cDur'), {
      type: 'line',
      data: { labels: trend.map((r) => `#${r.id}`), datasets: [{ label: 'Секунды', data: trend.map((r) => +(r.durationMs / 1000).toFixed(1)), borderColor: css('--accent'), backgroundColor: css('--accent-soft'), fill: true, tension: 0.3 }] },
      options: { plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true } } },
    });
  } else {
    $('#cTrend').parentElement.innerHTML = '<div class="empty">Запустите первый прогон, чтобы увидеть тренд</div>';
    $('#cDur').parentElement.innerHTML = '<div class="empty">Нет данных</div>';
  }
  if (last) donut($('#cLast'), last.stats);
  else $('#cLast').parentElement.innerHTML = '<div class="empty">Нет данных</div>';

  const suites = ['smoke', 'regression', 'other'].filter((s) => cases.some((c) => c.suite === s));
  chart($('#cCov'), {
    type: 'bar',
    data: {
      labels: suites.map((s) => SUITE_RU[s]),
      datasets: [
        { label: 'Автоматизировано', data: suites.map((s) => cases.filter((c) => c.suite === s && c.automated).length), backgroundColor: css('--accent') },
        { label: 'Только ручные', data: suites.map((s) => cases.filter((c) => c.suite === s && !c.automated).length), backgroundColor: css('--skip') },
      ],
    },
    options: { indexAxis: 'y', scales: { x: { stacked: true, beginAtZero: true, ticks: { precision: 0 } }, y: { stacked: true } } },
  });
}

function donut(canvas, st) {
  const keys = ['passed', 'flaky', 'failed', 'blocked', 'skipped', 'untested'].filter((k) => st[k] || (k === 'untested' && st.total - (st.passed + (st.failed || 0) + (st.skipped || 0) + (st.blocked || 0) + (st.flaky || 0)) > 0));
  const colors = { passed: '--pass', flaky: '--flaky', failed: '--fail', blocked: '--warn', skipped: '--skip', untested: '--border' };
  const val = (k) => (k === 'untested' ? st.total - (st.passed + (st.failed || 0) + (st.skipped || 0) + (st.blocked || 0) + (st.flaky || 0)) : st[k]);
  chart(canvas, {
    type: 'doughnut',
    data: { labels: keys.map((k) => STATUS_RU[k]), datasets: [{ data: keys.map(val), backgroundColor: keys.map((k) => css(colors[k])), borderColor: css('--panel'), borderWidth: 2 }] },
    options: { cutout: '65%' },
  });
}

function runsTable(runs) {
  if (!runs.length) return '<div class="empty">Ранов пока нет</div>';
  return `<div class="table-wrap"><table>
    <tr><th>#</th><th>Ран</th><th>Статус</th><th>Результат</th><th class="num">Время</th><th>Когда</th></tr>
    ${runs
      .map(
        (r) => `<tr class="clickable" data-href="#/runs/${r.id}">
        <td class="muted">${r.id}</td>
        <td>${esc(r.name)}<div class="small muted">${r.type === 'auto' ? '🤖 авто' : '✋ ручной'}${r.trigger === 'monitor' ? ' · мониторинг' : ''}</div></td>
        <td>${badge(r.status)}</td>
        <td style="min-width:120px">${statsBar(r.stats)}<div class="small muted">${r.stats.passed}/${r.stats.total} passed${r.stats.failed ? ` · ${r.stats.failed} failed` : ''}</div></td>
        <td class="num">${r.status === 'running' && r.type === 'auto' ? '…' : fmtDur(r.durationMs)}</td>
        <td class="small muted">${fmtDate(r.startedAt)}</td>
      </tr>`
      )
      .join('')}
  </table></div>`;
}
function bindRunRows() {
  $$('tr[data-href]').forEach((tr) => (tr.onclick = () => (location.hash = tr.dataset.href)));
}
function bindRunButtons() {
  $$('[data-run]').forEach(
    (b) =>
      (b.onclick = async () => {
        try {
          const run = await api('POST', '/api/runs', { suite: b.dataset.run });
          location.hash = `#/runs/${run.id}`;
          refreshSideStatus();
        } catch (e) {
          toast(e.message, true);
        }
      })
  );
  $$('[data-manual]').forEach(
    (b) =>
      (b.onclick = async () => {
        try {
          const run = await api('POST', '/api/runs/manual', { suite: b.dataset.manual });
          location.hash = `#/runs/${run.id}`;
        } catch (e) {
          toast(e.message, true);
        }
      })
  );
}

// ======================================================================
// РАНЫ
// ======================================================================
async function renderRuns(_, q) {
  const runs = await api('GET', '/api/runs');
  const type = q.get('type') || '';
  const status = q.get('status') || '';
  const list = runs.filter((r) => (!type || r.type === type) && (!status || r.status === status));
  app.innerHTML = `
    <div class="page-head"><div><h1>Раны</h1><div class="sub">Запуск автотестов и ручных прогонов</div></div></div>
    <div class="grid cols-2" style="margin-bottom:16px">
      <div class="card"><h2>🤖 Автотесты (Playwright)</h2><div class="btn-row">
        <button class="primary" data-run="smoke">▶ Smoke</button><button data-run="regression">▶ Регресс</button><button data-run="all">▶ Все</button>
      </div><div class="small muted" style="margin-top:8px">Набор выбирается по тегам в названии теста: <code>@smoke</code>, <code>@regression</code></div></div>
      <div class="card"><h2>✋ Ручной прогон по тест-кейсам</h2><div class="btn-row">
        <button data-manual="smoke">Smoke</button><button data-manual="regression">Регресс</button><button data-manual="all">Все кейсы</button>
      </div><div class="small muted" style="margin-top:8px">Время на каждый кейс считается автоматически</div></div>
    </div>
    <div class="card">
      <div class="filters">
        <select id="fType"><option value="">Все типы</option><option value="auto">Авто</option><option value="manual">Ручные</option></select>
        <select id="fStatus"><option value="">Все статусы</option>${['passed', 'failed', 'running', 'stopped', 'error'].map((s) => `<option value="${s}">${STATUS_RU[s]}</option>`).join('')}</select>
      </div>
      ${runsTable(list)}
    </div>`;
  $('#fType').value = type;
  $('#fStatus').value = status;
  const applyFilters = () => (location.hash = `#/runs?type=${$('#fType').value}&status=${$('#fStatus').value}`);
  $('#fType').onchange = $('#fStatus').onchange = applyFilters;
  bindRunButtons();
  bindRunRows();
  if (runs.some((r) => r.status === 'running' && r.type === 'auto')) {
    const t = setTimeout(router, 3000);
    cleanups.push(() => clearTimeout(t));
  }
}

async function renderRun(id) {
  const run = await api('GET', `/api/runs/${id}`);
  if (run.type === 'manual') return renderManualRun(run);

  const running = run.status === 'running';
  app.innerHTML = `
    <div class="page-head">
      <div><h1>#${run.id} · ${esc(run.name)} ${badge(run.status)}</h1>
      <div class="sub">${run.trigger === 'monitor' ? 'Запущен мониторингом · ' : ''}Старт ${fmtDate(run.startedAt)} · длительность ${running ? '<span id="elapsed">…</span>' : fmtDur(run.durationMs)}</div></div>
      <div class="btn-row no-print">
        ${running ? '<button class="danger" id="stop">■ Остановить</button>' : `<button id="rerun">↻ Перезапустить</button>`}
        ${run.hasHtmlReport ? `<a class="btn" href="/reports/${run.id}/html/index.html" target="_blank">Отчёт Playwright ↗</a>` : ''}
        ${!running ? '<button id="print">🖨 Печать / PDF</button><button class="danger" id="del">Удалить</button>' : ''}
      </div>
    </div>
    <div class="grid kpis">
      ${kpi('Всего', run.stats.total)}${kpi('Passed', run.stats.passed, '--pass')}${kpi('Failed', run.stats.failed, '--fail')}${kpi('Flaky', run.stats.flaky || 0, '--flaky')}${kpi('Skipped', run.stats.skipped, '--skip')}
      ${kpi('Pass rate', run.stats.total ? pct(run.stats.passed + (run.stats.flaky || 0), run.stats.total) + '%' : '—')}
    </div>
    ${
      run.results.length
        ? `<div class="grid cols-3" style="margin-bottom:16px">
      <div class="card"><h2>Время по тестам</h2><div class="chart-box"><canvas id="cTimes"></canvas></div></div>
      <div class="card"><h2>Статусы</h2><div class="chart-box"><canvas id="cStat"></canvas></div></div></div>
      <div class="card" style="margin-bottom:16px"><h2>Результаты</h2><div class="table-wrap"><table>
        <tr><th>Тест</th><th>Статус</th><th class="num">Время</th><th>Кейсы</th></tr>
        ${run.results
          .map(
            (t) => `<tr><td>${esc(t.fullTitle)}<div class="small muted">${esc(t.file)}:${t.line}${t.retries ? ` · ретраев: ${t.retries}` : ''}</div>${t.error ? `<pre class="err">${esc(t.error)}</pre>` : ''}</td>
          <td>${badge(t.status)}</td><td class="num">${fmtDur(t.durationMs)}</td><td>${t.caseIds.map((c) => `<a href="#/cases?open=${c}">TC-${c}</a>`).join(' ')}</td></tr>`
          )
          .join('')}
      </table></div></div>`
        : ''
    }
    <div class="card no-print"><h2>Лог</h2><pre class="log" id="log"></pre></div>`;

  const logEl = $('#log');
  logEl.textContent = run.log || '';
  logEl.scrollTop = logEl.scrollHeight;

  if (run.results.length) {
    const sorted = [...run.results].sort((a, b) => b.durationMs - a.durationMs).slice(0, 15);
    const color = { passed: '--pass', failed: '--fail', flaky: '--flaky', skipped: '--skip' };
    chart($('#cTimes'), {
      type: 'bar',
      data: { labels: sorted.map((t) => (t.title.length > 40 ? t.title.slice(0, 40) + '…' : t.title)), datasets: [{ label: 'Секунды', data: sorted.map((t) => +(t.durationMs / 1000).toFixed(2)), backgroundColor: sorted.map((t) => css(color[t.status] || '--skip')) }] },
      options: { indexAxis: 'y', plugins: { legend: { display: false } } },
    });
    donut($('#cStat'), run.stats);
  }

  if (running) {
    const started = new Date(run.startedAt);
    const tick = setInterval(() => $('#elapsed') && ($('#elapsed').textContent = fmtDur(Date.now() - started)), 1000);
    const es = new EventSource(`/api/runs/${run.id}/stream`);
    let first = true;
    es.addEventListener('log', (e) => {
      const text = JSON.parse(e.data);
      if (first) logEl.textContent = text;
      else logEl.textContent += text;
      first = false;
      logEl.scrollTop = logEl.scrollHeight;
    });
    es.addEventListener('done', () => {
      es.close();
      refreshSideStatus();
      setTimeout(router, 300);
    });
    cleanups.push(() => {
      es.close();
      clearInterval(tick);
    });
    $('#stop').onclick = () => api('POST', `/api/runs/${run.id}/stop`).catch((e) => toast(e.message, true));
  } else {
    $('#rerun').onclick = async () => {
      try {
        const r = await api('POST', '/api/runs', run.file ? { file: run.file } : { suite: run.suite });
        location.hash = `#/runs/${r.id}`;
      } catch (e) {
        toast(e.message, true);
      }
    };
    bindCommonRunActions(run);
  }
}

function bindCommonRunActions(run) {
  $('#print') && ($('#print').onclick = () => window.print());
  $('#del') &&
    ($('#del').onclick = async () => {
      if (!confirm(`Удалить ран #${run.id}?`)) return;
      await api('DELETE', `/api/runs/${run.id}`);
      location.hash = '#/runs';
    });
}

const kpi = (label, value, color) => `<div class="card kpi"><div class="label">${label}</div><div class="value" ${color ? `style="color:var(${color})"` : ''}>${value}</div></div>`;

// ---------- ручной прогон ----------
async function renderManualRun(run) {
  const cases = await api('GET', '/api/cases');
  const byId = Object.fromEntries(cases.map((c) => [c.id, c]));
  const running = run.status === 'running';
  let openId = null;
  let openedAt = 0;

  const draw = () => {
    const done = run.results.filter((r) => r.status !== 'untested').length;
    app.innerHTML = `
      <div class="page-head">
        <div><h1>#${run.id} · ${esc(run.name)} ${badge(run.status)}</h1>
        <div class="sub">Старт ${fmtDate(run.startedAt)} · пройдено ${done}/${run.results.length} · затрачено ${fmtDur(run.durationMs)}</div></div>
        <div class="btn-row no-print">
          ${running ? `<button class="primary" id="finish">✔ Завершить прогон</button>` : ''}
          <button id="print">🖨 Печать / PDF</button><button class="danger" id="del">Удалить</button>
        </div>
      </div>
      <div class="grid kpis">${kpi('Всего', run.stats.total)}${kpi('Passed', run.stats.passed, '--pass')}${kpi('Failed', run.stats.failed, '--fail')}${kpi('Blocked', run.stats.blocked, '--warn')}${kpi('Skipped', run.stats.skipped, '--skip')}${kpi('Прогресс', pct(done, run.results.length) + '%')}</div>
      <div class="card" style="margin-bottom:16px">${statsBar(run.stats)}</div>
      <div id="mlist">${run.results
        .map((r) => {
          const c = byId[r.caseId];
          return `<div class="mcase ${openId === r.caseId ? 'open' : ''}" data-id="${r.caseId}">
          <header><span class="muted small">TC-${r.caseId}</span><span class="t">${esc(c?.title || r.title)}</span><span class="small muted">${r.durationMs ? fmtDur(r.durationMs) : ''}</span>${badge(r.status)}</header>
          <div class="body">
            ${c?.preconditions ? `<div class="small" style="margin-bottom:8px"><b>Предусловия:</b> ${esc(c.preconditions)}</div>` : ''}
            ${
              c?.steps?.length
                ? `<table class="steps"><tr><th>#</th><th>Действие</th><th>Ожидаемый результат</th></tr>${c.steps.map((s, i) => `<tr><td class="muted">${i + 1}</td><td>${esc(s.action)}</td><td>${esc(s.expected)}</td></tr>`).join('')}</table>`
                : '<div class="muted small">Шаги не заданы</div>'
            }
            <label class="field"><span>Комментарий / баг</span><textarea rows="2" data-comment ${running ? '' : 'disabled'}>${esc(r.comment)}</textarea></label>
            ${
              running
                ? `<div class="btn-row res-btns">
              <button class="p ${r.status === 'passed' ? 'on' : ''}" data-st="passed">✔ Passed</button>
              <button class="f ${r.status === 'failed' ? 'on' : ''}" data-st="failed">✘ Failed</button>
              <button class="b ${r.status === 'blocked' ? 'on' : ''}" data-st="blocked">⛔ Blocked</button>
              <button class="s ${r.status === 'skipped' ? 'on' : ''}" data-st="skipped">↷ Skip</button>
              <span class="small muted" data-timer></span></div>`
                : ''
            }
          </div></div>`;
        })
        .join('')}</div>`;

    bindCommonRunActions(run);
    $('#finish') &&
      ($('#finish').onclick = async () => {
        await flushTimer();
        const left = run.results.filter((r) => r.status === 'untested').length;
        if (left && !confirm(`Осталось ${left} непройденных кейсов. Завершить?`)) return;
        Object.assign(run, await api('POST', `/api/runs/${run.id}/finish`));
        draw();
      });

    $$('.mcase').forEach((el) => {
      const cid = Number(el.dataset.id);
      $('header', el).onclick = async () => {
        await flushTimer();
        openId = openId === cid ? null : cid;
        openedAt = Date.now();
        draw();
      };
      $$('[data-st]', el).forEach(
        (b) =>
          (b.onclick = async () => {
            const comment = $('[data-comment]', el).value;
            const addMs = Date.now() - openedAt;
            openedAt = Date.now();
            Object.assign(run, await api('PUT', `/api/runs/${run.id}/results/${cid}`, { status: b.dataset.st, comment, addMs }));
            // переходим к следующему непройденному кейсу
            const next = run.results.find((r) => r.status === 'untested');
            openId = next ? next.caseId : null;
            draw();
          })
      );
    });
  };

  async function flushTimer() {
    if (!running || openId == null) return;
    const el = $(`.mcase[data-id="${openId}"]`);
    const addMs = Date.now() - openedAt;
    if (addMs < 1000) return;
    Object.assign(run, await api('PUT', `/api/runs/${run.id}/results/${openId}`, { addMs, comment: el ? $('[data-comment]', el).value : undefined }));
    openedAt = Date.now();
  }

  if (running) {
    openId = run.results.find((r) => r.status === 'untested')?.caseId ?? null;
    openedAt = Date.now();
    const t = setInterval(() => {
      const el = $('[data-timer]');
      if (el) el.textContent = `⏱ ${fmtDur(Date.now() - openedAt)} на этом кейсе`;
    }, 1000);
    cleanups.push(() => {
      clearInterval(t);
      flushTimer();
    });
  }
  draw();
}

// ======================================================================
// ТЕСТ-КЕЙСЫ
// ======================================================================
async function renderCases(_, q) {
  const [cases, specs] = await Promise.all([api('GET', '/api/cases'), api('GET', '/api/specs')]);
  const specOf = (id) => specs.filter((s) => s.caseIds.includes(id)).map((s) => s.name);
  const state = { suite: '', auto: '', search: '' };

  app.innerHTML = `
    <div class="page-head">
      <div><h1>Тест-кейсы</h1><div class="sub">${cases.length} кейсов · smoke и регресс наборы</div></div>
      <div class="btn-row"><button id="manualSel" disabled>✋ Прогон по выбранным</button><button class="primary" id="newCase">+ Новый кейс</button></div>
    </div>
    <div class="card">
      <div class="filters">
        <input type="search" id="fSearch" placeholder="Поиск по названию, тегам…" />
        <select id="fSuite"><option value="">Все наборы</option><option value="smoke">Smoke</option><option value="regression">Регресс</option><option value="other">Другое</option></select>
        <select id="fAuto"><option value="">Авто и ручные</option><option value="yes">Автоматизированные</option><option value="no">Только ручные</option></select>
      </div>
      <div class="table-wrap" id="caseTable"></div>
    </div>`;

  const drawTable = () => {
    const s = state.search.toLowerCase();
    const list = cases.filter(
      (c) =>
        (!state.suite || c.suite === state.suite) &&
        (!state.auto || (state.auto === 'yes') === c.automated) &&
        (!s || `${c.title} ${c.tags.join(' ')} tc-${c.id}`.toLowerCase().includes(s))
    );
    $('#caseTable').innerHTML = list.length
      ? `<table><tr><th style="width:30px"><input type="checkbox" id="selAll"/></th><th>ID</th><th>Название</th><th>Набор</th><th>Приоритет</th><th>Шагов</th><th>Автотест</th><th></th></tr>
      ${list
        .map(
          (c) => `<tr class="clickable" data-id="${c.id}">
          <td><input type="checkbox" data-sel="${c.id}"/></td>
          <td class="muted">TC-${c.id}</td>
          <td>${esc(c.title)}${c.status === 'draft' ? ' <span class="tag">черновик</span>' : ''}<div>${c.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div></td>
          <td>${suiteTag(c.suite)}</td>
          <td class="small">${PRIORITY_RU[c.priority] || c.priority}</td>
          <td class="num">${c.steps.length}</td>
          <td>${c.automated ? specOf(c.id).map((f) => `<a href="#/specs?file=${encodeURIComponent(f)}" class="small">🤖 ${esc(f)}</a>`).join('<br>') : `<button class="sm" data-gen="${c.id}">⚡ Создать автотест</button>`}</td>
          <td><button class="sm danger" data-del="${c.id}" title="Удалить">✕</button></td>
        </tr>`
        )
        .join('')}</table>`
      : '<div class="empty">Ничего не найдено</div>';

    $$('#caseTable tr[data-id]').forEach((tr) => {
      tr.onclick = (e) => {
        if (e.target.closest('button,input,a')) return;
        editCase(cases.find((c) => c.id === Number(tr.dataset.id)));
      };
    });
    $$('[data-del]').forEach(
      (b) =>
        (b.onclick = async () => {
          if (!confirm(`Удалить TC-${b.dataset.del}?`)) return;
          await api('DELETE', `/api/cases/${b.dataset.del}`);
          router();
        })
    );
    $$('[data-gen]').forEach((b) => (b.onclick = () => generateSpec(cases.find((c) => c.id === Number(b.dataset.gen)))));
    const updSel = () => ($('#manualSel').disabled = !$$('[data-sel]:checked').length);
    $$('[data-sel]').forEach((cb) => (cb.onchange = updSel));
    $('#selAll') &&
      ($('#selAll').onchange = (e) => {
        $$('[data-sel]').forEach((cb) => (cb.checked = e.target.checked));
        updSel();
      });
  };

  $('#fSearch').oninput = (e) => ((state.search = e.target.value), drawTable());
  $('#fSuite').onchange = (e) => ((state.suite = e.target.value), drawTable());
  $('#fAuto').onchange = (e) => ((state.auto = e.target.value), drawTable());
  $('#newCase').onclick = () => editCase(null);
  $('#manualSel').onclick = async () => {
    const ids = $$('[data-sel]:checked').map((cb) => Number(cb.dataset.sel));
    const name = prompt('Название прогона', `Ручной прогон (${ids.length} кейсов)`);
    if (name === null) return;
    const run = await api('POST', '/api/runs/manual', { caseIds: ids, suite: 'all', name });
    location.hash = `#/runs/${run.id}`;
  };
  drawTable();

  const openId = Number(q.get('open'));
  if (openId) {
    const c = cases.find((x) => x.id === openId);
    if (c) editCase(c);
  }
}

function editCase(c) {
  const isNew = !c;
  c = c || { title: '', suite: 'regression', priority: 'medium', preconditions: '', steps: [{ action: '', expected: '' }], tags: [], status: 'active' };
  let steps = c.steps.map((s) => ({ ...s }));
  const dlg = openModal(`
    <header><h2 style="margin:0">${isNew ? 'Новый тест-кейс' : `TC-${c.id}`}</h2><button class="sm" id="mClose">✕</button></header>
    <label class="field"><span>Название *</span><input id="cTitle" value="${esc(c.title)}" placeholder="Что проверяем" /></label>
    <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px">
      <label class="field"><span>Набор</span><select id="cSuite"><option value="smoke">Smoke</option><option value="regression">Регресс</option><option value="other">Другое</option></select></label>
      <label class="field"><span>Приоритет</span><select id="cPrio"><option value="high">Высокий</option><option value="medium">Средний</option><option value="low">Низкий</option></select></label>
      <label class="field"><span>Статус</span><select id="cStatus"><option value="active">Активный</option><option value="draft">Черновик</option></select></label>
    </div>
    <label class="field"><span>Предусловия</span><textarea id="cPre" rows="2">${esc(c.preconditions)}</textarea></label>
    <div class="field"><span class="muted small">Шаги</span><div id="cSteps" style="margin-top:6px"></div><button class="sm" id="addStep">+ Шаг</button></div>
    <label class="field"><span>Теги (через запятую)</span><input id="cTags" value="${esc(c.tags.join(', '))}" placeholder="ui, api, auth" /></label>
    <div class="btn-row" style="justify-content:flex-end">
      ${!isNew ? '<button id="cGen">⚡ Автотест из кейса</button>' : ''}
      <button id="mCancel">Отмена</button><button class="primary" id="cSave">Сохранить</button>
    </div>`);
  $('#cSuite', dlg).value = c.suite;
  $('#cPrio', dlg).value = c.priority;
  $('#cStatus', dlg).value = c.status;

  const drawSteps = () => {
    $('#cSteps', dlg).innerHTML = steps
      .map(
        (s, i) => `<div class="step-row"><span class="n">${i + 1}.</span>
        <textarea rows="1" data-i="${i}" data-k="action" placeholder="Действие">${esc(s.action)}</textarea>
        <textarea rows="1" data-i="${i}" data-k="expected" placeholder="Ожидаемый результат">${esc(s.expected)}</textarea>
        <button class="sm danger" data-rm="${i}">✕</button></div>`
      )
      .join('');
    $$('[data-k]', dlg).forEach((t) => (t.oninput = () => (steps[t.dataset.i][t.dataset.k] = t.value)));
    $$('[data-rm]', dlg).forEach((b) => (b.onclick = () => (steps.splice(Number(b.dataset.rm), 1), drawSteps())));
  };
  drawSteps();
  $('#addStep', dlg).onclick = () => (steps.push({ action: '', expected: '' }), drawSteps());
  $('#mClose', dlg).onclick = $('#mCancel', dlg).onclick = closeModal;

  const collect = () => ({
    title: $('#cTitle', dlg).value.trim(),
    suite: $('#cSuite', dlg).value,
    priority: $('#cPrio', dlg).value,
    status: $('#cStatus', dlg).value,
    preconditions: $('#cPre', dlg).value.trim(),
    steps: steps.filter((s) => s.action.trim() || s.expected.trim()),
    tags: $('#cTags', dlg).value.split(',').map((t) => t.trim()).filter(Boolean),
  });
  $('#cSave', dlg).onclick = async () => {
    const data = collect();
    if (!data.title) return toast('Нужно название', true);
    try {
      await api(isNew ? 'POST' : 'PUT', isNew ? '/api/cases' : `/api/cases/${c.id}`, data);
      closeModal();
      toast('Сохранено');
      if (location.hash.includes('open=')) location.hash = '#/cases';
      else router();
    } catch (e) {
      toast(e.message, true);
    }
  };
  $('#cGen', dlg) &&
    ($('#cGen', dlg).onclick = async () => {
      const saved = await api('PUT', `/api/cases/${c.id}`, collect());
      closeModal();
      generateSpec(saved);
    });
}

// генерирует заготовку Playwright-теста из шагов тест-кейса
async function generateSpec(c) {
  const name = `tc-${c.id}.spec.js`;
  const existing = await api('GET', '/api/specs');
  if (existing.some((s) => s.name === name)) {
    location.hash = `#/specs?file=${name}`;
    return;
  }
  const tags = [`@${c.suite}`, `@TC-${c.id}`].join(' ');
  const steps = c.steps.length
    ? c.steps
        .map(
          (s, i) => `  await test.step(${JSON.stringify(`${i + 1}. ${s.action}`)}, async () => {
    // TODO: ${s.action}
    // Ожидаемо: ${s.expected || '—'}
  });`
        )
        .join('\n\n')
    : '  // TODO: шаги теста';
  const content = `// Автотест для TC-${c.id}: ${c.title}
// Предусловия: ${c.preconditions || '—'}
const { test, expect } = require('@playwright/test');

test(${JSON.stringify(`${c.title} ${tags}`)}, async ({ page }) => {
  await page.goto('./');

${steps}
});
`;
  await api('PUT', `/api/specs/${name}`, { content });
  toast(`Создан ${name}`);
  location.hash = `#/specs?file=${name}`;
}

// ======================================================================
// ПРОВЕРКИ (редактор spec-файлов)
// ======================================================================
const SNIPPETS = [
  ['Новый тест', "test('Название проверки @smoke', async ({ page }) => {\n  await page.goto('./');\n  \n});\n"],
  ['Шаг теста', "await test.step('Описание шага', async () => {\n  \n});\n"],
  ['Открыть страницу', "await page.goto('./путь');\n"],
  ['Клик по кнопке', "await page.getByRole('button', { name: 'Текст' }).click();\n"],
  ['Ввод в поле', "await page.getByLabel('Email').fill('test@example.com');\n"],
  ['Элемент видим', "await expect(page.getByText('Текст')).toBeVisible();\n"],
  ['Текст элемента', "await expect(page.getByTestId('id')).toHaveText('Ожидаемый текст');\n"],
  ['Заголовок страницы', 'await expect(page).toHaveTitle(/Название/);\n'],
  ['URL страницы', 'await expect(page).toHaveURL(/\\/dashboard/);\n'],
  ['Кол-во элементов', "await expect(page.getByRole('listitem')).toHaveCount(3);\n"],
  ['API: GET 200', "const res = await page.request.get('/api/health');\nexpect(res.status()).toBe(200);\n"],
  ['API: POST + JSON', "const res = await page.request.post('/api/login', { data: { email: 'qa@test.com', password: 'secret' } });\nexpect(res.ok()).toBeTruthy();\nconst body = await res.json();\nexpect(body).toHaveProperty('token');\n"],
  ['Нет ошибок в консоли', "const errors = [];\npage.on('pageerror', (e) => errors.push(e.message));\n// ... действия ...\nexpect(errors).toEqual([]);\n"],
  ['Скриншот-сравнение', "await expect(page).toHaveScreenshot('главная.png');\n"],
];

async function renderSpecs(_, q) {
  const specs = await api('GET', '/api/specs');
  let current = q.get('file') || specs[0]?.name || null;
  let dirty = false;

  app.innerHTML = `
    <div class="page-head">
      <div><h1>Проверки</h1><div class="sub">Автотесты Playwright · теги <code>@smoke</code> / <code>@regression</code> задают набор, <code>@TC-id</code> связывает с кейсом</div></div>
      <div class="btn-row"><button class="primary" id="newSpec">+ Новый файл</button></div>
    </div>
    <div class="editor-layout">
      <div class="card"><h3>Файлы</h3><div class="file-list">${
        specs.map((s) => `<a href="#/specs?file=${encodeURIComponent(s.name)}" class="${s.name === current ? 'active' : ''}">🧪 ${esc(s.name)}<div class="small muted">${s.tests.length} тест(ов)</div></a>`).join('') ||
        '<div class="muted small">Пока нет файлов</div>'
      }</div></div>
      <div class="card" id="editorCard">${current ? '' : '<div class="empty">Создайте первый файл с проверками</div>'}</div>
    </div>`;

  $('#newSpec').onclick = async () => {
    let name = prompt('Имя файла (латиница)', 'login.spec.js');
    if (!name) return;
    if (!/\.spec\.(js|ts)$/.test(name)) name = name.replace(/\.js$/, '') + '.spec.js';
    try {
      await api('PUT', `/api/specs/${name}`, {
        content: `const { test, expect } = require('@playwright/test');\n\ntest('Новая проверка @smoke', async ({ page }) => {\n  await page.goto('./');\n  await expect(page).toHaveTitle(/.+/);\n});\n`,
      });
      location.hash = `#/specs?file=${encodeURIComponent(name)}`;
    } catch (e) {
      toast(e.message, true);
    }
  };

  if (!current) return;
  const { content } = await api('GET', `/api/specs/${encodeURIComponent(current)}`);
  $('#editorCard').innerHTML = `
    <div class="btn-row" style="margin-bottom:10px;justify-content:space-between">
      <b>${esc(current)} <span id="dirty" class="muted small"></span></b>
      <div class="btn-row">
        <select id="snip" style="width:auto"><option value="">+ Вставить проверку…</option>${SNIPPETS.map((s, i) => `<option value="${i}">${esc(s[0])}</option>`).join('')}</select>
        <button id="save" class="primary">💾 Сохранить</button>
        <button id="runFile">▶ Запустить файл</button>
        <button id="delSpec" class="danger">Удалить</button>
      </div>
    </div>
    <textarea class="code" id="code" spellcheck="false"></textarea>
    <div class="small muted" style="margin-top:6px">Ctrl/⌘+S — сохранить · Tab — отступ · документация: <a href="https://playwright.dev/docs/writing-tests" target="_blank">playwright.dev</a></div>`;
  const ta = $('#code');
  ta.value = content;
  const setDirty = (v) => ((dirty = v), ($('#dirty').textContent = v ? '● не сохранено' : ''));
  ta.oninput = () => setDirty(true);
  ta.onkeydown = (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      insertAtCursor(ta, '  ');
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 's') {
      e.preventDefault();
      save();
    }
  };
  const save = async () => {
    try {
      await api('PUT', `/api/specs/${encodeURIComponent(current)}`, { content: ta.value });
      setDirty(false);
      toast('Сохранено');
    } catch (e) {
      toast(e.message, true);
    }
  };
  $('#save').onclick = save;
  $('#snip').onchange = (e) => {
    if (e.target.value === '') return;
    insertAtCursor(ta, SNIPPETS[Number(e.target.value)][1]);
    setDirty(true);
    e.target.value = '';
    ta.focus();
  };
  $('#runFile').onclick = async () => {
    if (dirty) await save();
    try {
      const run = await api('POST', '/api/runs', { file: current });
      location.hash = `#/runs/${run.id}`;
    } catch (e) {
      toast(e.message, true);
    }
  };
  $('#delSpec').onclick = async () => {
    if (!confirm(`Удалить ${current}?`)) return;
    await api('DELETE', `/api/specs/${encodeURIComponent(current)}`);
    location.hash = '#/specs';
  };
  const beforeUnload = (e) => dirty && e.preventDefault();
  window.addEventListener('beforeunload', beforeUnload);
  cleanups.push(() => window.removeEventListener('beforeunload', beforeUnload));
}

function insertAtCursor(ta, text) {
  const { selectionStart: s, selectionEnd: e, value } = ta;
  ta.value = value.slice(0, s) + text + value.slice(e);
  ta.selectionStart = ta.selectionEnd = s + text.length;
}

// ======================================================================
// ОТЧЁТ ПО ВРЕМЕНИ
// ======================================================================
async function renderTime(_, q) {
  const days = Number(q.get('days') || 30);
  const runs = (await api('GET', '/api/runs')).filter((r) => r.status !== 'running' && (!days || new Date(r.startedAt) >= Date.now() - days * 864e5));
  const auto = runs.filter((r) => r.type === 'auto');
  const manual = runs.filter((r) => r.type === 'manual');
  const sum = (arr) => arr.reduce((s, r) => s + r.durationMs, 0);
  const autoMs = sum(auto);
  const manualMs = sum(manual);

  // по дням
  const dayMap = {};
  for (const r of runs) {
    const d = dayKey(r.startedAt);
    dayMap[d] ??= { auto: 0, manual: 0 };
    dayMap[d][r.type] += r.durationMs;
  }
  const dayLabels = Object.keys(dayMap).sort();

  // по наборам
  const suiteMap = {};
  for (const r of runs) suiteMap[r.suite] = (suiteMap[r.suite] || 0) + r.durationMs;

  // самые медленные автотесты
  const testMap = {};
  for (const r of auto)
    for (const t of r.results) {
      testMap[t.fullTitle] ??= { title: t.fullTitle, total: 0, n: 0, max: 0 };
      const m = testMap[t.fullTitle];
      m.total += t.durationMs;
      m.n++;
      m.max = Math.max(m.max, t.durationMs);
    }
  const slow = Object.values(testMap).sort((a, b) => b.total / b.n - a.total / a.n).slice(0, 12);

  // время на ручные кейсы
  const caseMap = {};
  for (const r of manual)
    for (const t of r.results) {
      if (!t.durationMs) continue;
      caseMap[t.caseId] ??= { id: t.caseId, title: t.title, total: 0, n: 0 };
      caseMap[t.caseId].total += t.durationMs;
      caseMap[t.caseId].n++;
    }
  const manualCases = Object.values(caseMap).sort((a, b) => b.total - a.total).slice(0, 12);

  app.innerHTML = `
    <div class="page-head">
      <div><h1>Отчёт по времени</h1><div class="sub">Сколько времени уходит на автотесты и ручное тестирование</div></div>
      <div class="btn-row no-print">
        <select id="period" style="width:auto"><option value="7">7 дней</option><option value="30">30 дней</option><option value="90">90 дней</option><option value="0">Всё время</option></select>
        <button id="csv">⬇ CSV</button><button id="print">🖨 Печать / PDF</button>
      </div>
    </div>
    <div class="grid kpis">
      ${kpi('Всего времени', fmtDur(autoMs + manualMs))}
      ${kpi('Автотесты', fmtDur(autoMs), '--accent')}
      ${kpi('Ручное тестирование', fmtDur(manualMs), '--warn')}
      ${kpi('Ранов', runs.length)}
      ${kpi('Средний автопрогон', auto.length ? fmtDur(autoMs / auto.length) : '—')}
      ${kpi('Средний ручной прогон', manual.length ? fmtDur(manualMs / manual.length) : '—')}
    </div>
    <div class="grid cols-3" style="margin-bottom:16px">
      <div class="card"><h2>Время по дням (минуты)</h2><div class="chart-box"><canvas id="cDays"></canvas></div></div>
      <div class="card"><h2>По наборам</h2><div class="chart-box"><canvas id="cSuites"></canvas></div></div>
    </div>
    <div class="grid cols-2">
      <div class="card"><h2>Самые долгие автотесты</h2>${
        slow.length
          ? `<div class="table-wrap"><table><tr><th>Тест</th><th class="num">Среднее</th><th class="num">Макс</th><th class="num">Запусков</th></tr>${slow
              .map((t) => `<tr><td>${esc(t.title)}</td><td class="num">${fmtDur(t.total / t.n)}</td><td class="num">${fmtDur(t.max)}</td><td class="num">${t.n}</td></tr>`)
              .join('')}</table></div>`
          : '<div class="empty">Нет данных</div>'
      }</div>
      <div class="card"><h2>Время на ручные кейсы</h2>${
        manualCases.length
          ? `<div class="table-wrap"><table><tr><th>Кейс</th><th class="num">Всего</th><th class="num">Среднее</th><th class="num">Прогонов</th></tr>${manualCases
              .map((t) => `<tr><td><span class="muted">TC-${t.id}</span> ${esc(t.title)}</td><td class="num">${fmtDur(t.total)}</td><td class="num">${fmtDur(t.total / t.n)}</td><td class="num">${t.n}</td></tr>`)
              .join('')}</table></div>`
          : '<div class="empty">Пройдите ручной прогон — время по кейсам появится здесь</div>'
      }</div>
    </div>`;

  $('#period').value = String(days);
  $('#period').onchange = (e) => (location.hash = `#/time?days=${e.target.value}`);
  $('#print').onclick = () => window.print();
  $('#csv').onclick = () => {
    const rows = [['id', 'тип', 'набор', 'название', 'статус', 'старт', 'длительность_сек', 'всего', 'passed', 'failed']];
    for (const r of runs) rows.push([r.id, r.type, r.suite, r.name, r.status, r.startedAt, (r.durationMs / 1000).toFixed(1), r.stats.total, r.stats.passed, r.stats.failed]);
    const csv = '﻿' + rows.map((row) => row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `qa-time-report-${dayKey(new Date().toISOString())}.csv`;
    a.click();
  };

  if (dayLabels.length) {
    chart($('#cDays'), {
      type: 'bar',
      data: {
        labels: dayLabels.map((d) => d.slice(5).split('-').reverse().join('.')),
        datasets: [
          { label: 'Автотесты', data: dayLabels.map((d) => +(dayMap[d].auto / 60000).toFixed(2)), backgroundColor: css('--accent') },
          { label: 'Ручное', data: dayLabels.map((d) => +(dayMap[d].manual / 60000).toFixed(2)), backgroundColor: css('--warn') },
        ],
      },
      options: { scales: { x: { stacked: true }, y: { stacked: true, beginAtZero: true } } },
    });
    const sk = Object.keys(suiteMap);
    const palette = [css('--warn'), css('--accent'), css('--pass'), css('--flaky'), css('--skip')];
    chart($('#cSuites'), {
      type: 'doughnut',
      data: { labels: sk.map((s) => SUITE_RU[s] || s), datasets: [{ data: sk.map((s) => +(suiteMap[s] / 60000).toFixed(2)), backgroundColor: sk.map((_, i) => palette[i % palette.length]), borderColor: css('--panel'), borderWidth: 2 }] },
      options: { cutout: '60%', plugins: { tooltip: { callbacks: { label: (ctx) => `${ctx.label}: ${ctx.raw} мин` } } } },
    });
  } else {
    $('#cDays').parentElement.innerHTML = '<div class="empty">За период ранов не было</div>';
    $('#cSuites').parentElement.innerHTML = '<div class="empty">—</div>';
  }
}

// ======================================================================
// НАСТРОЙКИ
// ======================================================================
async function renderSettings() {
  const s = await api('GET', '/api/settings');
  app.innerHTML = `
    <div class="page-head"><div><h1>Настройки</h1></div></div>
    <div class="grid cols-2">
      <div class="card">
        <h2>Тестируемый стенд</h2>
        <label class="field"><span>Base URL (используется в <code>page.goto('./')</code>)</span><input id="baseURL" value="${esc(s.baseURL)}" placeholder="https://staging.example.com/" /></label>
        <label class="field"><span>Параллельных потоков (workers)</span><input id="workers" type="number" min="1" max="8" value="${s.workers}" /></label>
      </div>
      <div class="card">
        <h2>Мониторинг</h2>
        <p class="small muted" style="margin-top:0">Автоматически запускает выбранный набор по расписанию, пока QA Hub запущен. Если прогон упал — на дашборде появится предупреждение.</p>
        <label class="field" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="mOn" ${s.monitor.enabled ? 'checked' : ''}/> Включить мониторинг</label>
        <label class="field"><span>Набор</span><select id="mSuite"><option value="smoke">Smoke</option><option value="regression">Регресс</option><option value="all">Все</option></select></label>
        <label class="field"><span>Интервал, минут</span><input id="mInt" type="number" min="1" value="${s.monitor.intervalMin}" /></label>
        <div class="small muted">Последний запуск мониторинга: ${fmtDate(s.monitor.lastRunAt)}</div>
      </div>
    </div>
    <div class="btn-row" style="margin-top:16px"><button class="primary" id="saveSettings">Сохранить</button></div>`;
  $('#mSuite').value = s.monitor.suite;
  $('#saveSettings').onclick = async () => {
    try {
      await api('PUT', '/api/settings', {
        baseURL: $('#baseURL').value,
        workers: Number($('#workers').value),
        monitor: { enabled: $('#mOn').checked, suite: $('#mSuite').value, intervalMin: Math.max(1, Number($('#mInt').value) || 30) },
      });
      toast('Настройки сохранены');
      refreshSideStatus();
    } catch (e) {
      toast(e.message, true);
    }
  };
}

// ---------- старт ----------
if (!location.hash) location.hash = '#/dashboard';
router();
refreshSideStatus();
