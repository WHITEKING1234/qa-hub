// QA Hub — локальный портал: тест-кейсы, автотесты (Playwright), раны, отчёты, мониторинг.
const express = require('express');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = __dirname;
const DATA_FILE = path.join(ROOT, 'data', 'db.json');
const TESTS_DIR = path.join(ROOT, 'tests');
const REPORTS_DIR = path.join(ROOT, 'reports');
const PORT = Number(process.env.PORT) || 4300;

fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
fs.mkdirSync(TESTS_DIR, { recursive: true });
fs.mkdirSync(REPORTS_DIR, { recursive: true });

// ---------- хранилище ----------
const EMPTY_DB = {
  seq: { case: 0, run: 0 },
  cases: [],
  runs: [],
  settings: {
    baseURL: 'https://demo.playwright.dev/todomvc/',
    workers: 2,
    monitor: { enabled: false, intervalMin: 30, suite: 'smoke', lastRunAt: null },
  },
};

function loadDb() {
  // при первом запуске берём демо-данные из db.example.json
  const example = path.join(ROOT, 'data', 'db.example.json');
  if (!fs.existsSync(DATA_FILE) && fs.existsSync(example)) fs.copyFileSync(example, DATA_FILE);
  try {
    return { ...EMPTY_DB, ...JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) };
  } catch {
    return structuredClone(EMPTY_DB);
  }
}
let db = loadDb();

function saveDb() {
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}

const now = () => new Date().toISOString();
const stripAnsi = (s) => String(s || '').replace(/\u001b\[[0-9;]*m/g, '');

// ---------- приложение ----------
const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(ROOT, 'public')));
app.use('/vendor/chart.js', express.static(path.join(ROOT, 'node_modules', 'chart.js', 'dist', 'chart.umd.js')));
app.use('/reports', express.static(REPORTS_DIR));

// ---------- тест-кейсы ----------
const CASE_FIELDS = ['title', 'suite', 'priority', 'preconditions', 'steps', 'tags', 'status', 'automated'];
const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => k in obj).map((k) => [k, obj[k]]));

app.get('/api/cases', (req, res) => res.json(db.cases));

app.post('/api/cases', (req, res) => {
  if (!req.body.title) return res.status(400).json({ error: 'Нужно название' });
  const c = {
    id: ++db.seq.case,
    suite: 'regression',
    priority: 'medium',
    preconditions: '',
    steps: [],
    tags: [],
    status: 'active',
    automated: false,
    ...pick(req.body, CASE_FIELDS),
    createdAt: now(),
    updatedAt: now(),
  };
  db.cases.push(c);
  saveDb();
  res.json(c);
});

app.put('/api/cases/:id', (req, res) => {
  const c = db.cases.find((x) => x.id === Number(req.params.id));
  if (!c) return res.status(404).json({ error: 'Кейс не найден' });
  Object.assign(c, pick(req.body, CASE_FIELDS), { updatedAt: now() });
  saveDb();
  res.json(c);
});

app.delete('/api/cases/:id', (req, res) => {
  db.cases = db.cases.filter((x) => x.id !== Number(req.params.id));
  saveDb();
  res.json({ ok: true });
});

// ---------- файлы автотестов (проверки) ----------
const SPEC_RE = /^[\w.-]+\.spec\.(js|ts)$/;
function specPath(name) {
  if (!SPEC_RE.test(name)) throw Object.assign(new Error('Имя файла должно быть вида name.spec.js'), { status: 400 });
  return path.join(TESTS_DIR, name);
}

