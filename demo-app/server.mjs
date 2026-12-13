/**
 * Demo target application for the sample test suites.
 *
 * A dependency-light Node.js server (only `ws`, already a framework dependency) exposing:
 *   - UI:        GET /login, GET /dashboard           (served HTML + vanilla JS)
 *   - REST API:  /api/health, /api/auth/token, /api/users[/:id]
 *   - WebSocket: ws://<host>/ws                       (welcome, ping/pong, echo, subscribe/tick)
 *
 * It exists ONLY so the sample suites run offline out of the box. Point BASE_URL /
 * API_BASE_URL / WS_BASE_URL at your real application and set START_DEMO_APP=false
 * to test a real system instead.
 *
 * Usage: node demo-app/server.mjs [--port 3000]
 */
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';

const portArgIndex = process.argv.indexOf('--port');
const PORT = Number(
  portArgIndex !== -1 ? process.argv[portArgIndex + 1] : process.env.DEMO_APP_PORT ?? 3000
);

/** Demo credentials accepted by both the login page and the token endpoint. */
const VALID_USERS = new Map([
  ['qa.user', { password: 'Passw0rd!', displayName: 'QA User' }],
  ['admin', { password: 'Adm1nPass!', displayName: 'Administrator' }],
]);

const issuedTokens = new Set();
const users = new Map();
let nextUserId = 1;

function seedUsers() {
  users.clear();
  nextUserId = 1;
  for (const seed of [
    { name: 'Ada Lovelace', email: 'ada@example.com', role: 'admin' },
    { name: 'Alan Turing', email: 'alan@example.com', role: 'viewer' },
  ]) {
    const id = String(nextUserId++);
    users.set(id, { id, ...seed });
  }
}
seedUsers();

const API_RESOURCES = new Set(['health', 'auth', 'users']);
const ALLOWED_ROLES =new Set(['admin', 'editor', 'viewer']);
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/* ----------------------------------------------------------------------------------------------
 * HTTP helpers
 * --------------------------------------------------------------------------------------------*/

function sendJson(res, status, body) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendHtml(res, html) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw.trim() === '') {
        resolve({ ok: true, value: {} });
        return;
      }
      try {
        resolve({ ok: true, value: JSON.parse(raw) });
      } catch {
        resolve({ ok: false });
      }
    });
  });
}

function isAuthorized(req) {
  const header = req.headers.authorization ?? '';
  const [scheme, token] = header.split(' ');
  return scheme === 'Bearer' && token !== undefined && issuedTokens.has(token);
}

function validateUserInput(input, { partial }) {
  const errors = [];
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return ['Body must be a JSON object.'];
  }
  if (!partial || input.name !== undefined) {
    if (typeof input.name !== 'string' || input.name.trim() === '') {
      errors.push('"name" must be a non-empty string.');
    }
  }
  if (!partial || input.email !== undefined) {
    if (typeof input.email !== 'string' || !EMAIL_PATTERN.test(input.email)) {
      errors.push('"email" must be a valid email address.');
    }
  }
  if (input.role !== undefined && !ALLOWED_ROLES.has(input.role)) {
    errors.push(`"role" must be one of: ${[...ALLOWED_ROLES].join(', ')}.`);
  }
  return errors;
}

/* ----------------------------------------------------------------------------------------------
 * REST API
 * --------------------------------------------------------------------------------------------*/

