// AI 팀룸 로컬 서버 (의존성 없음, Node.js 18 이상)
// 실행: node server.js  →  http://127.0.0.1:4317
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');

const PORT = Number(process.env.PORT) || 4317;
const HOST = '127.0.0.1';
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const ROOMS_DIR = path.join(DATA, 'rooms');
const CONFIG_FILE = path.join(DATA, 'config.json');
const IS_WIN = process.platform === 'win32';
const CALL_TIMEOUT_MS = 10 * 60 * 1000;

fs.mkdirSync(ROOMS_DIR, { recursive: true });

// ---------------------------------------------------------------- 설정
// 모델 이름 기본값은 추측입니다. 설정 화면에서 바꿀 수 있습니다.
const DEFAULT_CONFIG = {
  workDir: '',
  agents: {
    claude: { label: 'Claude', mode: 'cli', model: '', apiModel: 'claude-opus-5-5', apiKey: '' },
    codex: { label: 'ChatGPT (Codex)', mode: 'cli', model: '', apiModel: 'gpt-5', apiKey: '' },
    gemini: { label: 'Gemini', mode: 'cli', model: '', apiModel: 'gemini-2.5-pro', apiKey: '' },
    mock: { label: '연습용 가짜 AI', mode: 'mock', model: '', apiModel: '', apiKey: '' },
  },
};

function loadConfig() {
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch (_) {}
  const cfg = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  if (typeof saved.workDir === 'string') cfg.workDir = saved.workDir;
  for (const id of Object.keys(cfg.agents)) Object.assign(cfg.agents[id], (saved.agents || {})[id] || {});
  cfg.agents.mock.mode = 'mock';
  return cfg;
}
function saveConfig(cfg) { fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2)); }

function publicConfig(cfg) {
  const out = { workDir: cfg.workDir, agents: {} };
  for (const [id, a] of Object.entries(cfg.agents)) {
    out.agents[id] = { label: a.label, mode: a.mode, model: a.model, apiModel: a.apiModel, hasKey: !!a.apiKey };
  }
  return out;
}

// ---------------------------------------------------------------- CLI 호출
const SAFE_ARG = /^[\w.\-:/@]+$/;
function quoteWin(a) { return /[\s"&|<>^]/.test(a) ? '"' + a.replace(/"/g, '""') + '"' : a; }

function runProcess(cmd, args, input, cwd, signal) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = IS_WIN
        ? spawn([cmd, ...args].map(quoteWin).join(' '), { shell: true, cwd, windowsHide: true })
        : spawn(cmd, args, { cwd });
    } catch (e) { return reject(e); }
    let out = '', err = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    const timer = setTimeout(() => child.kill(), CALL_TIMEOUT_MS);
    const onAbort = () => child.kill();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', e => { clearTimeout(timer); reject(new Error(`${cmd} 실행 실패: ${e.message}`)); });
    child.on('close', code => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (signal && signal.aborted) return reject(new Error('중지됨'));
      resolve({ code, out, err });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input == null ? '' : input);
  });
}

function tryJson(s, pick) {
  const t = (s || '').trim();
  try { return pick(JSON.parse(t)); } catch (_) {}
  // 마지막 JSON 줄만 시도
  const lines = t.split(/\r?\n/).reverse();
  for (const l of lines) { try { return pick(JSON.parse(l)); } catch (_) {} }
  return null;
}

