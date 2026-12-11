'use strict';
const $ = s => document.querySelector(s);
const AV = { claude: 'C', codex: 'G', gemini: 'Ge', mock: '연', user: '나' };
const STATUS = { running: '작업 중', done: '완료', error: '오류', stopped: '중지됨', idle: '' };
let config = null, current = null, es = null;

async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
function esc(s) { return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
// 아주 작은 마크다운: 코드 블록과 인라인 코드, 굵게만 처리
function md(src) {
  const parts = src.split(/```[^\n]*\n?([\s\S]*?)```/g);
  return parts.map((p, i) => i % 2 ? `<pre><code>${esc(p.replace(/\n$/, ''))}</code></pre>`
    : esc(p).replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')).join('');
}
const label = id => (config && config.agents[id] ? config.agents[id].label : id);

async function loadConfig() {
  config = await api('/api/config');
  for (const sel of [$('#maker'), $('#reviewer')]) {
    const keep = sel.value;
    sel.innerHTML = Object.entries(config.agents).map(([id, a]) => `<option value="${id}">${esc(a.label)}</option>`).join('');
    if (keep) sel.value = keep;
  }
  if (!$('#maker').dataset.init) {
    $('#maker').value = 'claude'; $('#reviewer').value = 'codex'; $('#maker').dataset.init = 1;
  }
}

async function loadRooms() {
  const list = await api('/api/rooms');
  $('#roomList').innerHTML = list.map(r => `<li data-id="${r.id}" class="${current && current.id === r.id ? 'active' : ''}" title="${esc(r.title)}"><span class="dot ${r.status}"></span>${esc(r.title)}</li>`).join('');
}

function openRoom(id) {
  if (es) es.close();
  current = { id };
  es = new EventSource(`/api/rooms/${id}/events`);
  let lastStatus = null;
  es.onmessage = e => {
    const room = JSON.parse(e.data);
    const statusChanged = lastStatus !== room.status; lastStatus = room.status;
    renderRoom(room);
    if (statusChanged) loadRooms();
  };
  loadRooms();
}

function newRoom() {
  if (es) es.close(); es = null; current = null;
  $('#roomTitle').textContent = '새 작업방'; $('#roomStatus').textContent = ''; $('#roomStatus').className = 'badge';
  $('#feed').innerHTML = ''; $('#feed').append(welcomeEl.cloneNode(true));
  $('#working').hidden = true; $('#retryBar').hidden = true;
  for (const b of ['#copyFinal', '#saveFinal', '#deleteRoom']) $(b).hidden = true;
  $('#sendBtn').disabled = false;
  $('#input').placeholder = '예: 초등 5학년 분수 덧셈 학습지 문제 10개와 정답을 만들어 줘 (Ctrl+Enter로 보내기)';
  loadRooms(); $('#input').focus();
}

function renderRoom(room) {
  current = room;
  $('#roomTitle').textContent = room.title;
  $('#roomStatus').textContent = STATUS[room.status] || '';
  $('#roomStatus').className = 'badge ' + room.status;
  $('#maker').value = room.maker; $('#reviewer').value = room.reviewer; $('#rounds').value = room.maxRounds;
  const atBottom = $('#feed').scrollHeight - $('#feed').scrollTop - $('#feed').clientHeight < 80;
  $('#feed').innerHTML = room.messages.map(m => {
    if (m.role === 'system') return `<div class="sys ${m.error ? 'error' : ''}">${esc(m.text)}` +
      (m.detail ? `<details><summary>자세히 보기</summary><pre>${esc(m.detail)}</pre></details>` : '') + '</div>';
    const who = m.role === 'user' ? 'user' : m.agent;
    const name = m.role === 'user' ? '나' : label(m.agent);
    let tags = '';
    if (m.kind === 'make') tags = `<span class="tag">${m.round}회차 결과물</span>`;
    if (m.kind === 'review') tags = `<span class="tag">${m.round}회차 검토</span>` +
      (m.verdict === 'pass' ? '<span class="tag pass">통과</span>' : m.verdict === 'revise' ? '<span class="tag revise">수정 필요</span>' : '<span class="tag">판정 없음</span>');
    return `<div class="msg ${m.role}"><div class="avatar av-${who}">${AV[who] || '?'}</div><div class="bubble">
      <div class="meta"><b>${esc(name)}</b>${tags}<button data-copy="${m.id}" class="ghost">복사</button></div>
      <div class="text">${md(m.text)}</div></div></div>`;
  }).join('');
  if (atBottom || room.status === 'running') $('#feed').scrollTop = $('#feed').scrollHeight;
  const busy = room.status === 'running';
  $('#working').hidden = !busy;
  if (busy && room.working) $('#workingText').textContent = `${label(room.working.agent)}가 ${room.working.kind === 'make' ? '결과물을 만드는' : '검토하는'} 중입니다…`;
  $('#sendBtn').disabled = busy;
  $('#retryBar').hidden = busy || !room.resume;
  if (room.resume) $('#retryText').textContent = `${room.resume.round}회차 ${room.resume.stage === 'make' ? '결과물 만들기' : '검토'} 단계에서 멈췄습니다. 아래에서 AI를 바꾼 뒤 눌러도 됩니다.`;
  $('#copyFinal').hidden = $('#saveFinal').hidden = !room.final;
  $('#deleteRoom').hidden = false;
  $('#input').placeholder = '더 고칠 점이나 이어서 할 일을 적으면 같은 팀이 이어서 작업합니다 (Ctrl+Enter)';
}

async function send(e) {
  e.preventDefault();
  const text = $('#input').value.trim();
  if (!text) return;
  const body = { maker: $('#maker').value, reviewer: $('#reviewer').value, maxRounds: Number($('#rounds').value) };
  if (body.maker === body.reviewer && body.maker !== 'mock' && !confirm('만드는 AI와 검토하는 AI가 같습니다. 그대로 진행할까요?')) return;
  $('#sendBtn').disabled = true;
  try {
    if (current && current.messages) {
      await api(`/api/rooms/${current.id}/message`, { ...body, text });
    } else {
      const room = await api('/api/rooms', { ...body, task: text });
      openRoom(room.id);
    }
    $('#input').value = '';
  } catch (err) { alert(err.message); $('#sendBtn').disabled = false; }
}

function copy(text) { navigator.clipboard.writeText(text).catch(() => prompt('복사하세요', text)); }

// ---------------- 설정
async function openSettings() {
  await loadConfig();
  $('#workDir').value = config.workDir || '';
  $('#agentRows').innerHTML = Object.entries(config.agents).filter(([id]) => id !== 'mock').map(([id, a]) => `
    <div class="agentRow" data-id="${id}">
      <span class="name">${esc(a.label)}</span><span class="status" data-status="${id}"></span>
      <span>방식</span><select data-f="mode"><option value="cli">CLI (설치된 명령 사용)</option><option value="api">API 키</option></select>
      <span>CLI 모델</span><input data-f="model" list="models-${id}" placeholder="${config.cliDefaults[id] ? '비우면 ' + config.cliDefaults[id] : '비우면 CLI 기본 모델'}" value="${esc(a.model || '')}">
      <datalist id="models-${id}">${(config.suggestions[id] || []).map(x => `<option value="${x}">`).join('')}</datalist>
      <span>API 모델</span><input data-f="apiModel" list="models-${id}" value="${esc(a.apiModel || '')}">
      <span>API 키</span><input data-f="apiKey" type="password" placeholder="${a.hasKey ? '저장됨 (바꾸려면 새로 입력)' : '없음'}">
    </div>`).join('');
  for (const [id, a] of Object.entries(config.agents)) {
    const sel = document.querySelector(`.agentRow[data-id="${id}"] [data-f="mode"]`); if (sel) sel.value = a.mode;
  }
  $('#settings').showModal();
}
async function saveSettings() {
  const agents = {};
  for (const row of document.querySelectorAll('.agentRow')) {
    const a = {}; for (const f of row.querySelectorAll('[data-f]')) a[f.dataset.f] = f.value;
    agents[row.dataset.id] = a;
  }
  await api('/api/config', { workDir: $('#workDir').value, agents });
  await loadConfig();
}
async function checkCli() {
  for (const el of document.querySelectorAll('[data-status]')) el.textContent = '확인 중…';
  const r = await api('/api/check');
  for (const [id, v] of Object.entries(r)) {
    const el = document.querySelector(`[data-status="${id}"]`);
    if (el) el.textContent = v.ok ? `설치됨 ${v.version || ''}` : '찾을 수 없음 (설치 또는 PATH 확인)';
  }
}

// ---------------- 이벤트 연결
const welcomeEl = $('#welcome').cloneNode(true);
$('#composer').addEventListener('submit', send);
$('#input').addEventListener('keydown', e => { if (e.key === 'Enter' && e.ctrlKey) send(e); });
$('#newRoom').onclick = newRoom;
$('#roomList').onclick = e => { const li = e.target.closest('li'); if (li) openRoom(li.dataset.id); };
$('#retryBtn').onclick = async () => {
  if (!current) return;
  try { await api(`/api/rooms/${current.id}/retry`, { maker: $('#maker').value, reviewer: $('#reviewer').value, maxRounds: Number($('#rounds').value) }); }
  catch (err) { alert(err.message); }
};
$('#stopBtn').onclick = () => current && api(`/api/rooms/${current.id}/stop`, {});
$('#copyFinal').onclick = () => current && copy(current.final);
$('#saveFinal').onclick = () => {
  if (!current) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([current.final], { type: 'text/markdown' }));
  a.download = (current.title.replace(/[\\/:*?"<>|]/g, '').trim() || '결과물') + '.md'; a.click();
};
$('#deleteRoom').onclick = async () => {
  if (!current || !confirm('이 작업방을 지울까요?')) return;
  await api(`/api/rooms/${current.id}/delete`, {}); newRoom();
};
$('#feed').onclick = e => {
  const id = e.target.dataset && e.target.dataset.copy;
  if (id && current && current.messages) copy((current.messages.find(m => m.id === id) || {}).text || '');
};
$('#openSettings').onclick = openSettings;
$('#checkCli').onclick = checkCli;
$('#settingsForm').addEventListener('submit', async e => {
  if (e.submitter && e.submitter.value === 'save') { e.preventDefault(); await saveSettings(); $('#settings').close(); }
});

loadConfig().then(loadRooms);