async function handleApi(req, res, url) {
  const segments = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);
  const [resource, id] = segments;

  if (resource === 'health' && req.method === 'GET') {
    sendJson(res, 200, { status: 'ok', uptimeSeconds: Math.round(process.uptime()) });
    return;
  }

  if (resource === 'auth' && id === 'token' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const account = body.ok ? VALID_USERS.get(body.value.username) : undefined;
    if (!account || account.password !== body.value.password) {
      sendJson(res, 401, { error: 'invalid_credentials' });
      return;
    }
    const token = randomUUID();
    issuedTokens.add(token);
    sendJson(res, 200, {
      access_token: token,
      token_type: 'Bearer',
      expires_in: 3600,
      displayName: account.displayName,
    });
    return;
  }

  if (resource === 'users') {
    if (!isAuthorized(req)) {
      sendJson(res, 401, { error: 'unauthorized' });
      return;
    }

    if (id === undefined) {
      if (req.method === 'GET') {
        const role = url.searchParams.get('role');
        const list = [...users.values()].filter((u) => role === null || u.role === role);
        sendJson(res, 200, { data: list, total: list.length });
        return;
      }
      if (req.method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, 400, { error: 'invalid_json' });
          return;
        }
        const errors = validateUserInput(body.value, { partial: false });
        if (errors.length > 0) {
          sendJson(res, 400, { error: 'validation_failed', details: errors });
          return;
        }
        const newId = String(nextUserId++);
        const created = {
          id: newId,
          name: body.value.name.trim(),
          email: body.value.email,
          role: body.value.role ?? 'viewer',
        };
        users.set(newId, created);
        sendJson(res, 201, created);
        return;
      }
    } else {
      const existing = users.get(id);
      if (!existing) {
        sendJson(res, 404, { error: 'not_found' });
        return;
      }
      if (req.method === 'GET') {
        sendJson(res, 200, existing);
        return;
      }
      if (req.method === 'PUT' || req.method === 'PATCH') {
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, 400, { error: 'invalid_json' });
          return;
        }
        const errors = validateUserInput(body.value, { partial: req.method === 'PATCH' });
        if (errors.length > 0) {
          sendJson(res, 400, { error: 'validation_failed', details: errors });
          return;
        }
        const updated = { ...existing, ...body.value, id };
        users.set(id, updated);
        sendJson(res, 200, updated);
        return;
      }
      if (req.method === 'DELETE') {
        users.delete(id);
        sendJson(res, 204);
        return;
      }
    }
  }

  sendJson(res, 404, { error: 'route_not_found', path: url.pathname });
}

/* ----------------------------------------------------------------------------------------------
 * UI pages
 * --------------------------------------------------------------------------------------------*/

const BASE_STYLES = `
  body { font-family: system-ui, sans-serif; max-width: 480px; margin: 48px auto; padding: 0 16px; }
  label { display: block; margin-top: 12px; }
  input[type=text], input[type=password] { width: 100%; padding: 8px; box-sizing: border-box; }
  button { margin-top: 16px; padding: 8px 16px; }
  [role=alert] { color: #b00020; margin-top: 12px; }
  li.done span { text-decoration: line-through; }
`;

const LOGIN_PAGE = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Demo App - Sign in</title><style>${BASE_STYLES}</style></head>
<body>
  <h1>Sign in</h1>
  <form id="login-form" novalidate>
    <label for="username">Username</label>
    <input id="username" name="username" type="text" autocomplete="username" data-testid="username-input">
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" data-testid="password-input">
    <label><input id="remember" type="checkbox" data-testid="remember-me"> Remember me</label>
    <button type="submit" data-testid="login-button">Sign in</button>
    <div role="alert" data-testid="login-error" hidden></div>
  </form>
  <script>
    const form = document.getElementById('login-form');
    const errorBox = document.querySelector('[data-testid="login-error"]');
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      errorBox.hidden = true;
      const username = form.username.value.trim();
      const password = form.password.value;
      if (!username || !password) {
        errorBox.textContent = 'Username and password are required.';
        errorBox.hidden = false;
        return;
      }
      const response = await fetch('/api/auth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      if (!response.ok) {
        errorBox.textContent = 'Invalid username or password.';
        errorBox.hidden = false;
        return;
      }
      const body = await response.json();
      sessionStorage.setItem('token', body.access_token);
      sessionStorage.setItem('displayName', body.displayName);
      window.location.assign('/dashboard');
    });
  </script>