async function callCli(id, agent, prompt, cwd, signal) {
  const model = agent.model && SAFE_ARG.test(agent.model) ? agent.model : '';
  if (id === 'claude') {
    const args = ['-p', '--output-format', 'json'];
    if (model) args.push('--model', model);
    const r = await runProcess('claude', args, prompt, cwd, signal);
    const res = tryJson(r.out, j => j);
    if (res && typeof res.result === 'string') {
      if (res.is_error) throw new Error('Claude 오류: ' + res.result);
      return res.result;
    }
    if (r.code !== 0) throw new Error('Claude CLI 오류: ' + (r.err || r.out).slice(0, 800));
    return r.out.trim();
  }
  if (id === 'codex') {
    const tmp = path.join(os.tmpdir(), `teamroom-codex-${crypto.randomUUID()}.txt`);
    const args = ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '--output-last-message', tmp];
    if (model) args.push('-m', model);
    args.push('-');
    const r = await runProcess('codex', args, prompt, cwd, signal);
    let text = '';
    try { text = fs.readFileSync(tmp, 'utf8'); fs.unlinkSync(tmp); } catch (_) {}
    if (text.trim()) return text.trim();
    if (r.code !== 0) throw new Error('Codex CLI 오류: ' + (r.err || r.out).slice(-800));
    return r.out.trim();
  }
  if (id === 'gemini') {
    const args = ['--output-format', 'json'];
    if (model) args.push('-m', model);
    const r = await runProcess('gemini', args, prompt, cwd, signal);
    const res = tryJson(r.out, j => j);
    if (res && res.error) throw new Error('Gemini 오류: ' + (res.error.message || JSON.stringify(res.error)));
    if (res && typeof res.response === 'string') return res.response;
    if (r.code !== 0) throw new Error('Gemini CLI 오류: ' + (r.err || r.out).slice(-800));
    return r.out.trim();
  }
  throw new Error('알 수 없는 에이전트: ' + id);
}

// ---------------------------------------------------------------- API 호출
async function postJson(url, headers, body, signal) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  const text = await res.text();
  let j; try { j = JSON.parse(text); } catch (_) { j = null; }
  if (!res.ok) throw new Error(`API 오류 ${res.status}: ${(j && j.error && (j.error.message || JSON.stringify(j.error))) || text.slice(0, 500)}`);
  return j;
}

async function callApi(id, agent, prompt, signal) {
  if (!agent.apiKey) throw new Error(`${agent.label} API 키가 없습니다. 설정에서 넣어 주세요.`);
  const model = agent.apiModel;
  if (id === 'claude') {
    const j = await postJson('https://api.anthropic.com/v1/messages',
      { 'x-api-key': agent.apiKey, 'anthropic-version': '2023-06-01' },
      { model, max_tokens: 16000, messages: [{ role: 'user', content: prompt }] }, signal);
    return (j.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
  }
  if (id === 'codex') {
    const j = await postJson('https://api.openai.com/v1/responses',
      { authorization: 'Bearer ' + agent.apiKey }, { model, input: prompt }, signal);
    if (typeof j.output_text === 'string') return j.output_text;
    return (j.output || []).flatMap(o => o.content || []).filter(c => c.type === 'output_text').map(c => c.text).join('\n');
  }
  if (id === 'gemini') {
    const j = await postJson(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      { 'x-goog-api-key': agent.apiKey }, { contents: [{ role: 'user', parts: [{ text: prompt }] }] }, signal);
    const parts = (((j.candidates || [])[0] || {}).content || {}).parts || [];
    return parts.map(p => p.text || '').join('');
  }
  throw new Error('알 수 없는 에이전트: ' + id);
}

// ---------------------------------------------------------------- 연습용 가짜 AI
function sleep(ms, signal) {
  return new Promise((res, rej) => {
    const t = setTimeout(res, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(t); rej(new Error('중지됨')); }, { once: true });
  });
}
async function callMock(prompt, signal) {
  await sleep(700, signal);
  if (prompt.includes('[검토 요청]')) {
    const first = !prompt.includes('[이전 검토 의견]');
    return first
      ? '좋은 출발입니다. 다만 예시가 하나뿐이라 이해하기 어렵습니다.\n- 예시를 하나 더 넣어 주세요.\n\n판정: 수정 필요'
      : '지적한 부분이 반영되었습니다. 이대로 써도 좋습니다.\n\n판정: 통과';
  }
  const revised = prompt.includes('[검토 의견]');
  return revised
    ? '(연습용 응답, 수정본)\n\n요청하신 내용의 결과물입니다.\n\n1. 첫 번째 예시\n2. 검토 의견을 반영해 추가한 두 번째 예시'
    : '(연습용 응답, 첫 초안)\n\n요청하신 내용의 결과물입니다.\n\n1. 첫 번째 예시';
}