function describeSpec(name) {
  const content = fs.readFileSync(path.join(TESTS_DIR, name), 'utf8');
  const titles = [...content.matchAll(/\btest(?:\.only|\.skip)?\(\s*(['"`])(.+?)\1/g)].map((m) => m[2]);
  const caseIds = [...new Set([...content.matchAll(/@TC-(\d+)/g)].map((m) => Number(m[1])))];
  return { name, tests: titles, caseIds, updatedAt: fs.statSync(path.join(TESTS_DIR, name)).mtime };
}

app.get('/api/specs', (req, res) => {
  const files = fs.readdirSync(TESTS_DIR).filter((f) => SPEC_RE.test(f)).sort();
  res.json(files.map(describeSpec));
});

app.get('/api/specs/:name', (req, res, next) => {
  try {
    res.json({ name: req.params.name, content: fs.readFileSync(specPath(req.params.name), 'utf8') });
  } catch (e) {
    next(e.code === 'ENOENT' ? Object.assign(new Error('Файл не найден'), { status: 404 }) : e);
  }
});

app.put('/api/specs/:name', (req, res, next) => {
  try {
    fs.writeFileSync(specPath(req.params.name), String(req.body.content ?? ''));
    syncAutomatedFlags();
    res.json(describeSpec(req.params.name));
  } catch (e) {
    next(e);
  }
});

app.delete('/api/specs/:name', (req, res, next) => {
  try {
    fs.unlinkSync(specPath(req.params.name));
    syncAutomatedFlags();
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

// кейс считается автоматизированным, если его @TC-id встречается в каком-нибудь spec-файле
function syncAutomatedFlags() {
  const ids = new Set();
  for (const f of fs.readdirSync(TESTS_DIR).filter((f) => SPEC_RE.test(f))) {
    for (const id of describeSpec(f).caseIds) ids.add(id);
  }
  for (const c of db.cases) c.automated = ids.has(c.id);
  saveDb();
}

// ---------- раны ----------
let active = null; // { run, proc, clients:Set }

const runSummary = ({ log, ...rest }) => rest;

app.get('/api/runs', (req, res) => res.json(db.runs.map(runSummary).reverse()));

app.get('/api/runs/:id', (req, res) => {
  const run = db.runs.find((r) => r.id === Number(req.params.id));
  if (!run) return res.status(404).json({ error: 'Ран не найден' });
  res.json(run);
});

app.delete('/api/runs/:id', (req, res) => {
  const id = Number(req.params.id);
  if (active && active.run.id === id) return res.status(409).json({ error: 'Ран ещё идёт' });
  db.runs = db.runs.filter((r) => r.id !== id);
  fs.rmSync(path.join(REPORTS_DIR, String(id)), { recursive: true, force: true });
  saveDb();
  res.json({ ok: true });
});

app.post('/api/runs', (req, res, next) => {
  try {
    res.json(startAutoRun({ suite: req.body.suite || 'all', file: req.body.file, trigger: 'manual' }));
  } catch (e) {
    next(e);
  }
});

app.post('/api/runs/:id/stop', (req, res) => {
  if (!active || active.run.id !== Number(req.params.id)) return res.status(409).json({ error: 'Ран не активен' });
  active.stopped = true;
  active.proc.kill('SIGTERM');
  res.json({ ok: true });
});

// поток логов (Server-Sent Events)
app.get('/api/runs/:id/stream', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  const id = Number(req.params.id);
  const run = db.runs.find((r) => r.id === id);
  if (run) res.write(`event: log\ndata: ${JSON.stringify(run.log || '')}\n\n`);
  if (!active || active.run.id !== id) {
    res.write('event: done\ndata: {}\n\n');
    return res.end();
  }
  active.clients.add(res);
  req.on('close', () => active && active.clients.delete(res));
});

function broadcast(event, data) {
  if (!active) return;
  for (const c of active.clients) c.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function startAutoRun({ suite, file, trigger }) {
  if (active) throw Object.assign(new Error('Уже идёт другой ран — дождитесь окончания'), { status: 409 });

  const run = {
    id: ++db.seq.run,
    type: 'auto',
    trigger,
    suite: file ? 'file' : suite,
    name: file ? `Файл ${file}` : `Автотесты: ${SUITE_LABEL[suite] || suite}`,
    file: file || null,
    status: 'running',
    startedAt: now(),
    finishedAt: null,
    durationMs: 0,
    stats: { total: 0, passed: 0, failed: 0, skipped: 0, flaky: 0 },
    results: [],
    log: '',
  };
  db.runs.push(run);
  saveDb();

  const reportDir = path.join(REPORTS_DIR, String(run.id));
  const jsonFile = path.join(reportDir, 'results.json');
  fs.mkdirSync(reportDir, { recursive: true });

  const args = ['test', '--reporter=line,json,html', `--workers=${db.settings.workers || 1}`];
  if (file) args.push(path.join('tests', path.basename(specPath(file))));
  else if (suite !== 'all') args.push('--grep', `@${suite}`);

  const bin = path.join(ROOT, 'node_modules', '.bin', 'playwright');
  const proc = spawn(bin, args, {
    cwd: ROOT,
    env: {
      ...process.env,
      BASE_URL: (db.settings.baseURL || '').replace(/\/?$/, '/'),
      PLAYWRIGHT_JSON_OUTPUT_NAME: jsonFile,
      PLAYWRIGHT_HTML_REPORT: path.join(reportDir, 'html'),
      PLAYWRIGHT_HTML_OPEN: 'never',
      FORCE_COLOR: '0',
    },
  });
  active = { run, proc, clients: new Set(), stopped: false };

  const onData = (chunk) => {
    const text = stripAnsi(chunk.toString());
    run.log += text;
    broadcast('log', text);
  };
  proc.stdout.on('data', onData);
  proc.stderr.on('data', onData);

  proc.on('close', (code) => {
    try {
      parseJsonReport(run, jsonFile);
    } catch (e) {
      run.log += `\n[QA Hub] Не удалось прочитать JSON-отчёт: ${e.message}\n`;
    }
    run.finishedAt = now();
    run.durationMs = new Date(run.finishedAt) - new Date(run.startedAt);
    if (active.stopped) run.status = 'stopped';
    else if (run.stats.total === 0) run.status = code === 0 ? 'passed' : 'error';
    else run.status = run.stats.failed > 0 ? 'failed' : 'passed';
    run.hasHtmlReport = fs.existsSync(path.join(reportDir, 'html', 'index.html'));
    saveDb();
    broadcast('done', runSummary(run));
    for (const c of active.clients) c.end();
    active = null;
  });

  return runSummary(run);
}

const SUITE_LABEL = { smoke: 'Smoke', regression: 'Регресс', all: 'Все' };
const STATUS_MAP = { expected: 'passed', unexpected: 'failed', flaky: 'flaky', skipped: 'skipped' };

function parseJsonReport(run, jsonFile) {
  const report = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
  const results = [];
  const walk = (suite, chain) => {
    for (const spec of suite.specs || []) {
      for (const t of spec.tests || []) {
        const last = t.results[t.results.length - 1] || {};
        // в errors бывает и таймаут, и реальная причина (упавший expect) — показываем все
        const errs = (last.errors?.length ? last.errors : [last.error]).filter(Boolean);
        const err = errs.map((e) => e.message || e.value || '').filter(Boolean).join('\n\n');
        const fullTitle = [...chain, spec.title].join(' › ');
        results.push({
          title: spec.title,
          fullTitle,
          file: spec.file,
          line: spec.line,
          project: t.projectName,
          status: STATUS_MAP[t.status] || t.status,
          durationMs: t.results.reduce((s, r) => s + (r.duration || 0), 0),
          retries: Math.max(0, t.results.length - 1),
          error: err ? stripAnsi(err).slice(0, 4000) : null,
          caseIds: [...fullTitle.matchAll(/@TC-(\d+)/g)].map((m) => Number(m[1])),
          tags: [...new Set([...(spec.tags || []).map((x) => x.replace(/^@?/, '@')), ...(fullTitle.match(/@[\w-]+/g) || [])])],
        });
      }
    }
    for (const s of suite.suites || []) walk(s, s.title && !s.title.endsWith('.js') && !s.title.endsWith('.ts') ? [...chain, s.title] : chain);
  };
  for (const s of report.suites || []) walk(s, []);
  run.results = results;
  run.stats = {
    total: results.length,
    passed: results.filter((r) => r.status === 'passed').length,
    failed: results.filter((r) => r.status === 'failed').length,
    skipped: results.filter((r) => r.status === 'skipped').length,
    flaky: results.filter((r) => r.status === 'flaky').length,
  };
}

// ---------- ручные раны ----------
app.post('/api/runs/manual', (req, res) => {
  const { suite = 'smoke', caseIds, name } = req.body;
  const cases = caseIds?.length
    ? db.cases.filter((c) => caseIds.includes(c.id))
    : db.cases.filter((c) => c.status === 'active' && (suite === 'all' || c.suite === suite));
  if (!cases.length) return res.status(400).json({ error: 'Нет кейсов для рана' });
  const run = {
    id: ++db.seq.run,
    type: 'manual',
    trigger: 'manual',
    suite,
    name: name || `Ручной прогон: ${SUITE_LABEL[suite] || suite}`,
    status: 'running',
    startedAt: now(),
    finishedAt: null,
    durationMs: 0,
    stats: { total: cases.length, passed: 0, failed: 0, skipped: 0, blocked: 0 },
    results: cases.map((c) => ({ caseId: c.id, title: c.title, status: 'untested', comment: '', durationMs: 0 })),
  };
  db.runs.push(run);
  saveDb();
  res.json(run);
});

app.put('/api/runs/:id/results/:caseId', (req, res) => {
  const run = db.runs.find((r) => r.id === Number(req.params.id));
  const r = run?.results.find((x) => x.caseId === Number(req.params.caseId));
  if (!r) return res.status(404).json({ error: 'Не найдено' });
  if (req.body.status) r.status = req.body.status;
  if ('comment' in req.body) r.comment = req.body.comment;
  if (req.body.addMs) r.durationMs += Math.max(0, Math.round(req.body.addMs));
  recalcManual(run);
  saveDb();
  res.json(run);
});

app.post('/api/runs/:id/finish', (req, res) => {
  const run = db.runs.find((r) => r.id === Number(req.params.id));
  if (!run || run.type !== 'manual') return res.status(404).json({ error: 'Не найдено' });
  recalcManual(run);
  run.finishedAt = now();
  run.durationMs = run.results.reduce((s, r) => s + r.durationMs, 0);
  run.status = run.stats.failed || run.stats.blocked ? 'failed' : 'passed';
  saveDb();
  res.json(run);
});

function recalcManual(run) {
  const count = (s) => run.results.filter((r) => r.status === s).length;
  run.stats = { total: run.results.length, passed: count('passed'), failed: count('failed'), skipped: count('skipped'), blocked: count('blocked') };
  if (run.status === 'running') run.durationMs = run.results.reduce((s, r) => s + r.durationMs, 0);
}

// ---------- настройки и мониторинг ----------
app.get('/api/settings', (req, res) => res.json({ ...db.settings, activeRunId: active?.run.id ?? null }));

app.put('/api/settings', (req, res) => {
  const { baseURL, workers, monitor } = req.body;
  if (typeof baseURL === 'string') db.settings.baseURL = baseURL.trim();
  if (workers) db.settings.workers = Math.min(8, Math.max(1, Number(workers)));
  if (monitor) Object.assign(db.settings.monitor, pick(monitor, ['enabled', 'intervalMin', 'suite']));
  saveDb();
  res.json(db.settings);
});

setInterval(() => {
  const m = db.settings.monitor;
  if (!m.enabled || active) return;
  const due = !m.lastRunAt || Date.now() - new Date(m.lastRunAt) >= m.intervalMin * 60_000;
  if (!due) return;
  m.lastRunAt = now();
  try {
    startAutoRun({ suite: m.suite, trigger: 'monitor' });
  } catch (e) {
    console.error('[monitor]', e.message);
  }
}, 15_000);

// ---------- ошибки и старт ----------
app.use('/api', (req, res) => res.status(404).json({ error: 'Нет такого метода' }));
app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));

// ран, оборвавшийся при перезапуске сервера, помечаем как прерванный
for (const r of db.runs) if (r.type === 'auto' && r.status === 'running') r.status = 'stopped';
syncAutomatedFlags();

app.listen(PORT, () => console.log(`QA Hub запущен: http://localhost:${PORT}`));
