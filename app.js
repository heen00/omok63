// 63기 오목 리그 — app.js (ES 모듈, 빌드 도구 없음)
// 구성: [계정 유틸] → [AI 대전(기존 코드)] → [계정(Firebase)] → [시작]
import { firebaseConfig } from './firebase-config.js';

const FB_VERSION = '10.12.2';
const FB_CDN = `https://www.gstatic.com/firebasejs/${FB_VERSION}`;
const EMAIL_DOMAIN = 'omok63.app';

// =====================================================================
// 계정 유틸: 아이디 정규화 · 검증 · 가짜 이메일(base32)
// =====================================================================

/** 화면 표시용 아이디: 앞뒤 공백 제거 + NFC 정규화 (대소문자는 입력 그대로) */
function displayId(raw) {
  return String(raw ?? '').trim().normalize('NFC');
}
/** 문서 키/이메일용 아이디: 표시용 아이디를 영문 소문자로 */
function idKey(raw) {
  return displayId(raw).toLowerCase();
}

const ID_CHARS = /^[가-힣a-zA-Z0-9]+$/;
/** 아이디 형식 검사. 문제가 있으면 한국어 메시지, 없으면 '' */
function validateId(display) {
  if (!display) return '아이디를 입력해 주세요.';
  const len = [...display].length;
  if (len < 2) return '아이디는 2자 이상이어야 해요.';
  if (len > 12) return '아이디는 12자 이하로 만들어 주세요.';
  if (!ID_CHARS.test(display)) return '아이디에는 한글·영문·숫자만 쓸 수 있어요. (공백·특수문자·자음/모음만 있는 글자 불가)';
  return '';
}

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
/** RFC 4648 base32, 소문자, '=' 패딩 없음 */
function base32Encode(bytes) {
  let out = '', bits = 0, buf = 0;
  for (const b of bytes) {
    buf = (buf << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(buf >>> (bits - 5)) & 31];
      bits -= 5;
    }
    buf &= (1 << bits) - 1; // 남은 비트만 보관(오버플로 방지)
  }
  if (bits > 0) out += B32[(buf << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  const bytes = [];
  let bits = 0, buf = 0;
  for (const ch of str) {
    const v = B32.indexOf(ch);
    if (v < 0) return null;
    buf = (buf << 5) | v;
    bits += 5;
    if (bits >= 8) {
      bytes.push((buf >>> (bits - 8)) & 255);
      bits -= 8;
      buf &= (1 << bits) - 1;
    }
  }
  return new Uint8Array(bytes);
}
/** 정규화된 키 → 가짜 이메일. 한글 12자(36바이트)도 58자라 이메일 길이 한도(64자) 안 */
function emailForKey(key) {
  return base32Encode(new TextEncoder().encode(key)) + '@' + EMAIL_DOMAIN;
}
/** 가짜 이메일 → 정규화된 키 (가입 도중 끊긴 계정 복구용) */
function keyFromEmail(email) {
  const m = /^([a-z2-7]+)@/.exec(email || '');
  if (!m) return null;
  const bytes = base32Decode(m[1]);
  if (!bytes) return null;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return null; }
}

/** Firebase 오류 → 한국어 문구 */
function koError(e) {
  const code = (e && e.code) || '';
  const msg = {
    'username-taken': '이미 사용 중인 아이디예요. 다른 아이디를 골라 주세요.',
    'auth/email-already-in-use': '이미 사용 중인 아이디예요. 다른 아이디를 골라 주세요.',
    'auth/invalid-credential': '아이디 또는 비밀번호가 맞지 않아요.',
    'auth/invalid-login-credentials': '아이디 또는 비밀번호가 맞지 않아요.',
    'auth/wrong-password': '아이디 또는 비밀번호가 맞지 않아요.',
    'auth/user-not-found': '아이디 또는 비밀번호가 맞지 않아요.',
    'auth/weak-password': '비밀번호는 6자 이상이어야 해요.',
    'auth/missing-password': '비밀번호를 입력해 주세요.',
    'auth/invalid-email': '아이디 형식이 올바르지 않아요.',
    'auth/user-disabled': '사용이 중지된 계정이에요.',
    'auth/too-many-requests': '시도가 너무 많아요. 잠시 후 다시 해 주세요.',
    'auth/network-request-failed': '인터넷 연결을 확인해 주세요.',
    'auth/operation-not-allowed': 'Firebase 콘솔에서 "이메일/비밀번호" 로그인을 사용 설정해야 해요. (README 참고)',
    'permission-denied': '서버 권한 오류예요. firestore.rules가 게시됐는지 확인해 주세요.',
    'unavailable': '서버에 연결할 수 없어요. 잠시 후 다시 해 주세요.',
  }[code];
  if (msg) return msg;
  if (code.startsWith('auth/api-key') || code === 'auth/invalid-api-key') return 'firebase-config.js 설정값을 확인해 주세요.';
  if (e && e.userMessage) return e.userMessage;
  console.error(e);
  return '알 수 없는 오류가 생겼어요. 잠시 후 다시 해 주세요.' + (code ? ` (${code})` : '');
}
function userError(message) { const e = new Error(message); e.userMessage = message; return e; }
function codeError(code) { const e = new Error(code); e.code = code; return e; }

function isConfigured(cfg) {
  return !!(cfg && cfg.apiKey && cfg.projectId && !/^YOUR_/.test(cfg.apiKey) && !/^YOUR_/.test(cfg.projectId));
}

// =====================================================================
// AI 대전 (기존 코드)
// =====================================================================

// ---------- 상수 ----------
const N = 15;
const EMPTY = 0, BLACK = 1, WHITE = 2;
const LEVELS = {
  easy:   { label: '쉬움',   win: 10 },
  normal: { label: '보통',   win: 25 },
  hard:   { label: '어려움', win: 50 },
};
const DRAW_POINTS = 5;
const STORE_KEY = 'omok63_v1';
const DIRS = [[0, 1], [1, 0], [1, 1], [1, -1]];

// ---------- 저장소 (AI 대전 기록 · 4단계에서 서버로 옮길 예정) ----------
function loadDB() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const db = JSON.parse(raw);
      if (db && typeof db === 'object' && db.players) return db;
    }
  } catch (e) { /* 저장소 사용 불가 */ }
  return { players: {}, lastName: '' };
}
let db = loadDB();
let memoryOnly = false;
function saveDB() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(db)); }
  catch (e) { memoryOnly = true; }
}
function getPlayer(name) {
  if (!db.players[name]) {
    db.players[name] = {
      wins: 0, losses: 0, draws: 0, points: 0,
      byLevel: { easy: [0, 0, 0], normal: [0, 0, 0], hard: [0, 0, 0] },
      history: [], created: Date.now(), last: Date.now(),
    };
  }
  return db.players[name];
}
function games(p) { return p.wins + p.losses + p.draws; }
function rate(p) { const g = games(p); return g ? p.wins / g : 0; }
function fmtRate(p) { return games(p) ? (rate(p) * 100).toFixed(1) + '%' : '-'; }

// ---------- DOM ----------
const $ = (id) => document.getElementById(id);
const views = {
  auth: $('viewAuth'), setup: $('viewSetup'), game: $('viewGame'), rank: $('viewRank'),
  wait: $('viewWait'), room: $('viewRoom'), profile: $('viewProfile'), admin: $('viewAdmin'),
};
const canvas = $('board');
const ctx = canvas.getContext('2d');

// ---------- 상태 ----------
const state = {
  name: '',
  level: 'normal',
  myColor: BLACK,
  board: null,
  turn: BLACK,
  moves: [],
  over: false,
  winLine: null,
  preview: null,   // 모바일: 첫 탭 미리보기
  hover: null,     // PC: 마우스 미리보기
  aiBusy: false,
  inGame: false,
  sound: true,
  online: null,    // 온라인 대국 중이면 { gameId, myChar, oppUid, ... }
  sending: false,  // 온라인: 내 착수를 서버에 보내는 중
};
let sortBy = 'points';
let currentView = null;

// ---------- 화면 전환 ----------
function show(view) {
  currentView = view;
  Object.entries(views).forEach(([k, el]) => el.classList.toggle('hidden', k !== view));
  $('tabPlay').classList.toggle('on', view !== 'rank' && view !== 'profile' && view !== 'admin');
  $('tabRank').classList.toggle('on', view === 'rank');
  $('tabProfile').classList.toggle('on', view === 'profile');
  $('tabAdmin').classList.toggle('on', view === 'admin');
  if (view === 'rank') renderRanking();
  if (view === 'profile') renderProfile();
  if (view === 'admin') renderAdmin();
  if (view === 'game') resizeBoard();
  if (view === 'setup') { renderNameChips(); updateMyStats(); }
  // 열린 방 목록은 로비가 보일 때만 구독(읽기 횟수 절약)
  if (view === 'setup' && acct.profile) startRoomList(); else stopRoomList();
}
/** '대국' 탭: 온라인 대기/대국 중이면 그 화면으로 돌아감 */
function playView() {
  if (online.mode === 'queue') return 'wait';
  if (online.mode === 'room') return 'room';
  if (online.mode === 'game') return 'game';
  return state.inGame ? 'game' : 'setup';
}
$('tabPlay').onclick = () => show(playView());
$('tabRank').onclick = () => show('rank');
$('tabProfile').onclick = () => show('profile');
$('tabAdmin').onclick = () => show('admin');

// ---------- 설정 화면 ----------
const nameInput = $('nameInput');
function cleanName(s) { return s.replace(/\s+/g, ' ').trim().slice(0, 12); }
/** 지금 대국할 이름: 로그인했으면 계정 아이디, 아니면 입력한 이름 */
function currentName() {
  return acct.profile ? acct.profile.name : cleanName(nameInput.value);
}
function renderNameChips() {
  const names = Object.entries(db.players)
    .sort((a, b) => (b[1].last || 0) - (a[1].last || 0))
    .slice(0, 8).map(([n]) => n);
  const box = $('nameChips');
  box.innerHTML = '';
  names.forEach((n) => {
    const b = document.createElement('button');
    b.className = 'chip';
    b.textContent = n;
    b.onclick = () => { nameInput.value = n; updateMyStats(); };
    box.appendChild(b);
  });
}
/** 로그인 사용자의 AI 대전 합계 (서버 기록) */
function aiTotals(profile) {
  const ai = profile.ai || {};
  const t = { wins: 0, losses: 0, draws: 0, points: profile.aiPoints || 0 };
  for (const lv of Object.keys(LEVELS)) {
    const r = ai[lv] || {};
    t.wins += r.w || 0; t.losses += r.l || 0; t.draws += r.d || 0;
  }
  return t;
}
function updateMyStats() {
  const n = currentName();
  $('nameErr').textContent = '';
  const p = acct.profile ? aiTotals(acct.profile) : (n && db.players[n]);
  if (!p) { $('myStatsBox').classList.add('hidden'); return; }
  $('myStatsBox').classList.remove('hidden');
  $('msGames').textContent = games(p);
  $('msRecord').textContent = `${p.wins}-${p.losses}-${p.draws}`;
  $('msRate').textContent = fmtRate(p);
  $('msPoints').textContent = p.points;
}
nameInput.addEventListener('input', updateMyStats);
nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') startGame(); });

function bindSeg(id, attr, onPick) {
  const seg = $(id);
  seg.querySelectorAll('button').forEach((b) => {
    b.onclick = (e) => {
      e.preventDefault();
      seg.querySelectorAll('button').forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
      onPick(b.dataset[attr]);
    };
  });
}
bindSeg('levelSeg', 'level', (v) => { state.level = v; });
bindSeg('colorSeg', 'color', (v) => { state.myColor = Number(v); });
bindSeg('sortSeg', 'sort', (v) => { sortBy = v; renderRanking(); });

$('startBtn').onclick = startGame;

// ---------- 게임 로직 ----------
function newBoard() { return Array.from({ length: N }, () => new Array(N).fill(EMPTY)); }
const other = (c) => (c === BLACK ? WHITE : BLACK);
const inside = (r, c) => r >= 0 && r < N && c >= 0 && c < N;

function findWin(board, r, c) {
  const color = board[r][c];
  if (!color) return null;
  for (const [dr, dc] of DIRS) {
    const line = [[r, c]];
    for (const s of [1, -1]) {
      let rr = r + dr * s, cc = c + dc * s;
      while (inside(rr, cc) && board[rr][cc] === color) {
        line.push([rr, cc]);
        rr += dr * s; cc += dc * s;
      }
    }
    if (line.length >= 5) return line;
  }
  return null;
}

/** 대국 화면을 AI 모드/온라인 모드에 맞게 전환 */
function setGameChrome(isOnline) {
  ['clock', 'emojiBar'].forEach((id) => $(id).classList.toggle('hidden', !isOnline));
  ['claimBtn', 'lobbyBtn', 'rematchBtn', 'againBtn'].forEach((id) => $(id).classList.add('hidden'));
  $('resignBtn').classList.remove('hidden');
}