async function callAgent(id, prompt, signal) {
  const cfg = loadConfig();
  const agent = cfg.agents[id];
  if (!agent) throw new Error('알 수 없는 에이전트: ' + id);
  const cwd = cfg.workDir && fs.existsSync(cfg.workDir) ? cfg.workDir : os.homedir();
  if (agent.mode === 'mock') return callMock(prompt, signal);
  const text = agent.mode === 'api' ? await callApi(id, agent, prompt, signal) : await callCli(id, agent, prompt, cwd, signal);
  if (!text || !text.trim()) throw new Error(`${agent.label}에게서 빈 응답이 왔습니다.`);
  return text.trim();
}

// ---------------------------------------------------------------- 프롬프트
function history(room) {
  return room.messages.filter(m => m.role === 'user').map(m => '- ' + m.text).join('\n');
}
function makerPrompt(room, draft, review) {
  let p = `당신은 AI 팀의 "만드는 사람"입니다. 사용자 요청에 맞는 결과물을 만드세요.\n` +
    `설명은 짧게 하고 결과물 자체를 완성된 형태로 내놓으세요. 사용자가 다른 언어를 쓰지 않았다면 한국어로 답하세요.\n\n` +
    `[사용자 요청]\n${history(room)}\n`;
  if (draft) p += `\n[지금까지의 결과물]\n${draft}\n`;
  if (review) p += `\n[검토 의견]\n${review}\n\n검토 의견을 반영해 고친 결과물 전체를 다시 내놓으세요. 동의하지 않는 지적은 이유를 한 줄로 밝히세요.\n`;
  else if (draft) p += `\n위 결과물을 바탕으로 가장 최근 요청을 반영한 결과물 전체를 다시 내놓으세요.\n`;
  return p;
}
function reviewerPrompt(room, draft, prevReview) {
  let p = `[검토 요청]\n당신은 AI 팀의 "검토자"입니다. 다른 AI가 만든 결과물을 꼼꼼히 검토하세요.\n` +
    `요청을 제대로 충족하는지, 틀린 내용이나 버그, 빠진 부분이 있는지 봅니다. 고칠 점은 구체적으로 목록으로 적으세요.\n` +
    `결과물을 직접 다시 쓰지는 마세요. 사소한 취향 차이로 수정을 요구하지 마세요.\n` +
    `마지막 줄에는 반드시 "판정: 통과" 또는 "판정: 수정 필요" 중 하나만 적으세요.\n\n` +
    `[사용자 요청]\n${history(room)}\n\n[결과물]\n${draft}\n`;
  if (prevReview) p += `\n[이전 검토 의견]\n${prevReview}\n이전 의견이 반영되었는지도 확인하세요.\n`;
  return p;
}
function parseVerdict(text) {
  const all = [...text.matchAll(/판정\s*[:：]\s*(통과|수정\s*필요)/g)];
  if (!all.length) return 'unknown';
  return all[all.length - 1][1] === '통과' ? 'pass' : 'revise';
}

// ---------------------------------------------------------------- 방(room) 저장과 실시간 알림
const rooms = new Map();      // id -> room
const listeners = new Map();  // id -> Set(res)
const running = new Map();    // id -> AbortController

function roomFile(id) { return path.join(ROOMS_DIR, id + '.json'); }
function loadRooms() {
  for (const f of fs.readdirSync(ROOMS_DIR)) {
    if (!f.endsWith('.json')) continue;
    try {
      const r = JSON.parse(fs.readFileSync(path.join(ROOMS_DIR, f), 'utf8'));
      if (r.status === 'running') r.status = 'stopped';
      rooms.set(r.id, r);
    } catch (_) {}
  }
}
function persist(room) {
  room.updatedAt = new Date().toISOString();
  fs.writeFileSync(roomFile(room.id), JSON.stringify(room, null, 2));
  const set = listeners.get(room.id);
  if (set) for (const res of set) res.write(`data: ${JSON.stringify(room)}\n\n`);
}
function addMessage(room, msg) {
  const m = { id: crypto.randomUUID(), at: new Date().toISOString(), ...msg };
  room.messages.push(m); persist(room); return m;
}