</body>
</html>`;

const DASHBOARD_PAGE = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Demo App - Dashboard</title><style>${BASE_STYLES}</style></head>
<body>
  <h1 data-testid="welcome-heading"></h1>
  <section aria-label="Tasks">
    <h2>Tasks</h2>
    <label for="new-task">New task</label>
    <input id="new-task" type="text" data-testid="new-task-input">
    <button type="button" data-testid="add-task-button">Add task</button>
    <p data-testid="task-count">0 tasks remaining</p>
    <ul data-testid="task-list"></ul>
  </section>
  <label for="theme">Theme</label>
  <select id="theme" data-testid="theme-select">
    <option value="light">Light</option>
    <option value="dark">Dark</option>
  </select>
  <button type="button" data-testid="logout-button">Sign out</button>
  <script>
    if (!sessionStorage.getItem('token')) { window.location.replace('/login'); }
    document.querySelector('[data-testid="welcome-heading"]').textContent =
      'Welcome, ' + (sessionStorage.getItem('displayName') || 'guest');

    const input = document.querySelector('[data-testid="new-task-input"]');
    const list = document.querySelector('[data-testid="task-list"]');
    const count = document.querySelector('[data-testid="task-count"]');
    const theme = document.querySelector('[data-testid="theme-select"]');

    function refreshCount() {
      const remaining = list.querySelectorAll('li:not(.done)').length;
      count.textContent = remaining + (remaining === 1 ? ' task' : ' tasks') + ' remaining';
    }
    function addTask() {
      const title = input.value.trim();
      if (!title) return;
      const item = document.createElement('li');
      item.dataset.testid = 'task-item';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.setAttribute('aria-label', 'Complete ' + title);
      checkbox.addEventListener('change', () => { item.classList.toggle('done', checkbox.checked); refreshCount(); });
      const label = document.createElement('span');
      label.dataset.testid = 'task-title';
      label.textContent = title;
      item.append(checkbox, ' ', label);
      list.append(item);
      input.value = '';
      refreshCount();
    }
    document.querySelector('[data-testid="add-task-button"]').addEventListener('click', addTask);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') addTask(); });
    theme.addEventListener('change', () => { document.body.dataset.theme = theme.value; });
    document.querySelector('[data-testid="logout-button"]').addEventListener('click', () => {
      sessionStorage.clear();
      window.location.assign('/login');
    });
  </script>
</body>
</html>`;

/* ----------------------------------------------------------------------------------------------
 * Server wiring
 * --------------------------------------------------------------------------------------------*/

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  try {
    // API routes answer both with and without the `/api` prefix so the samples work whether
    // API_BASE_URL is `http://localhost:3000/api` (from .env.example) or the bare BASE_URL default.
    const firstSegment = url.pathname.split('/')[1] ?? '';
    if (firstSegment === 'api' || API_RESOURCES.has(firstSegment)) {
      await handleApi(req, res, url);
      return;
    }
    if (url.pathname === '/' || url.pathname === '') {
      res.writeHead(302, { Location: '/login' });
      res.end();
      return;
    }
    if (url.pathname === '/login') {
      sendHtml(res, LOGIN_PAGE);
      return;
    }
    if (url.pathname === '/dashboard') {
      sendHtml(res, DASHBOARD_PAGE);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  } catch (error) {
    sendJson(res, 500, { error: 'internal_error', message: String(error) });
  }
});

const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname !== '/ws') {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (client) => wss.emit('connection', client, req));
});

wss.on('connection', (client) => {
  const clientId = randomUUID();
  const timers = new Set();
  const send = (message) => {
    if (client.readyState === client.OPEN) client.send(JSON.stringify(message));
  };

  send({ type: 'welcome', clientId });

  client.on('message', (raw) => {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      send({ type: 'error', message: 'Messages must be valid JSON.' });
      return;
    }

    switch (message?.type) {
      case 'ping':
        send({ type: 'pong', timestamp: Date.now() });
        break;
      case 'echo':
        send({ type: 'echo', payload: message.payload ?? null });
        break;
      case 'subscribe': {
        const channel = typeof message.channel === 'string' ? message.channel : 'default';
        const count = Number.isInteger(message.count) ? Math.min(message.count, 20) : 3;
        send({ type: 'subscribed', channel });
        for (let seq = 1; seq <= count; seq += 1) {
          const timer = setTimeout(() => {
            timers.delete(timer);
            send({ type: 'tick', channel, seq, value: Math.round(Math.random() * 100) });
          }, seq * 50);
          timers.add(timer);
        }
        break;
      }
      default:
        send({ type: 'error', message: `Unknown message type: ${String(message?.type)}` });
    }
  });

  client.on('close', () => {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  });
});

server.listen(PORT, () => {
  console.log(`[demo-app] listening on http://localhost:${PORT}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    wss.close();
    server.close(() => process.exit(0));
  });
}