function startGame() {
  if (online.mode) return; // 온라인 대기·대국 중에는 AI 대전 시작 불가
  const n = currentName();
  if (!n) { $('nameErr').textContent = '이름을 입력해 주세요.'; nameInput.focus(); return; }
  state.online = null;
  state.sending = false;
  setGameChrome(false);
  $('oppName').textContent = 'AI';
  state.name = n;
  if (!acct.profile) { getPlayer(n).last = Date.now(); db.lastName = n; saveDB(); }

  state.board = newBoard();
  state.turn = BLACK;
  state.moves = [];
  state.over = false;
  state.winLine = null;
  state.preview = null;
  state.hover = null;
  state.aiBusy = false;
  state.inGame = true;

  $('meName').textContent = n;
  $('meStone').className = 'stone ' + (state.myColor === BLACK ? 'b' : 'w');
  $('aiStone').className = 'stone ' + (state.myColor === BLACK ? 'w' : 'b');
  $('vsLabel').textContent = 'VS AI · ' + LEVELS[state.level].label;
  $('resignBtn').classList.remove('hidden');
  $('againBtn').classList.add('hidden');
  show('game');
  updateStatus();
  draw();
  if (state.myColor !== BLACK) aiTurn();
}

function place(r, c) {
  state.board[r][c] = state.turn;
  state.moves.push([r, c, state.turn]);
  playSound(state.turn);
  const line = findWin(state.board, r, c);
  if (line) {
    state.winLine = line;
    finish(state.turn === state.myColor ? 'win' : 'loss');
  } else if (state.moves.length >= N * N) {
    finish('draw');
  } else {
    state.turn = other(state.turn);
  }
  state.preview = null;
  updateStatus();
  draw();
}

function updateStatus() {
  const st = $('status');
  st.classList.remove('thinking');
  const myTurn = state.turn === state.myColor;
  $('whoMe').classList.toggle('turn', !state.over && myTurn);
  $('whoAi').classList.toggle('turn', !state.over && !myTurn);
  $('moveMeta').textContent = '수: ' + state.moves.length;
  if (state.over) { st.textContent = '대국 종료'; return; }
  if (state.online) {
    if (state.sending) st.textContent = '착수 중…';
    else if (myTurn) st.textContent = isTouch ? '내 차례예요 · 같은 자리를 한 번 더 탭하면 착수' : '내 차례예요';
    else { st.textContent = '상대 차례예요…'; st.classList.add('thinking'); }
    return;
  }
  if (myTurn) {
    st.textContent = isTouch ? '내 차례예요 · 같은 자리를 한 번 더 탭하면 착수' : '내 차례예요';
  } else {
    st.textContent = 'AI가 생각 중…';
    st.classList.add('thinking');
  }
}

function finish(result) {
  state.over = true;
  state.inGame = false;
  const lv = state.level;
  const gained = result === 'win' ? LEVELS[lv].win : result === 'draw' ? DRAW_POINTS : 0;
  let p, rank = 0;
  if (acct.profile) {
    // 로그인: 서버(users/{uid}.ai, aiPoints)에 저장
    saveAiResultToServer(lv, result, gained);
    p = aiTotals(acct.profile);
  } else {
    // 게스트: 기존처럼 이 브라우저에만 저장
    p = getPlayer(state.name);
    if (result === 'win') { p.wins++; p.byLevel[lv][0]++; }
    else if (result === 'loss') { p.losses++; p.byLevel[lv][1]++; }
    else { p.draws++; p.byLevel[lv][2]++; }
    p.points += gained;
    p.last = Date.now();
    p.history.unshift({ t: Date.now(), level: lv, result, moves: state.moves.length, color: state.myColor });
    p.history = p.history.slice(0, 20);
    saveDB();
    rank = currentRank(state.name);
  }

  $('resignBtn').classList.add('hidden');
  $('againBtn').classList.remove('hidden');

  const sub = `${p.wins}승 ${p.losses}패 ${p.draws}무 · 승률 ${fmtRate(p)} · 승점 ${p.points}점${rank ? ` (현재 ${rank}위)` : ''}`;
  const texts = {
    win:  ['🎉', '승리!', `AI(${LEVELS[lv].label})를 이겼어요. +${gained}점`],
    loss: ['😵', '패배…', '의견서 쓰고 다시 도전! 💪'],
    draw: ['🤝', '무승부', `판이 가득 찼어요. +${gained}점`],
    resign: ['🏳️', '기권', '이번 판은 기권패로 기록됐어요.'],
  };
  const key = state.resigned ? 'resign' : result;
  state.resigned = false;
  setTimeout(() => {
    openModal(texts[key][0], texts[key][1], `${texts[key][2]}<br><b>${escapeHtml(state.name)}</b> · ${sub}`, [
      { label: '랭킹 보기', ghost: true, fn: () => { closeModal(); show('rank'); } },
      { label: '한 판 더', fn: () => { closeModal(); startGame(); } },
    ]);
  }, key === 'win' || key === 'loss' ? 650 : 120);
}

$('resignBtn').onclick = () => {
  if (state.over) return;
  if (state.online) { confirmOnlineResign(); return; }
  openModal('🏳️', '기권할까요?', '기권하면 패배로 기록돼요.', [
    { label: '계속 두기', ghost: true, fn: closeModal },
    { label: '기권', fn: () => { closeModal(); state.resigned = true; state.aiBusy = false; finish('loss'); updateStatus(); draw(); } },
  ]);
};
$('againBtn').onclick = () => show('setup');

// ---------- AI ----------
// 놓을 자리(center) 기준으로 한 줄(9칸)을 문자열로: X=내 돌, O=상대 돌/벽, _=빈칸
function lineString(board, r, c, dr, dc, color) {
  let s = '';
  for (let k = -4; k <= 4; k++) {
    if (k === 0) { s += 'X'; continue; }
    const rr = r + k * dr, cc = c + k * dc;
    if (!inside(rr, cc)) s += 'O';
    else {
      const v = board[rr][cc];
      s += v === EMPTY ? '_' : (v === color ? 'X' : 'O');
    }
  }
  return s;
}
const PATTERNS = [
  [/XXXXX/g, 1000000],                                   // 오목
  [/_XXXX_/g, 100000],                                   // 열린 4
  [/XXXX_|_XXXX|XXX_X|X_XXX|XX_XX/g, 12000],             // 막힌 4 / 띈 4
  [/_XXX__|__XXX_|_XX_X_|_X_XX_/g, 6000],                // 열린 3
  [/_XXX_/g, 2500],                                      // 양쪽 한 칸 여유 3
  [/XXX__|__XXX|XX_X_|_X_XX|X_XX_|_XX_X|X__XX|XX__X|X_X_X/g, 400], // 막힌 3
  [/__XX__|_X_X__|__X_X_|_X__X_/g, 250],                 // 열린 2
  [/XX___|___XX|_XX__|__XX_|X_X__|__X_X|X__X_|_X__X/g, 40], // 2
  [/X____|____X|_X___|___X_|__X__/g, 5],                 // 1
];
function covers(s, re) {
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(s)) !== null) {
    if (m.index <= 4 && m.index + m[0].length > 4) return true;
    re.lastIndex = m.index + 1;
  }
  return false;
}
function scoreDir(board, r, c, dr, dc, color) {
  const s = lineString(board, r, c, dr, dc, color);
  for (const [re, sc] of PATTERNS) if (covers(s, re)) return sc;
  return 0;
}
// 이 자리에 color 돌을 두면 얼마나 좋은지
function scoreCell(board, r, c, color) {
  let total = 0, threats = 0;
  for (const [dr, dc] of DIRS) {
    const sc = scoreDir(board, r, c, dr, dc, color);
    total += sc;
    if (sc >= 6000) threats++;
  }
  if (threats >= 2 && total < 1000000) total += 60000; // 쌍삼·사삼 같은 이중 위협
  return total;
}
function candidates(board) {
  const list = [];
  let any = false;
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    if (board[r][c] !== EMPTY) { any = true; continue; }
    let near = false;
    for (let dr = -2; dr <= 2 && !near; dr++) for (let dc = -2; dc <= 2; dc++) {
      const rr = r + dr, cc = c + dc;
      if (inside(rr, cc) && board[rr][cc] !== EMPTY) { near = true; break; }
    }
    if (near) list.push([r, c]);
  }
  if (!any) return [[7, 7]];
  return list;
}
function rankMoves(board, color, defW) {
  const opp = other(color);
  const out = [];
  for (const [r, c] of candidates(board)) {
    const atk = scoreCell(board, r, c, color);
    const def = scoreCell(board, r, c, opp);
    let v;
    if (atk >= 1000000) v = 1e12;          // 바로 이김
    else if (def >= 1000000) v = 1e11;     // 상대 오목 막기
    else if (atk >= 100000) v = 1e10 + atk; // 열린 4 / 이중 위협 만들기
    else if (def >= 100000) v = 1e9 + def;  // 상대 열린 4·이중 위협 막기
    else v = atk + def * defW;
    // 가운데 쪽 약간 선호
    v += (7 - Math.max(Math.abs(r - 7), Math.abs(c - 7))) * 0.5;
    out.push({ r, c, v, atk, def });
  }
  out.sort((a, b) => b.v - a.v);
  return out;
}
function bestThreat(board, color) {
  let best = 0;
  for (const [r, c] of candidates(board)) {
    const s = scoreCell(board, r, c, color);
    if (s > best) best = s;
  }
  return best;
}
function chooseMove(board, aiColor, level) {
  if (level === 'easy') {
    const ranked = rankMoves(board, aiColor, 0.55);
    if (ranked[0].v >= 1e12 && Math.random() < 0.85) return ranked[0];
    if (ranked[0].v >= 1e11 && Math.random() < 0.7) return ranked[0];
    const pool = ranked.slice(0, Math.min(6, ranked.length));
    return pool[Math.floor(Math.random() * pool.length)];
  }
  if (level === 'normal') {
    const ranked = rankMoves(board, aiColor, 0.9);
    const top = ranked[0].v;
    const near = ranked.filter((m) => m.v >= top * 0.93).slice(0, 3);
    return near[Math.floor(Math.random() * near.length)];
  }
  // hard: 상위 후보 몇 개를 두어 보고, 상대의 최선 응수까지 고려
  const ranked = rankMoves(board, aiColor, 1.05);
  if (ranked[0].v >= 1e11) return ranked[0];
  const opp = other(aiColor);
  let best = null, bestVal = -Infinity;
  for (const m of ranked.slice(0, 10)) {
    board[m.r][m.c] = aiColor;
    const oppThreat = bestThreat(board, opp);
    const myNext = bestThreat(board, aiColor);
    board[m.r][m.c] = EMPTY;
    let val = m.v - oppThreat * 0.9 + myNext * 0.35;
    if (oppThreat >= 1000000) val -= 1e12; // 상대 즉시 승리 허용 금지
    if (val > bestVal) { bestVal = val; best = m; }
  }
  return best || ranked[0];
}

function aiTurn() {
  if (state.over) return;
  state.aiBusy = true;
  updateStatus();
  const startedFor = state.moves.length;
  setTimeout(() => {
    if (state.over || !state.aiBusy || state.moves.length !== startedFor) return;
    const aiColor = other(state.myColor);
    const m = chooseMove(state.board, aiColor, state.level);
    state.aiBusy = false;
    place(m.r, m.c);
  }, 350 + Math.random() * 250);
}

// ---------- 입력 ----------
const isTouch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
function cellFromEvent(e) {
  const rect = canvas.getBoundingClientRect();
  const x = (e.clientX - rect.left) * (geom.size / rect.width);
  const y = (e.clientY - rect.top) * (geom.size / rect.height);
  const c = Math.round((x - geom.margin) / geom.cell);
  const r = Math.round((y - geom.margin) / geom.cell);
  if (!inside(r, c)) return null;
  const dx = x - (geom.margin + c * geom.cell), dy = y - (geom.margin + r * geom.cell);
  if (Math.hypot(dx, dy) > geom.cell * 0.55) return null;
  return [r, c];
}
canvas.addEventListener('pointerdown', (e) => {
  if (state.over || state.aiBusy || state.sending || state.turn !== state.myColor) return;
  if (state.online && onlineTimeLeft() <= 0) return; // 시간 초과 후에는 착수 불가
  const cell = cellFromEvent(e);
  if (!cell) return;
  const [r, c] = cell;
  if (state.board[r][c] !== EMPTY) return;
  if (e.pointerType === 'touch') {
    // 손가락으로는 실수하기 쉬우니: 첫 탭은 미리보기, 같은 자리 한 번 더 탭하면 착수
    if (!state.preview || state.preview[0] !== r || state.preview[1] !== c) {
      state.preview = [r, c];
      draw();
      return;
    }
  }
  if (state.online) { submitOnlineMove(r, c); return; }
  place(r, c);
  if (!state.over) aiTurn();
});
canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch') return;
  const cell = cellFromEvent(e);
  const h = cell && state.board && state.board[cell[0]][cell[1]] === EMPTY ? cell : null;
  if (JSON.stringify(h) !== JSON.stringify(state.hover)) { state.hover = h; draw(); }
});
canvas.addEventListener('pointerleave', () => { if (state.hover) { state.hover = null; draw(); } });

// ---------- 그리기 ----------
const geom = { size: 560, cell: 0, margin: 0 };
function resizeBoard() {
  const cssW = canvas.getBoundingClientRect().width || 560;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssW * dpr);
  geom.size = canvas.width;
  geom.cell = geom.size / (N - 1 + 1.6);
  geom.margin = geom.cell * 0.8;
  draw();
}
window.addEventListener('resize', () => { if (!views.game.classList.contains('hidden')) resizeBoard(); });