async function runCycle(room) {
  const ac = new AbortController();
  running.set(room.id, ac);
  room.status = 'running'; room.working = null; persist(room);
  const cfg = loadConfig();
  const name = id => (cfg.agents[id] || {}).label || id;
  let draft = room.final || '';
  let review = '';
  try {
    for (let round = 1; round <= room.maxRounds; round++) {
      room.working = { agent: room.maker, kind: 'make' }; persist(room);
      draft = await callAgent(room.maker, makerPrompt(room, draft, review), ac.signal);
      addMessage(room, { role: 'agent', agent: room.maker, kind: 'make', round, text: draft });

      room.working = { agent: room.reviewer, kind: 'review' }; persist(room);
      const prev = review;
      review = await callAgent(room.reviewer, reviewerPrompt(room, draft, prev), ac.signal);
      const verdict = parseVerdict(review);
      addMessage(room, { role: 'agent', agent: room.reviewer, kind: 'review', round, text: review, verdict });
      room.final = draft;
      if (verdict === 'pass') {
        room.working = null; room.status = 'done';
        addMessage(room, { role: 'system', text: `${name(room.reviewer)}의 검토를 통과했습니다. (${round}회차)` });
        return;
      }
    }
    room.working = null; room.status = 'done';
    addMessage(room, { role: 'system', text: `최대 ${room.maxRounds}회차까지 진행했습니다. 마지막 결과물을 최종본으로 둡니다. 더 고칠 점을 말씀하시면 이어서 작업합니다.` });
  } catch (e) {
    room.working = null;
    room.status = ac.signal.aborted ? 'stopped' : 'error';
    addMessage(room, { role: 'system', error: !ac.signal.aborted, text: ac.signal.aborted ? '작업을 중지했습니다.' : '오류: ' + e.message });
  } finally {
    running.delete(room.id);
    persist(room);
  }
}

// ---------------------------------------------------------------- HTTP
function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = '';
    req.setEncoding('utf8');
    req.on('data', d => { s += d; if (s.length > 5e6) req.destroy(); });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

async function checkCli(id) {
  try {
    const r = await runProcess(id, ['--version'], '', os.homedir());
    return r.code === 0 ? { ok: true, version: (r.out || r.err).trim().split(/\r?\n/)[0] } : { ok: false };
  } catch (_) { return { ok: false }; }
}