function drawStone(x, y, color, alpha) {
  const rad = geom.cell * 0.45;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.arc(x + rad * 0.06, y + rad * 0.1, rad, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0,0,0,.25)';
  if (alpha === 1) ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, rad, 0, Math.PI * 2);
  const g = ctx.createRadialGradient(x - rad * 0.35, y - rad * 0.35, rad * 0.1, x, y, rad);
  if (color === BLACK) { g.addColorStop(0, '#6a6a6a'); g.addColorStop(0.55, '#1b1b1b'); g.addColorStop(1, '#000'); }
  else { g.addColorStop(0, '#ffffff'); g.addColorStop(0.7, '#e9e9e9'); g.addColorStop(1, '#c9c9c9'); }
  ctx.fillStyle = g;
  ctx.fill();
  ctx.restore();
}
function draw() {
  if (!state.board) return;
  const { size, cell, margin } = geom;
  // 판
  const wood = ctx.createLinearGradient(0, 0, size, size);
  wood.addColorStop(0, '#e9be76'); wood.addColorStop(1, '#d9a75a');
  ctx.fillStyle = wood;
  ctx.fillRect(0, 0, size, size);
  // 선
  ctx.strokeStyle = 'rgba(60,35,10,.75)';
  ctx.lineWidth = Math.max(1, size / 560);
  ctx.beginPath();
  for (let i = 0; i < N; i++) {
    const p = margin + i * cell;
    ctx.moveTo(margin, p); ctx.lineTo(margin + (N - 1) * cell, p);
    ctx.moveTo(p, margin); ctx.lineTo(p, margin + (N - 1) * cell);
  }
  ctx.stroke();
  // 화점
  ctx.fillStyle = 'rgba(60,35,10,.85)';
  for (const [r, c] of [[3, 3], [3, 11], [7, 7], [11, 3], [11, 11]]) {
    ctx.beginPath();
    ctx.arc(margin + c * cell, margin + r * cell, cell * 0.12, 0, Math.PI * 2);
    ctx.fill();
  }
  // 돌
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    if (state.board[r][c]) drawStone(margin + c * cell, margin + r * cell, state.board[r][c], 1);
  }
  // 미리보기
  const pv = state.preview || state.hover;
  if (pv && !state.over && state.turn === state.myColor && !state.aiBusy && !state.sending) {
    drawStone(margin + pv[1] * cell, margin + pv[0] * cell, state.myColor, state.preview ? 0.6 : 0.4);
    if (state.preview) {
      ctx.strokeStyle = '#b5532c';
      ctx.lineWidth = Math.max(2, size / 280);
      ctx.beginPath();
      ctx.arc(margin + pv[1] * cell, margin + pv[0] * cell, cell * 0.5, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  // 마지막 수 표시
  const last = state.moves[state.moves.length - 1];
  if (last) {
    ctx.fillStyle = '#e2442f';
    ctx.beginPath();
    ctx.arc(margin + last[1] * cell, margin + last[0] * cell, cell * 0.12, 0, Math.PI * 2);
    ctx.fill();
  }
  // 승리 줄
  if (state.winLine) {
    ctx.strokeStyle = '#e2442f';
    ctx.lineWidth = Math.max(2, size / 220);
    for (const [r, c] of state.winLine) {
      ctx.beginPath();
      ctx.arc(margin + c * cell, margin + r * cell, cell * 0.47, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
}

// ---------- 소리 ----------
let audioCtx = null;
function playSound(color) {
  if (!state.sound) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.type = 'triangle';
    o.frequency.value = color === BLACK ? 520 : 660;
    g.gain.setValueAtTime(0.18, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.12);
    o.connect(g); g.connect(audioCtx.destination);
    o.start(); o.stop(audioCtx.currentTime + 0.13);
  } catch (e) { /* 소리 없이 진행 */ }
}
$('soundBtn').onclick = () => {
  state.sound = !state.sound;
  $('soundBtn').textContent = state.sound ? '🔊 소리 켬' : '🔇 소리 끔';
};

// ---------- 랭킹 ----------
function sortedPlayers(mode) {
  let list = Object.entries(db.players).filter(([, p]) => games(p) > 0);
  if (mode === 'rate') {
    list = list.filter(([, p]) => games(p) >= 3);
    list.sort((a, b) => rate(b[1]) - rate(a[1]) || b[1].points - a[1].points || games(b[1]) - games(a[1]));
  } else {
    list.sort((a, b) => b[1].points - a[1].points || rate(b[1]) - rate(a[1]) || b[1].wins - a[1].wins);
  }
  return list;
}
function currentRank(name) {
  const i = sortedPlayers('points').findIndex(([n]) => n === name);
  return i >= 0 ? i + 1 : 0;
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function renderRanking() {
  const server = !!acct.profile;
  $('srvRankCard').classList.toggle('hidden', !server);
  $('localRankBox').classList.toggle('hidden', server);
  if (server) renderServerRanking(); else renderLocalRanking();
}
function renderLocalRanking() {
  const list = sortedPlayers(sortBy);
  const me = acct.profile ? acct.profile.name : (state.name || db.lastName);
  const box = $('rankTable');
  if (!list.length) {
    box.innerHTML = `<div class="empty">${sortBy === 'rate' ? '3판 이상 둔 사람이 아직 없어요.' : '아직 기록이 없어요. 첫 승리의 주인공이 되어 보세요!'}</div>`;
  } else {
    const medals = ['🥇', '🥈', '🥉'];
    box.innerHTML = `<table>
      <thead><tr><th>#</th><th>이름</th><th>승점</th><th>승-패-무</th><th>승률</th></tr></thead>
      <tbody>${list.map(([n, p], i) => `
        <tr class="${n === me ? 'me' : ''}">
          <td>${i < 3 ? `<span class="medal">${medals[i]}</span>` : i + 1}</td>
          <td title="${escapeHtml(n)}">${escapeHtml(n)}</td>
          <td>${p.points}</td>
          <td>${p.wins}-${p.losses}-${p.draws}</td>
          <td>${fmtRate(p)}</td>
        </tr>`).join('')}
      </tbody></table>`;
  }
  $('rankHint').textContent = memoryOnly
    ? '⚠️ 이 브라우저에서는 저장이 막혀 있어 새로고침하면 기록이 사라져요.'
    : '승률순은 3판 이상 둔 사람만 표시돼요.';

  // 최근 대국
  const p = me && db.players[me];
  const hl = $('histList');
  if (!p || !p.history.length) {
    $('histCard').classList.add('hidden');
  } else {
    $('histCard').classList.remove('hidden');
    $('histTitle').textContent = `${me}님의 최근 대국`;
    const resLabel = { win: ['승', 'res-w'], loss: ['패', 'res-l'], draw: ['무', 'res-d'] };
    hl.innerHTML = p.history.slice(0, 10).map((h) => {
      const d = new Date(h.t);
      const date = `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      const [lab, cls] = resLabel[h.result];
      return `<li><span>${date} · AI ${LEVELS[h.level].label} · ${h.color === BLACK ? '⚫' : '⚪'} · ${h.moves}수</span><span class="${cls}">${lab}</span></li>`;
    }).join('');
  }
}
$('resetBtn').onclick = () => {
  openModal('🗑️', '기록을 모두 지울까요?', '이 기기에 저장된 모든 이름·전적·랭킹이 삭제돼요. 되돌릴 수 없어요.', [
    { label: '취소', ghost: true, fn: closeModal },
    { label: '전체 삭제', fn: () => { db = { players: {}, lastName: '' }; saveDB(); closeModal(); renderRanking(); renderNameChips(); updateMyStats(); } },
  ]);
};

// ---------- 서버 랭킹 (4단계) ----------
let boardKind = 'rating';
let rankReq = 0;
const BOARDS = {
  rating:  { field: 'rankRating', head: ['레이팅', '승-패-무', '승률'], hint: '온라인 대국을 1판 이상 둔 사람의 레이팅(Elo, 시작 1000점) 순위예요.' },
  winrate: { field: 'rankWR',     head: ['승률', '승-패-무', '레이팅'], hint: '온라인 대국을 5판 이상 둔 사람의 승률 순위예요.' },
  ai:      { field: 'aiPoints',   head: ['승점', '승-패-무', '승률'], hint: 'AI 대전 승점 순위예요. (쉬움 +10 · 보통 +25 · 어려움 +50 · 무승부 +5)' },
};
const pct = (w, g) => (g ? (w / g * 100).toFixed(1) + '%' : '-');
function boardRow(kind, u) {
  if (kind === 'ai') {
    const t = aiTotals(u); const g = t.wins + t.losses + t.draws;
    return [u.aiPoints || 0, `${t.wins}-${t.losses}-${t.draws}`, pct(t.wins, g)];
  }
  const rec = `${u.wins}-${u.losses}-${u.draws}`;
  return kind === 'rating' ? [u.rating, rec, pct(u.wins, u.games)] : [pct(u.wins, u.games), rec, u.rating];
}
function qualifies(kind, u) {
  if (kind === 'rating') return typeof u.rankRating === 'number';
  if (kind === 'winrate') return (u.rankWR ?? -1) >= 0;
  const t = aiTotals(u); return t.wins + t.losses + t.draws > 0;
}
async function renderServerRanking() {
  const kind = boardKind;
  const B = BOARDS[kind];
  const req = ++rankReq;
  const box = $('srvRankTable');
  box.innerHTML = '<div class="empty">불러오는 중…</div>';
  $('srvRankHint').textContent = B.hint;
  const { fs, F } = acct.fb;
  const myUid = acct.user.uid;
  try {
    await refreshProfile().catch(() => {});
    const qs = await F.getDocs(F.query(F.collection(fs, 'users'), F.orderBy(B.field, 'desc'), F.limit(50)));
    if (req !== rankReq) return; // 그새 다른 탭을 눌렀으면 무시
    let rows = qs.docs.map((d) => ({ uid: d.id, ...d.data() })).filter((u) => qualifies(kind, u));
    // 같은 값이면 판 수가 많은 사람 먼저
    rows.sort((a, b) => (b[B.field] - a[B.field]) || ((b.games || 0) - (a.games || 0)));
    // 내 순위: 나보다 높은 사람 수 + 1 (서버 count 집계, 문서 1개 읽기 비용)
    const me = acct.profile;
    let myRank = 0;
    if (qualifies(kind, me)) {
      const higher = await F.getCountFromServer(F.query(F.collection(fs, 'users'), F.where(B.field, '>', me[B.field])));
      myRank = higher.data().count + 1;
    }
    if (req !== rankReq) return;
    if (!rows.length) {
      box.innerHTML = `<div class="empty">${kind === 'winrate' ? '5판 이상 둔 사람이 아직 없어요.' : '아직 기록이 없어요. 첫 주인공이 되어 보세요!'}</div>`;
      return;
    }
    const medals = ['🥇', '🥈', '🥉'];
    const tr = (u, rank, cls) => {
      const [a, b, c] = boardRow(kind, u);
      return `<tr class="${cls}"><td>${rank <= 3 ? `<span class="medal">${medals[rank - 1]}</span>` : rank}</td>
        <td title="${escapeHtml(u.name)}">${escapeHtml(u.name)}</td><td>${a}</td><td>${b}</td><td>${c}</td></tr>`;
    };
    // 동점은 같은 순위
    let prevVal = null, prevRank = 0;
    const body = rows.map((u, i) => {
      const rank = u[B.field] === prevVal ? prevRank : i + 1;
      prevVal = u[B.field]; prevRank = rank;
      return tr(u, rank, u.uid === myUid ? 'me' : '');
    });
    if (myRank && !rows.some((u) => u.uid === myUid)) {
      body.push('<tr><td colspan="5" style="text-align:center;color:var(--muted)">⋯</td></tr>');
      body.push(tr({ uid: myUid, ...me }, myRank, 'me'));
    }
    box.innerHTML = `<table><thead><tr><th>#</th><th>이름</th>${B.head.map((h) => `<th>${h}</th>`).join('')}</tr></thead>
      <tbody>${body.join('')}</tbody></table>`;
    $('srvRankHint').textContent = B.hint + (myRank ? ` 내 순위: ${myRank}위` : ' 아직 이 랭킹에 오를 기록이 없어요.');
  } catch (e) {
    if (req !== rankReq) return;
    box.innerHTML = `<div class="empty">${escapeHtml(koError(e))}</div>`;
  }
}
bindSeg('srvSortSeg', 'board', (v) => { boardKind = v; renderServerRanking(); });

// ---------- 내 프로필 (4단계) ----------
const REASON = { five: '5목', timeout: '시간', resign: '기권', disconnect: '연결 끊김', full: '판 가득' };
async function renderProfile() {
  if (!acct.profile) { show('setup'); return; }
  const { fs, F } = acct.fb;
  const myUid = acct.user.uid;
  try { await refreshProfile(); } catch (_) { /* 이전 값으로 표시 */ }
  const u = acct.profile;
  $('pfName').textContent = '👤 ' + u.name;
  const joined = u.createdAt && u.createdAt.toDate ? u.createdAt.toDate() : null;
  $('pfJoined').textContent = joined ? `가입일 ${joined.getFullYear()}.${joined.getMonth() + 1}.${joined.getDate()}` : '';
  $('pfUid').textContent = myUid;
  $('pfRating').textContent = u.rating;
  $('pfRecord').textContent = `${u.wins}-${u.losses}-${u.draws}`;
  $('pfRate').textContent = pct(u.wins, u.games);
  $('pfRank').textContent = '-';
  if (typeof u.rankRating === 'number') {
    F.getCountFromServer(F.query(F.collection(fs, 'users'), F.where('rankRating', '>', u.rankRating)))
      .then((c) => { $('pfRank').textContent = (c.data().count + 1) + '위'; }).catch(() => {});
  }
  // AI 난이도별
  const icons = { easy: '🟢', normal: '🟡', hard: '🔴' };
  $('pfAi').innerHTML = Object.entries(LEVELS).map(([lv, L]) => {
    const r = (u.ai && u.ai[lv]) || { w: 0, l: 0, d: 0 };
    return `<tr><td>${icons[lv]}</td><td>${L.label}</td><td>${r.w}</td><td>${r.l}</td><td>${r.d}</td></tr>`;
  }).join('');
  $('pfAiPoints').textContent = `AI 승점 ${u.aiPoints || 0}점`;
  // 최근 온라인 대국 10개
  const list = $('pfRecent');
  list.innerHTML = '<li class="empty">불러오는 중…</li>';
  try {
    const qs = await F.getDocs(F.query(F.collection(fs, 'games'),
      F.where('players', 'array-contains', myUid), F.where('status', '==', 'finished'),
      F.orderBy('endedAt', 'desc'), F.limit(10)));
    if (!qs.size) { list.innerHTML = '<li class="empty">아직 온라인 대국 기록이 없어요.</li>'; return; }
    list.innerHTML = qs.docs.map((d) => {
      const g = d.data();
      const iAmBlack = g.black.uid === myUid;
      const opp = iAmBlack ? g.white : g.black;
      const myChar = iAmBlack ? 'B' : 'W';
      const res = g.winner === 'draw' ? ['무', 'res-d'] : g.winner === myChar ? ['승', 'res-w'] : ['패', 'res-l'];
      const t = g.endedAt && g.endedAt.toDate ? g.endedAt.toDate() : new Date();
      const date = `${t.getMonth() + 1}/${t.getDate()} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
      return `<li><span>${date} · vs <b>${escapeHtml(opp.name)}</b> · ${iAmBlack ? '⚫' : '⚪'} · ${g.moves.length}수 · ${REASON[g.endReason] || ''}</span><span class="${res[1]}">${res[0]}</span></li>`;
    }).join('');
  } catch (e) {
    console.error(e); // 색인이 없으면 여기에 "색인 만들기" 링크가 나와요
    list.innerHTML = `<li class="empty">${e.code === 'failed-precondition'
      ? '최근 대국을 보려면 Firestore 색인이 필요해요. README의 "색인" 절을 참고해 주세요.'
      : escapeHtml(koError(e))}</li>`;
  }
}

// ---------- 모달 ----------
function openModal(big, title, html, buttons) {
  $('mBig').textContent = big;
  $('mTitle').textContent = title;
  $('mText').innerHTML = html;
  const row = $('mRow');
  row.innerHTML = '';
  buttons.forEach((b) => {
    const el = document.createElement('button');
    el.className = 'btn' + (b.ghost ? ' ghost' : '');
    el.textContent = b.label;
    el.onclick = b.fn;
    row.appendChild(el);
  });
  $('modal').classList.add('show');
}
function closeModal() { $('modal').classList.remove('show'); }

// =====================================================================
// 계정 (Firebase Authentication + Firestore)
// =====================================================================
// 비밀번호는 Firebase Auth로만 보내고, 이 코드 어디에도(Firestore·localStorage) 저장하지 않아요.

const acct = {
  ready: false,      // 첫 로그인 상태 확인이 끝났는지
  enabled: false,    // Firebase를 쓸 수 있는지(설정됨 + SDK 로드 성공)
  loadError: false,
  user: null,        // Firebase Auth 사용자
  profile: null,     // users/{uid} 문서 내용
  isAdmin: false,    // admins/{uid} 문서가 있으면 관리자
  signingUp: false,  // 가입 처리 중에는 onAuthStateChanged가 화면을 건드리지 않게
  fb: null,          // { auth, fs, A(auth 모듈), F(firestore 모듈) }
};
let authMode = 'login';

function newProfile(display, key) {
  const { serverTimestamp } = acct.fb.F;
  return {
    name: display,
    nameKey: key,
    rating: 1000,
    wins: 0, losses: 0, draws: 0, games: 0,
    rankWR: -1,                       // 승률 랭킹용(5판 미만은 -1)
    ai: {
      easy:   { w: 0, l: 0, d: 0 },
      normal: { w: 0, l: 0, d: 0 },
      hard:   { w: 0, l: 0, d: 0 },
    },
    aiPoints: 0,
    createdAt: serverTimestamp(),
  };
}

/** usernames/{key} 를 트랜잭션으로 선점하고 users/{uid} 를 함께 만든다 */
async function claimUsername(user, display) {
  const { fs, F } = acct.fb;
  const key = display.toLowerCase();
  const nameRef = F.doc(fs, 'usernames', key);
  const userRef = F.doc(fs, 'users', user.uid);
  await F.runTransaction(fs, async (tx) => {
    const snap = await tx.get(nameRef);
    if (snap.exists() && snap.data().uid !== user.uid) throw codeError('username-taken');
    if (!snap.exists()) tx.set(nameRef, { uid: user.uid, name: display, createdAt: F.serverTimestamp() });
    tx.set(userRef, newProfile(display, key));
  });
}

/** users/{uid} 를 읽고, 가입 도중 끊겨 문서가 없으면 이메일에서 아이디를 복원해 다시 만든다 */
async function loadOrRepairProfile(user) {
  const { fs, F } = acct.fb;
  const ref = F.doc(fs, 'users', user.uid);
  const snap = await F.getDoc(ref);
  if (snap.exists()) return snap.data();
  // 관리자가 정리한 계정이면 다시 만들지 않음
  const blocked = await F.getDoc(F.doc(fs, 'blocked', user.uid)).catch(() => null);
  if (blocked && blocked.exists()) throw userError('관리자가 정리한 계정이에요. 다시 쓰려면 관리자에게 문의해 주세요.');
  const key = keyFromEmail(user.email);
  if (!key || validateId(key)) throw userError('계정 정보를 찾을 수 없어요.');
  await claimUsername(user, key); // 원래 대소문자 표기는 알 수 없으므로 소문자 키로 복구
  return (await F.getDoc(ref)).data();
}

/** 서버에서 내 프로필을 다시 읽기 (레이팅 등 최신화) */
async function refreshProfile() {
  if (!acct.enabled || !acct.user) return;
  const { fs, F } = acct.fb;
  const snap = await F.getDoc(F.doc(fs, 'users', acct.user.uid));
  if (snap.exists()) { acct.profile = snap.data(); renderAccount(); }
}

/** AI 대전 결과를 서버에 저장 (로그인 사용자) */
function saveAiResultToServer(level, result, gained) {
  const key = result === 'win' ? 'w' : result === 'loss' ? 'l' : 'd';
  // 화면에 바로 반영
  const p = acct.profile;
  p.ai = p.ai || {};
  p.ai[level] = p.ai[level] || { w: 0, l: 0, d: 0 };
  p.ai[level][key] += 1;
  p.aiPoints = (p.aiPoints || 0) + gained;
  const { fs, F } = acct.fb;
  F.updateDoc(F.doc(fs, 'users', acct.user.uid), {
    [`ai.${level}.${key}`]: F.increment(1),
    aiPoints: F.increment(gained),
  }).catch((e) => {
    console.error('AI 기록 저장 실패', e);
    openModal('⚠️', '기록 저장 실패', escapeHtml(koError(e)), [{ label: '확인', fn: closeModal }]);
  });
}

async function doSignup(rawId, pw, pw2) {
  const display = displayId(rawId);
  const problem = validateId(display)
    || (!pw ? '비밀번호를 입력해 주세요.' : '')
    || (pw.length < 6 ? '비밀번호는 6자 이상이어야 해요.' : '')
    || (pw !== pw2 ? '비밀번호 확인이 일치하지 않아요.' : '');
  if (problem) throw userError(problem);

  const { auth, A, fs, F } = acct.fb;
  acct.signingUp = true;
  try {
    const cred = await A.createUserWithEmailAndPassword(auth, emailForKey(idKey(display)), pw);
    try {
      await claimUsername(cred.user, display);
    } catch (e) {
      // 아이디 선점 실패 → 방금 만든 Auth 계정을 지워 "주인 없는 계정"을 남기지 않음
      try { await cred.user.delete(); } catch (_) { /* 다음 로그인 때 자동 복구됨 */ }
      throw e;
    }
    acct.user = cred.user;
    acct.profile = (await F.getDoc(F.doc(fs, 'users', cred.user.uid))).data();
  } finally {
    acct.signingUp = false;
  }
}

async function doLogin(rawId, pw) {
  const display = displayId(rawId);
  const problem = validateId(display) || (!pw ? '비밀번호를 입력해 주세요.' : '');
  if (problem) throw userError(problem);
  const { auth, A } = acct.fb;
  await A.signInWithEmailAndPassword(auth, emailForKey(idKey(display)), pw);
  // 이후 처리는 onAuthChanged에서
}

async function onAuthChanged(user) {
  if (acct.signingUp) return; // 가입 흐름이 직접 처리
  if (!user) { clearOnline(); online.gameId = null; stopRoomList(); }
  acct.user = user;
  acct.profile = null;
  acct.profileError = '';
  acct.isAdmin = false;
  if (user) {
    try { acct.profile = await loadOrRepairProfile(user); }
    catch (e) { acct.profileError = koError(e); }
    if (acct.profile) await checkAdmin();
  }
  const first = !acct.ready;
  acct.ready = true;
  renderAccount();
  if (!currentView) enterDefaultView();
  else if (!user) { if (!first) show('auth'); }          // 로그아웃 → 로그인 화면
  else if (currentView === 'auth') show('setup');        // 로그인 성공
  else if (currentView === 'setup' || currentView === 'rank') show(currentView); // 이름·랭킹 갱신
  if (user && acct.profile) resumeActiveGame();
}

function renderAccount() {
  const text = $('acctText');
  const loginBtn = $('loginOpenBtn');
  const logoutBtn = $('logoutBtn');
  loginBtn.classList.add('hidden');
  logoutBtn.classList.add('hidden');

  if (!acct.ready) {
    text.textContent = '불러오는 중…';
  } else if (!acct.enabled) {
    text.textContent = acct.loadError
      ? '⚠️ 서버에 연결하지 못했어요 · 게스트 모드(AI 대전만)'
      : '게스트 모드 · 온라인 기능은 Firebase 설정 후 사용할 수 있어요';
  } else if (acct.user && acct.profile) {
    text.innerHTML = `👤 <b>${escapeHtml(acct.profile.name)}</b> 님 · 레이팅 ${acct.profile.rating}`;
    logoutBtn.classList.remove('hidden');
  } else if (acct.user) {
    text.textContent = '⚠️ ' + (acct.profileError || '계정 정보를 불러오지 못했어요.');
    logoutBtn.classList.remove('hidden');
  } else {
    text.textContent = '게스트 · AI 대전만 가능';
    loginBtn.classList.remove('hidden');
  }

  // 설정 화면: 로그인했으면 이름 입력 대신 계정 아이디
  const loggedIn = !!acct.profile;
  $('guestNameBox').classList.toggle('hidden', loggedIn);
  $('meBox').classList.toggle('hidden', !loggedIn);
  if (loggedIn) $('meAcctName').textContent = acct.profile.name;
  $('tabProfile').classList.toggle('hidden', !loggedIn);
  if (!loggedIn && currentView === 'profile') show('setup');
  const adminOn = loggedIn && !!acct.isAdmin;
  $('tabAdmin').classList.toggle('hidden', !adminOn);
  if (!adminOn && currentView === 'admin') show('setup');

  // 온라인 대전 카드: Firebase가 켜져 있을 때만. 게스트에게는 로그인 안내
  $('onlineCard').classList.toggle('hidden', !acct.enabled);
  $('onlineGuest').classList.toggle('hidden', loggedIn);
  $('onlineMember').classList.toggle('hidden', !loggedIn);
}

function enterDefaultView() {
  if (currentView) return;
  show(acct.enabled && !acct.user ? 'auth' : 'setup');
}

// ---------- 로그인/회원가입 화면 ----------
function setAuthMode(mode) {
  authMode = mode;
  const signup = mode === 'signup';
  $('pw2Box').classList.toggle('hidden', !signup);
  $('authSubmit').textContent = signup ? '가입하기' : '로그인';
  $('authPw').autocomplete = signup ? 'new-password' : 'current-password';
  $('authErr').textContent = '';
}
bindSeg('authSeg', 'mode', setAuthMode);

$('authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!acct.enabled) {
    $('authErr').textContent = acct.loadError
      ? '서버에 연결하지 못했어요. 인터넷 연결을 확인하고 새로고침해 주세요.'
      : '아직 Firebase 설정이 안 되어 있어요. (firebase-config.js)';
    return;
  }
  const btn = $('authSubmit');
  const idVal = $('authId').value;
  const pw = $('authPw').value;
  const pw2 = $('authPw2').value;
  $('authErr').textContent = '';
  btn.disabled = true;
  btn.textContent = '처리 중…';
  try {
    if (authMode === 'signup') {
      await doSignup(idVal, pw, pw2);
      clearAuthForm();
      renderAccount();
      show('setup');
      openModal('🎉', '가입 완료!', `<b>${escapeHtml(acct.profile.name)}</b>님, 환영해요!<br>비밀번호 찾기 기능이 없으니 비밀번호를 꼭 기억해 두세요.`, [
        { label: '시작하기', fn: closeModal },
      ]);
    } else {
      await doLogin(idVal, pw);
      clearAuthForm();
    }
  } catch (err) {
    $('authErr').textContent = koError(err);
    $('authPw').value = '';
    $('authPw2').value = '';
  } finally {
    btn.disabled = false;
    btn.textContent = authMode === 'signup' ? '가입하기' : '로그인';
  }
});
function clearAuthForm() {
  $('authId').value = '';
  $('authPw').value = '';
  $('authPw2').value = '';
  $('authErr').textContent = '';
}

$('guestBtn').onclick = () => show('setup');
$('loginOpenBtn').onclick = () => { setAuthMode('login'); show('auth'); };
$('logoutBtn').onclick = () => {
  openModal('👋', '로그아웃할까요?', '다시 들어오려면 아이디와 비밀번호가 필요해요.', [
    { label: '취소', ghost: true, fn: closeModal },
    { label: '로그아웃', fn: async () => {
      closeModal();
      try {
        await leaveOnline(); // 대기열·방 정리
        stopRoomList();
        await acct.fb.A.signOut(acct.fb.auth);
      }
      catch (e) { openModal('⚠️', '로그아웃 실패', koError(e), [{ label: '확인', fn: closeModal }]); }
    } },
  ]);
};

async function initAccount() {
  if (!isConfigured(firebaseConfig)) {
    acct.ready = true;
    renderAccount();
    enterDefaultView();
    return;
  }
  try {
    const [appMod, authMod, fsMod] = await Promise.all([
      import(`${FB_CDN}/firebase-app.js`),
      import(`${FB_CDN}/firebase-auth.js`),
      import(`${FB_CDN}/firebase-firestore.js`),
    ]);
    const app = appMod.initializeApp(firebaseConfig);
    const auth = authMod.getAuth(app); // 기본값: 브라우저를 닫아도 로그인 유지(local persistence)
    const fs = fsMod.getFirestore(app);
    acct.fb = { auth, fs, A: authMod, F: fsMod };
    acct.enabled = true;
    authMod.onAuthStateChanged(auth, onAuthChanged);
  } catch (e) {
    console.error('Firebase 로드 실패', e);
    acct.loadError = true;
    acct.ready = true;
    renderAccount();
    enterDefaultView();
  }
}

// =====================================================================
// 온라인 매칭 (2단계): 빠른 대전 · 방 대전
// =====================================================================
const STALE_MS = 2 * 60 * 1000;   // 하트비트가 이보다 오래 끊기면 무시
const HEARTBEAT_MS = 20 * 1000;   // 대기·방 하트비트 주기

const online = {
  mode: null,        // null | 'queue' | 'room' | 'game'
  startedAt: 0,      // 대기 시작(로컬 시각, 경과 시간 표시용)
  myJoinedAt: 0,     // 빠른 대전: 서버가 기록한 내 대기 시작 시각(ms)
  roomCode: null,
  gameId: null,
  matching: false,   // 매칭 트랜잭션 진행 중
  unsubs: [],        // 이 모드에서 연 onSnapshot 구독 해제 함수
  timers: [],        // 이 모드에서 만든 setInterval
};
let roomListUnsub = null;
let roomListTimer = null;
let lastRooms = [];

// ---------- 서버 시각 ----------
// 하트비트 "2분" 판정을 기기 시계가 아니라 서버 시각 기준으로 하기 위한 보정값
const clock = { offset: 0 };
const serverNow = () => Date.now() + clock.offset;
const tsMs = (ts) => (ts && typeof ts.toMillis === 'function' ? ts.toMillis() : 0);
async function syncClock() {
  const { fs, F } = acct.fb;
  const ref = F.doc(fs, 'users', acct.user.uid);
  const t0 = Date.now();
  await F.updateDoc(ref, { lastSeen: F.serverTimestamp() });
  const t1 = Date.now();
  const snap = await F.getDocFromServer(ref);
  const server = tsMs(snap.get('lastSeen'));
  if (server) clock.offset = server - (t0 + t1) / 2;
}
const isFresh = (ts) => serverNow() - tsMs(ts) < STALE_MS - 5000; // 규칙보다 5초 엄격하게

function fmtElapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function setOnlineErr(msg) { $('onlineErr').textContent = msg || ''; }
function myIdentity() {
  return { uid: acct.user.uid, name: acct.profile.name, rating: acct.profile.rating ?? 1000 };
}

/** 현재 온라인 모드의 구독·타이머 정리 */
function clearOnline() {
  online.unsubs.forEach((u) => { try { u(); } catch (_) { /* 무시 */ } });
  online.timers.forEach(clearInterval);
  online.unsubs = [];
  online.timers = [];
  online.mode = null;
  online.matching = false;
}

/** 게임 문서 초기값 (3단계 대국에 필요한 필드까지 미리) */
function newGameData(black, white, mode, roomCode) {
  const { serverTimestamp } = acct.fb.F;
  const st = serverTimestamp();
  return {
    black: { uid: black.uid, name: black.name },
    white: { uid: white.uid, name: white.name },
    players: [black.uid, white.uid],
    size: N,
    moves: [],              // 착수 위치 r*15+c 의 배열
    turn: 'B',
    status: 'playing',
    winner: null,           // 'B' | 'W' | 'draw'
    endReason: null,        // 'five' | 'timeout' | 'resign' | 'disconnect' | 'full'
    mode,                   // 'quick' | 'room'
    roomCode: roomCode || null,
    createdAt: st,
    lastMoveAt: st,
    hb: { [black.uid]: st, [white.uid]: st },
    reaction: null,
    resultApplied: false,
    endedAt: null,
  };
}

// ---------- 빠른 대전 ----------
async function startQuickMatch() {
  if (online.mode) return;
  setOnlineErr('');
  const { fs, F } = acct.fb;
  const me = myIdentity();
  const myRef = F.doc(fs, 'matchQueue', me.uid);
  $('quickBtn').disabled = true;
  try {
    await refreshProfile();
    Object.assign(me, myIdentity());
    await syncClock();
    await F.setDoc(myRef, {
      uid: me.uid, name: me.name, rating: me.rating,
      joinedAt: F.serverTimestamp(), heartbeat: F.serverTimestamp(),
      status: 'waiting', gameId: null,
    });
    online.myJoinedAt = tsMs((await F.getDocFromServer(myRef)).get('joinedAt'));
  } catch (e) {
    setOnlineErr(koError(e));
    return;
  } finally {
    $('quickBtn').disabled = false;
  }

  online.mode = 'queue';
  online.startedAt = Date.now();
  $('waitTime').textContent = '0:00';
  show('wait');

  // 1) 누가 나를 매칭해 주면(내 문서가 matched로 바뀌면) 대국으로
  online.unsubs.push(F.onSnapshot(myRef, (snap) => {
    const d = snap.data();
    if (d && d.status === 'matched' && d.gameId) enterOnlineGame(d.gameId);
  }));
  // 2) 대기자 목록이 바뀔 때마다, 나보다 먼저 온 사람이 있으면 내가 매칭을 성사
  online.unsubs.push(F.onSnapshot(
    F.query(F.collection(fs, 'matchQueue'), F.where('status', '==', 'waiting')),
    (qs) => tryQuickMatch(qs.docs.map((d) => d.data())),
    (e) => console.warn('대기열 구독 오류', e),
  ));
  // 3) 하트비트 + 경과 시간
  online.timers.push(setInterval(() => {
    F.updateDoc(myRef, { heartbeat: F.serverTimestamp() }).catch(() => {});
  }, HEARTBEAT_MS));
  online.timers.push(setInterval(() => {
    $('waitTime').textContent = fmtElapsed(Date.now() - online.startedAt);
  }, 1000));
}

/** 나보다 먼저 기다린(=흑이 될) 대기자 중 살아 있는 사람과 트랜잭션으로 짝짓기 */
async function tryQuickMatch(waiting) {
  if (online.mode !== 'queue' || online.matching || !online.myJoinedAt) return;
  const myUid = acct.user.uid;
  const older = waiting
    .filter((w) => w.uid !== myUid && tsMs(w.joinedAt) && isFresh(w.heartbeat))
    .filter((w) => tsMs(w.joinedAt) < online.myJoinedAt
      || (tsMs(w.joinedAt) === online.myJoinedAt && w.uid < myUid))
    .sort((a, b) => tsMs(a.joinedAt) - tsMs(b.joinedAt));
  if (!older.length) return;

  online.matching = true;
  const { fs, F } = acct.fb;
  const myRef = F.doc(fs, 'matchQueue', myUid);
  try {
    for (const cand of older) {
      if (online.mode !== 'queue') return;
      const candRef = F.doc(fs, 'matchQueue', cand.uid);
      const gameRef = F.doc(F.collection(fs, 'games'));
      try {
        await F.runTransaction(fs, async (tx) => {
          const [cs, ms] = [await tx.get(candRef), await tx.get(myRef)];
          if (!ms.exists() || ms.data().status !== 'waiting') throw codeError('me-gone');
          const c = cs.data();
          if (!cs.exists() || c.status !== 'waiting' || !isFresh(c.heartbeat)) throw codeError('cand-gone');
          const m = ms.data();
          tx.set(gameRef, newGameData({ uid: c.uid, name: c.name }, { uid: m.uid, name: m.name }, 'quick'));
          tx.update(candRef, { status: 'matched', gameId: gameRef.id });
          tx.update(myRef, { status: 'matched', gameId: gameRef.id });
        });
        enterOnlineGame(gameRef.id);
        return;
      } catch (e) {
        if (e.code === 'me-gone') return;          // 다른 사람이 이미 나를 매칭함 → 내 문서 구독이 처리
        if (e.code !== 'cand-gone') console.warn('매칭 시도 실패', e);
      }
    }
  } finally {
    online.matching = false;
  }
}

async function cancelQuickMatch() {
  if (online.mode !== 'queue') return;
  const { fs, F } = acct.fb;
  const myRef = F.doc(fs, 'matchQueue', acct.user.uid);
  $('waitCancel').disabled = true;
  try {
    // 취소 버튼과 매칭이 동시에 일어나면: 이미 매칭됐으면 대국으로
    const gameId = await F.runTransaction(fs, async (tx) => {
      const s = await tx.get(myRef);
      if (s.exists() && s.data().status === 'matched') return s.data().gameId;
      if (s.exists()) tx.delete(myRef);
      return null;
    });
    if (gameId) { enterOnlineGame(gameId); return; }
    clearOnline();
    show('setup');
  } catch (e) {
    $('waitHint').textContent = koError(e);
  } finally {
    $('waitCancel').disabled = false;
  }
}

// ---------- 방 대전 ----------
const roomReusable = (r) => r.status === 'started' || !isFresh(r.heartbeat);

async function createRoom() {
  if (online.mode) return;
  setOnlineErr('');
  const { fs, F } = acct.fb;
  const me = myIdentity();
  $('makeRoomBtn').disabled = true;
  let code = null;
  try {
    await refreshProfile();
    Object.assign(me, myIdentity());
    await syncClock();
    // 예전에 만들어 두고 못 닫은 내 방 정리
    const mine = await F.getDocs(F.query(F.collection(fs, 'rooms'), F.where('hostUid', '==', me.uid)));
    await Promise.all(mine.docs.map((d) => F.deleteDoc(d.ref).catch(() => {})));

    let lastErr = null;
    for (let i = 0; i < 8 && !code; i++) {
      const tryCode = String(1000 + Math.floor(Math.random() * 9000));
      const ref = F.doc(fs, 'rooms', tryCode);
      try {
        await F.runTransaction(fs, async (tx) => {
          const s = await tx.get(ref);
          if (s.exists() && !roomReusable(s.data())) throw codeError('room-busy');
          tx.set(ref, {
            code: tryCode, hostUid: me.uid, hostName: me.name, hostRating: me.rating,
            createdAt: F.serverTimestamp(), heartbeat: F.serverTimestamp(),
            status: 'open', gameId: null,
          });
        });
        code = tryCode;
      } catch (e) {
        lastErr = e; // 코드가 겹치면 다른 코드로 재시도
      }
    }
    if (!code) throw (lastErr && lastErr.code !== 'room-busy') ? lastErr : userError('방을 만들지 못했어요. 다시 시도해 주세요.');
  } catch (e) {
    setOnlineErr(koError(e));
    return;
  } finally {
    $('makeRoomBtn').disabled = false;
  }

  online.mode = 'room';
  online.roomCode = code;
  online.startedAt = Date.now();
  $('roomCode').textContent = code;
  $('roomTime').textContent = '0:00';
  show('room');

  const roomRef = F.doc(fs, 'rooms', code);
  online.unsubs.push(F.onSnapshot(roomRef, (snap) => {
    if (online.mode !== 'room') return;
    const r = snap.data();
    if (r && r.hostUid === acct.user.uid && r.status === 'started' && r.gameId) {
      F.deleteDoc(roomRef).catch(() => {});      // 목적을 다한 방 정리
      enterOnlineGame(r.gameId);
    } else if (!r || r.hostUid !== acct.user.uid) {
      // 오래 응답이 없어(절전 등) 다른 사람이 코드를 재사용한 경우
      clearOnline();
      show('setup');
      openModal('🚪', '방이 닫혔어요', '오랫동안 응답이 없어서 방이 닫혔어요. 다시 만들어 주세요.', [{ label: '확인', fn: closeModal }]);
    }
  }));
  online.timers.push(setInterval(() => {
    F.updateDoc(roomRef, { heartbeat: F.serverTimestamp() }).catch(() => {});
  }, HEARTBEAT_MS));
  online.timers.push(setInterval(() => {
    $('roomTime').textContent = fmtElapsed(Date.now() - online.startedAt);
  }, 1000));
}

async function closeRoom() {
  if (online.mode !== 'room') return;
  const { fs, F } = acct.fb;
  const roomRef = F.doc(fs, 'rooms', online.roomCode);
  $('roomClose').disabled = true;
  try {
    const gameId = await F.runTransaction(fs, async (tx) => {
      const s = await tx.get(roomRef);
      const r = s.data();
      if (r && r.hostUid === acct.user.uid && r.status === 'started') return r.gameId; // 그새 누가 입장함
      if (r && r.hostUid === acct.user.uid) tx.delete(roomRef);
      return null;
    });
    if (gameId) { F.deleteDoc(roomRef).catch(() => {}); enterOnlineGame(gameId); return; }
    clearOnline();
    show('setup');
  } catch (e) {
    openModal('⚠️', '방을 닫지 못했어요', koError(e), [{ label: '확인', fn: closeModal }]);
  } finally {
    $('roomClose').disabled = false;
  }
}

async function joinRoom(code) {
  if (online.mode) return;
  setOnlineErr('');
  if (!/^\d{4}$/.test(code)) { setOnlineErr('방 코드는 숫자 4자리예요.'); return; }
  const { fs, F } = acct.fb;
  const me = myIdentity();
  const roomRef = F.doc(fs, 'rooms', code);
  const gameRef = F.doc(F.collection(fs, 'games'));
  try {
    await F.runTransaction(fs, async (tx) => {
      const s = await tx.get(roomRef);
      if (!s.exists()) throw userError('그런 방이 없어요. 코드를 확인해 주세요.');
      const r = s.data();
      if (r.hostUid === me.uid) throw userError('내가 만든 방이에요.');
      if (r.status !== 'open') throw userError('이미 대국이 시작된 방이에요.');
      if (!isFresh(r.heartbeat)) throw userError('방장이 자리를 비운 방이에요.');
      tx.set(gameRef, newGameData({ uid: r.hostUid, name: r.hostName }, me, 'room', code));
      tx.update(roomRef, { status: 'started', gameId: gameRef.id });
    });
  } catch (e) {
    setOnlineErr(koError(e));
    return;
  }
  $('codeInput').value = '';
  enterOnlineGame(gameRef.id);
}

// ---------- 열린 방 목록 ----------
function startRoomList() {
  if (roomListUnsub || !acct.enabled || !acct.profile) return;
  const { fs, F } = acct.fb;
  syncClock().catch(() => {});
  roomListUnsub = F.onSnapshot(
    F.query(F.collection(fs, 'rooms'), F.where('status', '==', 'open')),
    (qs) => { lastRooms = qs.docs.map((d) => d.data()); renderRoomList(); },
    (e) => { $('roomList').innerHTML = `<li class="empty">${escapeHtml(koError(e))}</li>`; },
  );
  // 하트비트가 끊긴 방을 시간이 지나면 목록에서 빼기 위해 주기적으로 다시 그림
  roomListTimer = setInterval(renderRoomList, 10000);
}
function stopRoomList() {
  if (roomListUnsub) { roomListUnsub(); roomListUnsub = null; }
  if (roomListTimer) { clearInterval(roomListTimer); roomListTimer = null; }
}
function renderRoomList() {
  const list = $('roomList');
  const myUid = acct.user && acct.user.uid;
  const rooms = lastRooms
    .filter((r) => r.hostUid !== myUid && tsMs(r.createdAt) && isFresh(r.heartbeat))
    .sort((a, b) => tsMs(b.createdAt) - tsMs(a.createdAt));
  if (!rooms.length) {
    list.innerHTML = '<li class="empty">열린 방이 없어요. 방을 만들어 보세요!</li>';
    return;
  }
  list.innerHTML = '';
  rooms.forEach((r) => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="r-name">${escapeHtml(r.hostName)}의 방</span>
      <span class="r-meta">${r.hostRating} · #${escapeHtml(r.code)} · ${fmtElapsed(serverNow() - tsMs(r.createdAt))}</span>`;
    const b = document.createElement('button');
    b.className = 'btn ghost small';
    b.textContent = '입장';
    b.onclick = async () => { b.disabled = true; await joinRoom(r.code); b.disabled = false; };
    li.appendChild(b);
    list.appendChild(li);
  });
}

// =====================================================================
// 온라인 대국 (3단계)
// =====================================================================
const MOVE_LIMIT_MS = 60 * 1000;     // 화면에 보이는 한 수 제한시간
const MOVE_GRACE_MS = 2 * 1000;      // 네트워크 지연 여유 (규칙: 62초까지 착수, 62초 후 시간패)
const DISCONNECT_MS = 30 * 1000;     // 상대 하트비트가 이보다 오래 끊기면 승리 처리 가능
const GAME_HB_MS = 10 * 1000;        // 대국 중 하트비트 주기
const EMOJIS = ['👍', '😮', '😂', '🙏'];
const charOf = (color) => (color === BLACK ? 'B' : 'W');
const colorOf = (ch) => (ch === 'B' ? BLACK : WHITE);

// ---------- 4단계: 결과 반영 (Elo, K=32) ----------
const ELO_K = 32;
/** 내 레이팅 변화량(정수). score: 승 1, 무 0.5, 패 0 */
function eloDelta(myRating, oppRating, score) {
  const expected = 1 / (1 + Math.pow(10, (oppRating - myRating) / 400));
  return Math.round(ELO_K * (score - expected));
}
function recordUpdate(u, res, newRating, gameId) {
  const wins = u.wins + (res === 'win' ? 1 : 0);
  const losses = u.losses + (res === 'loss' ? 1 : 0);
  const draws = u.draws + (res === 'draw' ? 1 : 0);
  const games = u.games + 1;
  return {
    rating: newRating, wins, losses, draws, games,
    rankWR: games >= 5 ? wins / games : -1,   // 승률 랭킹은 5판 이상만
    rankRating: newRating,                    // 레이팅 랭킹은 1판 이상 둔 사람만(필드가 생김)
    lastGame: gameId,
  };
}
/**
 * 대국 종료 + 두 사람 기록 반영을 "같은 트랜잭션"에서.
 * 대국은 playing → finished 로 한 번만 바뀔 수 있으므로 기록도 정확히 한 번만 반영돼요.
 * (트랜잭션 안에서 게임 문서를 읽은 뒤, 쓰기 전에 호출해야 함)
 */
async function finishInTx(tx, gameRef, g, endUpdate) {
  const { fs, F } = acct.fb;
  const bRef = F.doc(fs, 'users', g.black.uid);
  const wRef = F.doc(fs, 'users', g.white.uid);
  const b = (await tx.get(bRef)).data();
  const w = (await tx.get(wRef)).data();
  const [rb, rw] = endUpdate.winner === 'draw' ? ['draw', 'draw']
    : endUpdate.winner === 'B' ? ['win', 'loss'] : ['loss', 'win'];
  const dB = eloDelta(b.rating, w.rating, rb === 'win' ? 1 : rb === 'draw' ? 0.5 : 0);
  tx.update(bRef, recordUpdate(b, rb, b.rating + dB, gameRef.id));
  tx.update(wRef, recordUpdate(w, rw, w.rating - dB, gameRef.id)); // 합이 0이 되게
  tx.update(gameRef, { ...endUpdate, resultApplied: true });
}

function boardFromMoves(moves) {
  const b = newBoard();
  moves.forEach((idx, i) => { b[Math.floor(idx / N)][idx % N] = i % 2 === 0 ? BLACK : WHITE; });
  return b;
}
/** 남은 시간(ms). 차례가 시작된 서버 시각(lastMoveAt) 기준 */
function onlineTimeLeft() {
  const g = online.g;
  if (!g || g.status !== 'playing') return MOVE_LIMIT_MS;
  return MOVE_LIMIT_MS - (serverNow() - tsMs(g.lastMoveAt));
}

function enterOnlineGame(gameId) {
  if (online.mode === 'game' && online.gameId === gameId) return;
  const { fs, F } = acct.fb;
  const wasQueue = online.mode === 'queue';
  clearOnline();
  stopRoomList();
  if (wasQueue) F.deleteDoc(F.doc(fs, 'matchQueue', acct.user.uid)).catch(() => {});
  online.mode = 'game';
  online.gameId = gameId;
  online.g = null;
  online.ended = false;
  online.claiming = false;
  online.lastReactionAt = 0;
  online.seenMoves = -1;
  online.startRating = acct.profile.rating;

  // 대국 화면 준비 (실제 내용은 첫 스냅샷에서)
  state.online = { gameId };
  state.inGame = true;
  state.over = false;
  state.sending = false;
  state.board = newBoard();
  state.moves = [];
  state.winLine = null;
  state.preview = null;
  state.hover = null;
  state.aiBusy = false;
  setGameChrome(true);
  $('vsLabel').textContent = '온라인';
  $('oppName').textContent = '…';
  $('meName').textContent = acct.profile.name;
  $('emojiBar').querySelectorAll('button').forEach((b) => { b.disabled = false; });
  show('game');
  playSound(BLACK); setTimeout(() => playSound(WHITE), 140);

  const gameRef = F.doc(fs, 'games', gameId);
  online.unsubs.push(F.onSnapshot(gameRef, (snap) => {
    // 관리자가 대국 문서를 지웠으면 로비로
    if (!snap.exists()) {
      if (!snap.metadata.fromCache && online.gameId === gameId) {
        leaveOnlineGame();
        openModal('🧹', '대국이 정리됐어요', '관리자가 이 대국 기록을 지웠어요.', [{ label: '확인', fn: closeModal }]);
      }
      return;
    }
    const g = snap.data({ serverTimestamps: 'estimate' });
    // 아직 서버가 확인하지 않은 로컬 쓰기(거부될 수도 있음)가 섞인 스냅샷에서는 대국 종료를 판단하지 않음
    if (g) applyGameSnapshot(g, snap.metadata.hasPendingWrites);
  }, (e) => { $('status').textContent = koError(e); }));

  // 하트비트: 10초마다 + 화면으로 돌아왔을 때 즉시
  const beat = () => {
    if (online.mode !== 'game' || !online.g || online.g.status !== 'playing') return;
    F.updateDoc(gameRef, { ['hb.' + acct.user.uid]: F.serverTimestamp() }).catch(() => {});
  };
  online.timers.push(setInterval(beat, GAME_HB_MS));
  const onVisible = () => { if (document.visibilityState === 'visible') beat(); };
  document.addEventListener('visibilitychange', onVisible);
  online.unsubs.push(() => document.removeEventListener('visibilitychange', onVisible));
  // 남은 시간 표시 + 시간패/연결 끊김 감시
  online.timers.push(setInterval(tickOnline, 250));
  syncClock().catch(() => {});
}

function applyGameSnapshot(g, pending = false) {
  const myUid = acct.user.uid;
  const first = !online.g;
  online.g = g;
  const iAmBlack = g.black.uid === myUid;
  const me = iAmBlack ? g.black : g.white;
  const opp = iAmBlack ? g.white : g.black;
  state.online = { gameId: online.gameId, myChar: iAmBlack ? 'B' : 'W', oppUid: opp.uid };
  state.myColor = iAmBlack ? BLACK : WHITE;
  if (first) {
    $('meName').textContent = me.name;
    $('oppName').textContent = opp.name;
    $('meStone').className = 'stone ' + (iAmBlack ? 'b' : 'w');
    $('aiStone').className = 'stone ' + (iAmBlack ? 'w' : 'b');
    $('vsLabel').textContent = g.mode === 'room' ? `방 #${g.roomCode}` : '빠른 대전';
  }

  // 판 다시 그리기 (수가 늘었으면)
  if (g.moves.length !== online.seenMoves) {
    const prev = online.seenMoves;
    online.seenMoves = g.moves.length;
    state.board = boardFromMoves(g.moves);
    state.moves = g.moves.map((idx, i) => [Math.floor(idx / N), idx % N, i % 2 === 0 ? BLACK : WHITE]);
    state.preview = null;
    const last = state.moves[state.moves.length - 1];
    // 상대 수가 오면 효과음 (내 수는 보낼 때 이미 소리 냄)
    if (!first && prev >= 0 && last && last[2] !== state.myColor) playSound(last[2]);
  }
  state.turn = colorOf(g.turn);

  // 이모지 반응
  if (g.reaction && tsMs(g.reaction.at) > online.lastReactionAt) {
    online.lastReactionAt = tsMs(g.reaction.at);
    if (!first) showReaction(g.reaction.by === myUid ? 'reactMe' : 'reactOpp', g.reaction.emoji);
  }

  if (g.status === 'finished' && !online.ended && !pending) onOnlineEnd(g);
  updateStatus();
  tickOnline();
  draw();
}

function tickOnline() {
  const g = online.g;
  if (online.mode !== 'game' || !g) return;
  const clockEl = $('clock');
  if (g.status !== 'playing') {
    clockEl.textContent = '';
    $('claimBtn').classList.add('hidden');
    return;
  }
  const left = onlineTimeLeft();
  const mine = g.turn === state.online.myChar;
  const sec = Math.max(0, Math.ceil(left / 1000));
  clockEl.textContent = `⏱ ${mine ? '내' : '상대'} 남은 시간 ${sec}초`;
  clockEl.classList.toggle('mine', mine);
  clockEl.classList.toggle('warn', sec <= 10);

  // 시간 초과: 규칙이 허용하는 시점(62초)이 지나면 어느 쪽 클라이언트든 시간패 처리
  // (시계 보정 오차를 감안해 규칙 기준보다 1.5초 늦게 요청)
  if (left < -MOVE_GRACE_MS - 1500) claimEnd('timeout');

  // 상대 연결 끊김 버튼
  const oppHb = tsMs(g.hb && g.hb[state.online.oppUid]);
  const gone = oppHb && serverNow() - oppHb > DISCONNECT_MS + 2000;
  $('claimBtn').classList.toggle('hidden', !gone);
}

async function submitOnlineMove(r, c) {
  const { fs, F } = acct.fb;
  const gameRef = F.doc(fs, 'games', online.gameId);
  const idx = r * N + c;
  const myChar = state.online.myChar;
  // 먼저 화면에 표시(서버 응답 전)
  state.sending = true;
  state.board[r][c] = state.myColor;
  state.moves.push([r, c, state.myColor]);
  state.preview = null;
  playSound(state.myColor);
  updateStatus();
  draw();
  try {
    await F.runTransaction(fs, async (tx) => {
      const s = await tx.get(gameRef);
      const g = s.data();
      if (!g || g.status !== 'playing') throw userError('이미 끝난 대국이에요.');
      if (g.turn !== myChar) throw userError('내 차례가 아니에요.');
      if (g.moves.includes(idx)) throw userError('이미 돌이 있는 자리예요.');
      const moves = [...g.moves, idx];
      const st = F.serverTimestamp();
      const upd = { moves, lastMoveAt: st, ['hb.' + acct.user.uid]: st };
      if (findWin(boardFromMoves(moves), r, c)) {
        await finishInTx(tx, gameRef, g, { ...upd, status: 'finished', winner: myChar, endReason: 'five', endedAt: st });
      } else if (moves.length >= N * N) {
        await finishInTx(tx, gameRef, g, { ...upd, status: 'finished', winner: 'draw', endReason: 'full', endedAt: st });
      } else {
        upd.turn = myChar === 'B' ? 'W' : 'B';
        tx.update(gameRef, upd);
      }
    });
    state.sending = false;
  } catch (e) {
    state.sending = false;
    // 서버 상태로 되돌리기
    online.seenMoves = -1;
    if (online.g) applyGameSnapshot(online.g);
    $('status').textContent = e.code === 'permission-denied' ? '시간이 초과됐어요.' : koError(e);
    return;
  }
  updateStatus();
}

/** 대국 종료 요청: 'resign' | 'timeout' | 'disconnect' (트랜잭션으로 서버 상태 확인 후) */
async function claimEnd(kind) {
  if (online.claiming || online.mode !== 'game') return;
  online.claiming = true;
  const { fs, F } = acct.fb;
  const gameRef = F.doc(fs, 'games', online.gameId);
  const myChar = state.online.myChar;
  const oppChar = myChar === 'B' ? 'W' : 'B';
  try {
    await F.runTransaction(fs, async (tx) => {
      const g = (await tx.get(gameRef)).data();
      if (!g || g.status !== 'playing') return; // 이미 끝남
      const winner = kind === 'resign' ? oppChar
        : kind === 'timeout' ? (g.turn === 'B' ? 'W' : 'B')
        : myChar; // disconnect
      await finishInTx(tx, gameRef, g, { status: 'finished', winner, endReason: kind, endedAt: F.serverTimestamp() });
    });
  } catch (e) {
    // 시계 오차로 규칙보다 조금 이르면 거부됨 → 잠시 후 다시 시도
    if (kind !== 'timeout') openModal('⚠️', '처리하지 못했어요', escapeHtml(koError(e)), [{ label: '확인', fn: closeModal }]);
    await new Promise((res) => setTimeout(res, 1500));
  } finally {
    online.claiming = false;
  }
}

function confirmOnlineResign() {
  openModal('🏳️', '기권할까요?', '기권하면 상대의 승리로 기록돼요.', [
    { label: '계속 두기', ghost: true, fn: closeModal },
    { label: '기권', fn: () => { closeModal(); claimEnd('resign'); } },
  ]);
}

function onOnlineEnd(g) {
  online.ended = true;
  state.over = true;
  state.inGame = false;
  state.sending = false;
  const myChar = state.online.myChar;
  const result = g.winner === 'draw' ? 'draw' : g.winner === myChar ? 'win' : 'loss';
  if (g.endReason === 'five' && state.moves.length) {
    const [lr, lc] = state.moves[state.moves.length - 1];
    state.winLine = findWin(state.board, lr, lc);
  }
  $('resignBtn').classList.add('hidden');
  $('claimBtn').classList.add('hidden');
  $('lobbyBtn').classList.remove('hidden');
  $('rematchBtn').classList.remove('hidden');
  $('emojiBar').querySelectorAll('button').forEach((b) => { b.disabled = false; });

  const T = {
    five:       { win: ['🎉', '승리!', '5목을 완성했어요.'], loss: ['😵', '패배…', '상대가 5목을 완성했어요.'] },
    timeout:    { win: ['⏰', '승리!', '상대가 제한시간(60초)을 넘겼어요.'], loss: ['⏰', '시간패', '제한시간(60초)을 넘겼어요.'] },
    resign:     { win: ['🏳️', '승리!', '상대가 기권했어요.'], loss: ['🏳️', '기권패', '이번 판은 기권패로 기록돼요.'] },
    disconnect: { win: ['🔌', '승리!', '상대 연결이 끊겨 승리 처리됐어요.'], loss: ['🔌', '패배', '연결이 끊겨 패배 처리됐어요.'] },
  };
  const [big, title, text] = result === 'draw'
    ? ['🤝', '무승부', '판이 가득 찼어요.']
    : (T[g.endReason] || T.five)[result];
  if (result === 'win' || result === 'loss') playSound(result === 'win' ? WHITE : BLACK);
  const endedId = online.gameId;
  // 결과가 반영된 내 기록을 다시 읽어 레이팅 변화 표시
  const ratingLine = refreshProfile().then(() => {
    const before = online.startRating;
    const after = acct.profile.rating;
    if (typeof before !== 'number' || !g.resultApplied) return '';
    const d = after - before;
    return `<br>레이팅 <b>${before} → ${after}</b> (${d >= 0 ? '+' : ''}${d}) · ${acct.profile.wins}승 ${acct.profile.losses}패 ${acct.profile.draws}무`;
  }).catch(() => '');
  setTimeout(async () => {
    const extra = await ratingLine;
    if (endedId !== state.online?.gameId) return;
    openModal(big, title, `${escapeHtml(text)}<br>${escapeHtml(g.black.name)}(흑) vs ${escapeHtml(g.white.name)}(백) · ${g.moves.length}수${extra}`, [
      { label: '로비로', ghost: true, fn: () => { closeModal(); leaveOnlineGame(); } },
      { label: '다시 매칭', fn: () => { closeModal(); rematch(); } },
    ]);
  }, g.endReason === 'five' ? 650 : 150);
}

function leaveOnlineGame() {
  clearOnline();
  online.gameId = null;
  online.g = null;
  state.online = null;
  state.inGame = false;
  show('setup');
}
function rematch() {
  leaveOnlineGame();
  startQuickMatch();
}

let reactionCooldown = 0;
async function sendReaction(emoji) {
  if (online.mode !== 'game' || !EMOJIS.includes(emoji) || Date.now() < reactionCooldown) return;
  reactionCooldown = Date.now() + 2000;
  const bar = $('emojiBar').querySelectorAll('button');
  bar.forEach((b) => { b.disabled = true; });
  setTimeout(() => bar.forEach((b) => { b.disabled = false; }), 2000);
  const { fs, F } = acct.fb;
  try {
    await F.updateDoc(F.doc(fs, 'games', online.gameId), {
      reaction: { by: acct.user.uid, emoji, at: F.serverTimestamp() },
    });
  } catch (e) {
    // 끝난 대국에는 보낼 수 없음 → 내 화면에만 표시
    showReaction('reactMe', emoji);
  }
}
function showReaction(elId, emoji) {
  const el = $(elId);
  el.textContent = emoji;
  el.classList.remove('pop');
  void el.offsetWidth; // 애니메이션 다시 시작
  el.classList.add('pop');
}

/** 로그인 직후: 진행 중인 대국이 있으면 다시 들어가기(새로고침·재접속 대비) */
async function resumeActiveGame() {
  if (!acct.profile || online.mode) return;
  const { fs, F } = acct.fb;
  try {
    const qs = await F.getDocs(F.query(F.collection(fs, 'games'),
      F.where('players', 'array-contains', acct.user.uid), F.where('status', '==', 'playing'), F.limit(5)));
    if (!qs.size || online.mode) return;
    await syncClock().catch(() => {});
    const games = qs.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => tsMs(b.lastMoveAt) - tsMs(a.lastMoveAt));
    const recent = games.find((g) => serverNow() - tsMs(g.lastMoveAt) < 10 * 60 * 1000);
    // 오래 방치된 대국은 시간패로 정리(규칙상 62초가 지나면 어느 참가자든 가능)
    for (const g of games) {
      if (g === recent || serverNow() - tsMs(g.lastMoveAt) < MOVE_LIMIT_MS + MOVE_GRACE_MS + 3000) continue;
      const ref = F.doc(fs, 'games', g.id);
      F.runTransaction(fs, async (tx) => {
        const cur = (await tx.get(ref)).data();
        if (!cur || cur.status !== 'playing') return;
        await finishInTx(tx, ref, cur, { status: 'finished', winner: cur.turn === 'B' ? 'W' : 'B', endReason: 'timeout', endedAt: F.serverTimestamp() });
      }).catch(() => {});
    }
    if (recent) enterOnlineGame(recent.id);
  } catch (e) {
    console.warn('진행 중인 대국 확인 실패', e);
  }
}

async function leaveOnline() {
  if (online.mode === 'queue') await cancelQuickMatch();
  if (online.mode === 'room') await closeRoom();
  clearOnline();
  online.gameId = null;
  if (state.online) { state.online = null; state.inGame = false; }
}

// ---------- 버튼 ----------
$('quickBtn').onclick = (e) => { e.preventDefault(); startQuickMatch(); };
$('makeRoomBtn').onclick = (e) => { e.preventDefault(); createRoom(); };
$('codeForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('codeBtn').disabled = true;
  await joinRoom($('codeInput').value.trim());
  $('codeBtn').disabled = false;
});
$('codeInput').addEventListener('input', () => {
  $('codeInput').value = $('codeInput').value.replace(/\D/g, '').slice(0, 4);
});
$('waitCancel').onclick = cancelQuickMatch;
$('roomClose').onclick = closeRoom;
$('lobbyBtn').onclick = leaveOnlineGame;
$('rematchBtn').onclick = rematch;
$('claimBtn').onclick = () => {
  openModal('🔌', '승리 처리할까요?', '상대의 연결이 30초 넘게 끊겼어요. 이 대국을 내 승리로 끝낼까요?', [
    { label: '조금 더 기다리기', ghost: true, fn: closeModal },
    { label: '승리 처리', fn: () => { closeModal(); claimEnd('disconnect'); } },
  ]);
};
$('emojiBar').querySelectorAll('button').forEach((b) => { b.onclick = () => sendReaction(b.dataset.emoji); });
$('onlineLoginBtn').onclick = () => { setAuthMode('login'); show('auth'); };

// =====================================================================
// 관리자 모드
// =====================================================================
// 관리자 지정: Firestore 콘솔에서 admins/{관리자 UID} 문서를 직접 만들어요(앱에서는 만들 수 없음).
// 할 수 있는 일: 회원 목록 · 레이팅/전적 초기화 · AI 기록 초기화 · 대국 기록 삭제 · 계정 정리(+아이디 풀기) · 정리 취소
// 할 수 없는 일: 로그인 계정(Authentication) 삭제 → 서버 코드(유료 Blaze 플랜)가 필요해서 콘솔에서 직접

const admin = { users: [], blocked: [], selectedUid: null, busy: false, req: 0 };
const ZERO_AI = () => ({ easy: { w: 0, l: 0, d: 0 }, normal: { w: 0, l: 0, d: 0 }, hard: { w: 0, l: 0, d: 0 } });

async function checkAdmin() {
  acct.isAdmin = false;
  if (!acct.user) return;
  const { fs, F } = acct.fb;
  try { acct.isAdmin = (await F.getDoc(F.doc(fs, 'admins', acct.user.uid))).exists(); }
  catch (_) { acct.isAdmin = false; } // 규칙이 아직 옛 버전이면 읽기 거부 → 관리자 아님
}

function fmtDateTime(ts) {
  const t = ts && ts.toDate ? ts.toDate() : null;
  if (!t) return '-';
  return `${t.getFullYear()}.${t.getMonth() + 1}.${t.getDate()} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
}
function fmtAgo(ts) {
  const ms = tsMs(ts);
  if (!ms) return '-';
  const m = Math.floor((Date.now() - ms) / 60000);
  if (m < 1) return '방금';
  if (m < 60) return `${m}분 전`;
  if (m < 60 * 24) return `${Math.floor(m / 60)}시간 전`;
  return `${Math.floor(m / 1440)}일 전`;
}
const selectedUser = () => admin.users.find((u) => u.uid === admin.selectedUid) || null;

async function renderAdmin() {
  if (!acct.isAdmin) { show('setup'); return; }
  const req = ++admin.req;
  const { fs, F } = acct.fb;
  try {
    const [us, bs] = await Promise.all([
      F.getDocs(F.query(F.collection(fs, 'users'), F.orderBy('createdAt', 'desc'), F.limit(500))),
      F.getDocs(F.collection(fs, 'blocked')),
    ]);
    if (req !== admin.req) return;
    admin.users = us.docs.map((d) => ({ uid: d.id, ...d.data() }));
    admin.blocked = bs.docs.map((d) => ({ uid: d.id, ...d.data() }))
      .sort((a, b) => tsMs(b.at) - tsMs(a.at));
    renderAdminUsers();
    renderAdminDetail();
    renderAdminBlocked();
  } catch (e) {
    if (req !== admin.req) return;
    $('adUserList').innerHTML = `<div class="empty">${escapeHtml(e.code === 'permission-denied'
      ? '권한이 없어요. 새 firestore.rules를 게시했는지 확인해 주세요.' : koError(e))}</div>`;
  }
}

function renderAdminUsers() {
  const q = $('adSearch').value.trim().toLowerCase();
  const rows = admin.users.filter((u) => !q || (u.name || '').toLowerCase().includes(q));
  $('adCount').textContent = `회원 ${admin.users.length}명` + (q ? ` · 검색 결과 ${rows.length}명` : '');
  if (!rows.length) {
    $('adUserList').innerHTML = `<div class="empty">${q ? '찾는 이름이 없어요.' : '아직 가입한 사람이 없어요.'}</div>`;
    return;
  }
  $('adUserList').innerHTML = `<table><thead><tr><th>#</th><th>이름</th><th>레이팅</th><th>승-패-무</th><th>AI</th><th>접속</th></tr></thead>
    <tbody>${rows.map((u, i) => `<tr data-uid="${escapeHtml(u.uid)}" class="${u.uid === admin.selectedUid ? 'sel' : ''}">
      <td>${i + 1}</td><td title="${escapeHtml(u.name)}">${escapeHtml(u.name)}${u.uid === acct.user.uid ? ' (나)' : ''}</td>
      <td>${u.rating}</td><td>${u.wins}-${u.losses}-${u.draws}</td><td>${u.aiPoints || 0}</td><td>${fmtAgo(u.lastSeen)}</td>
    </tr>`).join('')}</tbody></table>`;
}

function renderAdminDetail() {
  const box = $('adDetail');
  const u = selectedUser();
  box.classList.toggle('hidden', !u);
  if (!u) { box.innerHTML = ''; return; }
  const ai = u.ai || ZERO_AI();
  const aiText = Object.entries(LEVELS).map(([lv, L]) => {
    const r = ai[lv] || { w: 0, l: 0, d: 0 };
    return `${L.label} ${r.w}-${r.l}-${r.d}`;
  }).join(' · ');
  const isMe = u.uid === acct.user.uid;
  box.innerHTML = `
    <div class="rank-head"><h2>👤 ${escapeHtml(u.name)}${isMe ? ' (나)' : ''}</h2>
      <button class="btn ghost small" data-act="close">닫기</button></div>
    <dl class="kv">
      <dt>UID</dt><dd><code>${escapeHtml(u.uid)}</code><button class="btn ghost small" data-copy="${escapeHtml(u.uid)}">복사</button></dd>
      <dt>내부 이메일</dt><dd><code>${escapeHtml(emailForKey(u.nameKey))}</code><button class="btn ghost small" data-copy="${escapeHtml(emailForKey(u.nameKey))}">복사</button></dd>
      <dt>가입일</dt><dd>${fmtDateTime(u.createdAt)}</dd>
      <dt>최근 접속</dt><dd>${u.lastSeen ? `${fmtDateTime(u.lastSeen)} (${fmtAgo(u.lastSeen)})` : '-'}</dd>
      <dt>레이팅</dt><dd>${u.rating}</dd>
      <dt>온라인 전적</dt><dd>${u.wins}승 ${u.losses}패 ${u.draws}무 · ${u.games}판 · 승률 ${pct(u.wins, u.games)}</dd>
      <dt>AI 대전</dt><dd>${aiText} · 승점 ${u.aiPoints || 0}</dd>
    </dl>
    <div class="admin-actions">
      <button class="btn ghost" data-act="resetOnline">🔄 레이팅·온라인 전적 초기화</button>
      <button class="btn ghost" data-act="resetAi">🤖 AI 기록 초기화</button>
      <button class="btn ghost" data-act="games">🗑 대국 기록 지우기</button>
      <button class="btn ghost danger" data-act="cleanup" ${isMe ? 'disabled title="내 계정은 정리할 수 없어요"' : ''}>🚫 계정 정리</button>
    </div>
    <div class="err" id="adErr" role="alert"></div>`;
  box.querySelectorAll('button').forEach((b) => { if (admin.busy) b.disabled = true; });
}

function renderAdminBlocked() {
  const list = $('adBlocked');
  if (!admin.blocked.length) { list.innerHTML = '<li class="empty">정리된 계정이 없어요.</li>'; return; }
  list.innerHTML = admin.blocked.map((b) => `<li>
      <span class="r-name">${escapeHtml(b.name || '(이름 없음)')}</span>
      <span class="r-meta">${fmtDateTime(b.at)} · <code>${escapeHtml(b.nameKey ? emailForKey(b.nameKey) : b.uid)}</code></span>
      <button class="btn ghost small" data-unblock="${escapeHtml(b.uid)}">정리 취소</button>
    </li>`).join('');
}

/** 확인 모달 → 실행 → 결과 안내 */
function adminConfirm(big, title, html, label, run) {
  openModal(big, title, html, [
    { label: '취소', ghost: true, fn: closeModal },
    { label, fn: async () => {
      const opts = { withFinished: !!($('adWithFinished') && $('adWithFinished').checked) };
      closeModal();
      admin.busy = true;
      renderAdminDetail();
      try {
        const msg = await run(opts);
        await renderAdmin();
        openModal('✅', '완료', msg, [{ label: '확인', fn: closeModal }]);
      } catch (e) {
        console.error(e);
        openModal('⚠️', '실패', escapeHtml(e.code === 'permission-denied'
          ? '권한이 없어요. 새 firestore.rules를 게시했는지 확인해 주세요.' : koError(e)), [{ label: '확인', fn: closeModal }]);
      } finally {
        admin.busy = false;
        renderAdminDetail();
      }
    } },
  ]);
}

async function deleteRefs(refs) {
  const { fs, F } = acct.fb;
  for (let i = 0; i < refs.length; i += 100) {
    const batch = F.writeBatch(fs);
    refs.slice(i, i + 100).forEach((r) => batch.delete(r));
    await batch.commit();
  }
}
/** 이 사람이 참가한 대국 삭제. which: 'all' | 'playing' */
async function deleteGamesOf(uid, which) {
  const { fs, F } = acct.fb;
  const qs = await F.getDocs(F.query(F.collection(fs, 'games'), F.where('players', 'array-contains', uid)));
  const docs = qs.docs.filter((d) => which === 'all' || d.data().status === 'playing');
  await deleteRefs(docs.map((d) => d.ref));
  return docs.length;
}

function adminAction(act) {
  const u = selectedUser();
  if (!u || admin.busy) return;
  const { fs, F } = acct.fb;
  const ref = F.doc(fs, 'users', u.uid);
  const who = `<b>${escapeHtml(u.name)}</b>`;
  if (act === 'resetOnline') {
    adminConfirm('🔄', '레이팅·온라인 전적 초기화', `${who} 님의 레이팅을 1000점으로, 온라인 승·패·무를 0으로 되돌려요. 레이팅·승률 랭킹에서도 빠져요.<br>대국 기록은 남아요.`,
      '초기화', async () => {
        await F.updateDoc(ref, { rating: 1000, wins: 0, losses: 0, draws: 0, games: 0, rankWR: -1, rankRating: F.deleteField() });
        return `${who} 님의 레이팅과 온라인 전적을 초기화했어요.`;
      });
  } else if (act === 'resetAi') {
    adminConfirm('🤖', 'AI 기록 초기화', `${who} 님의 AI 대전 승·패·무와 승점을 모두 0으로 되돌려요.`,
      '초기화', async () => {
        await F.updateDoc(ref, { ai: ZERO_AI(), aiPoints: 0 });
        return `${who} 님의 AI 기록을 초기화했어요.`;
      });
  } else if (act === 'games') {
    adminConfirm('🗑', '대국 기록 지우기', `${who} 님이 둔 온라인 대국 기록을 모두 지워요. <b>상대방의 "최근 대국"에서도 사라져요.</b><br>진행 중인 대국도 함께 끝나요. 레이팅·전적 숫자는 그대로예요.`,
      '지우기', async () => {
        const n = await deleteGamesOf(u.uid, 'all');
        return n ? `대국 기록 ${n}개를 지웠어요.` : '지울 대국 기록이 없었어요.';
      });
  } else if (act === 'cleanup') {
    if (u.uid === acct.user.uid) return;
    adminConfirm('🚫', '계정 정리', `${who} 님의 프로필·전적·랭킹 기록을 지우고, 아이디를 풀어 줘요.<br>
      이 사람은 로그인해도 앱을 쓸 수 없게 돼요. (아래 "정리된 계정"에서 취소 가능)
      <label class="check"><input type="checkbox" id="adWithFinished"> 끝난 대국 기록도 지우기</label>`,
      '정리하기', async ({ withFinished }) => {
        const n = await deleteGamesOf(u.uid, withFinished ? 'all' : 'playing');
        const rooms = await F.getDocs(F.query(F.collection(fs, 'rooms'), F.where('hostUid', '==', u.uid)));
        const batch = F.writeBatch(fs);
        rooms.docs.forEach((d) => batch.delete(d.ref));
        batch.delete(F.doc(fs, 'matchQueue', u.uid));
        batch.delete(F.doc(fs, 'usernames', u.nameKey));
        batch.delete(ref);
        batch.set(F.doc(fs, 'blocked', u.uid), { name: u.name, nameKey: u.nameKey, by: acct.user.uid, at: F.serverTimestamp() });
        await batch.commit();
        admin.selectedUid = null;
        return `${who} 님의 계정을 정리했어요.${n ? ` (대국 ${n}개 삭제)` : ''}<br><br>
          같은 아이디를 다른 사람이 쓰게 하려면 Firebase 콘솔 → Authentication → 사용자에서
          <code>${escapeHtml(emailForKey(u.nameKey))}</code> 계정도 삭제해 주세요.`;
      });
  }
}

$('adRefresh').onclick = () => renderAdmin();
$('adSearch').addEventListener('input', renderAdminUsers);
$('adUserList').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-uid]');
  if (!tr) return;
  admin.selectedUid = tr.dataset.uid === admin.selectedUid ? null : tr.dataset.uid;
  renderAdminUsers();
  renderAdminDetail();
  if (admin.selectedUid) $('adDetail').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
});
$('adDetail').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || b.disabled) return;
  if (b.dataset.copy) {
    navigator.clipboard.writeText(b.dataset.copy)
      .then(() => { b.textContent = '복사됨'; setTimeout(() => { b.textContent = '복사'; }, 1200); })
      .catch(() => { $('adErr').textContent = '복사하지 못했어요. 직접 선택해서 복사해 주세요.'; });
    return;
  }
  if (b.dataset.act === 'close') { admin.selectedUid = null; renderAdminUsers(); renderAdminDetail(); return; }
  adminAction(b.dataset.act);
});
$('adBlocked').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-unblock]');
  if (!b || admin.busy) return;
  const target = admin.blocked.find((x) => x.uid === b.dataset.unblock);
  const name = `<b>${escapeHtml((target && target.name) || '이 사람')}</b>`;
  adminConfirm('↩️', '정리 취소', `${name} 님이 다시 로그인하면 <b>기록 0인 새 프로필</b>로 시작해요. (지운 기록은 돌아오지 않아요)<br>
    그 사이 같은 아이디를 다른 사람이 가져갔다면 로그인해도 쓸 수 없어요.`,
    '정리 취소', async () => {
      const { fs, F } = acct.fb;
      await F.deleteDoc(F.doc(fs, 'blocked', b.dataset.unblock));
      return `${name} 님의 정리를 취소했어요.`;
    });
});

// =====================================================================
// 시작
// =====================================================================
if (db.lastName) nameInput.value = db.lastName;
renderAccount();
initAccount();
// 서버 응답이 늦어도 AI 대전은 바로 할 수 있게
setTimeout(() => { if (!currentView) show('setup'); }, 5000);

// 테스트용 훅
window.__omok = {
  state, chooseMove, findWin, newBoard, scoreCell, get db() { return db; },
  acct, displayId, idKey, validateId, emailForKey, keyFromEmail, base32Encode,
};