const server = http.createServer(async (req, res) => {
  // 다른 사이트에서 이 로컬 서버를 부르지 못하게 막기
  const host = (req.headers.host || '').split(':')[0];
  if (!['127.0.0.1', 'localhost'].includes(host)) return send(res, 403, { error: 'forbidden' });
  if (req.method !== 'GET' && req.headers.origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.origin)) {
    return send(res, 403, { error: 'forbidden' });
  }
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p === '/api/config' && req.method === 'GET') return send(res, 200, publicConfig(loadConfig()));
    if (p === '/api/config' && req.method === 'POST') {
      const body = await readBody(req);
      const cfg = loadConfig();
      if (typeof body.workDir === 'string') cfg.workDir = body.workDir.trim();
      for (const [id, a] of Object.entries(body.agents || {})) {
        const cur = cfg.agents[id]; if (!cur || id === 'mock') continue;
        if (['cli', 'api'].includes(a.mode)) cur.mode = a.mode;
        if (typeof a.model === 'string') cur.model = a.model.trim();
        if (typeof a.apiModel === 'string' && a.apiModel.trim()) cur.apiModel = a.apiModel.trim();
        if (typeof a.apiKey === 'string' && a.apiKey.trim()) cur.apiKey = a.apiKey.trim();
        if (a.clearKey) cur.apiKey = '';
      }
      saveConfig(cfg);
      return send(res, 200, publicConfig(cfg));
    }
    if (p === '/api/check' && req.method === 'GET') {
      const [claude, codex, gemini] = await Promise.all(['claude', 'codex', 'gemini'].map(checkCli));
      return send(res, 200, { claude, codex, gemini });
    }
    if (p === '/api/rooms' && req.method === 'GET') {
      const list = [...rooms.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map(r => ({ id: r.id, title: r.title, status: r.status, updatedAt: r.updatedAt }));
      return send(res, 200, list);
    }
    if (p === '/api/rooms' && req.method === 'POST') {
      const b = await readBody(req);
      const cfg = loadConfig();
      const task = String(b.task || '').trim();
      if (!task) return send(res, 400, { error: '요청 내용을 적어 주세요.' });
      if (!cfg.agents[b.maker] || !cfg.agents[b.reviewer]) return send(res, 400, { error: '에이전트를 골라 주세요.' });
      const room = {
        id: crypto.randomUUID(), title: task.split('\n')[0].slice(0, 40), createdAt: new Date().toISOString(),
        maker: b.maker, reviewer: b.reviewer, maxRounds: Math.min(Math.max(Number(b.maxRounds) || 2, 1), 5),
        status: 'idle', final: '', working: null, messages: [],
      };
      rooms.set(room.id, room);
      addMessage(room, { role: 'user', text: task });
      runCycle(room);
      return send(res, 200, room);
    }
    const m = p.match(/^\/api\/rooms\/([\w-]+)(\/(events|message|stop|delete))?$/);
    if (m) {
      const room = rooms.get(m[1]);
      if (!room) return send(res, 404, { error: '방이 없습니다.' });
      const action = m[3];
      if (!action && req.method === 'GET') return send(res, 200, room);
      if (action === 'events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write(`data: ${JSON.stringify(room)}\n\n`);
        if (!listeners.has(room.id)) listeners.set(room.id, new Set());
        listeners.get(room.id).add(res);
        const ping = setInterval(() => res.write(': ping\n\n'), 20000);
        req.on('close', () => { clearInterval(ping); listeners.get(room.id).delete(res); });
        return;
      }
      if (action === 'message' && req.method === 'POST') {
        if (running.has(room.id)) return send(res, 409, { error: '아직 작업 중입니다.' });
        const b = await readBody(req);
        const text = String(b.text || '').trim();
        if (!text) return send(res, 400, { error: '내용을 적어 주세요.' });
        if (b.maker && loadConfig().agents[b.maker]) room.maker = b.maker;
        if (b.reviewer && loadConfig().agents[b.reviewer]) room.reviewer = b.reviewer;
        if (b.maxRounds) room.maxRounds = Math.min(Math.max(Number(b.maxRounds) || 2, 1), 5);
        addMessage(room, { role: 'user', text });
        runCycle(room);
        return send(res, 200, { ok: true });
      }
      if (action === 'stop' && req.method === 'POST') {
        const ac = running.get(room.id); if (ac) ac.abort();
        return send(res, 200, { ok: true });
      }
      if (action === 'delete' && req.method === 'POST') {
        const ac = running.get(room.id); if (ac) ac.abort();
        rooms.delete(room.id);
        try { fs.unlinkSync(roomFile(room.id)); } catch (_) {}
        return send(res, 200, { ok: true });
      }
    }
    if (req.method === 'GET' && !p.startsWith('/api/')) {
      const file = path.normalize(path.join(PUBLIC, p === '/' ? 'index.html' : p));
      if (!file.startsWith(PUBLIC)) return send(res, 403, 'forbidden', 'text/plain');
      return fs.readFile(file, (err, buf) => err ? send(res, 404, 'not found', 'text/plain')
        : send(res, 200, buf, MIME[path.extname(file)] || 'application/octet-stream'));
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    send(res, 500, { error: e.message });
  }
});

loadRooms();
server.listen(PORT, HOST, () => {
  console.log(`AI 팀룸이 켜졌습니다: http://${HOST}:${PORT}`);
  console.log('끄려면 이 창에서 Ctrl+C 를 누르세요.');
  if (process.env.OPEN_BROWSER === '1' && IS_WIN) spawn('cmd', ['/c', 'start', '', `http://${HOST}:${PORT}`], { windowsHide: true });
});
