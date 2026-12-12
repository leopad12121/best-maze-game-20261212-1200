// LANTERNDEEP — The Sunken Maze.
// A lantern-bearer descends through flooded, shifting labyrinths. Each depth
// is a freshly carved maze: find the brass key, gather the drowned shards,
// mind the patrolling wisps, and reach the lit gate before your oil runs dry.
// The map at the right fills in only where your lantern has actually been.
//
// Controls: WASD / arrow keys to walk, Shift or Space to dash (burns oil),
// mouse click on a corridor to pathfind there, P pause, M mute, R restart.
// Deterministic with ?seed=N. Screenshot staging with ?shot=title|play|deep|win.

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const W = 1280, H = 720;
const params = new URLSearchParams(location.search);
const SHOT = params.get('shot');
let seedBase = (parseInt(params.get('seed') || '0', 10) >>> 0) || ((Math.random() * 2 ** 31) >>> 0);

// ---------- deterministic rng ----------
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- audio: tiny synth, no files ----------
let audioCtx = null, muted = false;
function beep(freq, dur, type = 'sine', gain = 0.08, slide = 0) {
  if (muted || SHOT) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const t = audioCtx.currentTime;
    const osc = audioCtx.createOscillator(), g = audioCtx.createGain();
    osc.type = type; osc.frequency.setValueAtTime(freq, t);
    if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t + dur);
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(audioCtx.destination);
    osc.start(t); osc.stop(t + dur + 0.02);
  } catch (e) { /* audio is decoration */ }
}
const sfx = {
  step: () => beep(180 + Math.random() * 40, 0.05, 'triangle', 0.015),
  shard: (n) => beep(660 + n * 90, 0.18, 'sine', 0.07, 240),
  key: () => { beep(523, 0.14, 'triangle', 0.08); setTimeout(() => beep(784, 0.22, 'triangle', 0.08), 110); },
  gate: () => { beep(392, 0.3, 'triangle', 0.09); setTimeout(() => beep(587, 0.4, 'triangle', 0.09), 160); },
  hurt: () => beep(220, 0.3, 'sawtooth', 0.06, -140),
  dash: () => beep(320, 0.16, 'sine', 0.04, 380),
  win: () => [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => beep(f, 0.35, 'triangle', 0.08), i * 140)),
  lose: () => [392, 330, 262, 196].forEach((f, i) => setTimeout(() => beep(f, 0.4, 'triangle', 0.07), i * 170)),
};

// ---------- maze generation: recursive backtracker + braiding ----------
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
function generateMaze(cols, rows, rng) {
  // grid cells; walls as bitmask per cell: 1=N 2=E 4=S 8=W (wall present)
  const walls = new Uint8Array(cols * rows).fill(15);
  const seen = new Uint8Array(cols * rows);
  const stack = [0]; seen[0] = 1;
  const bit = (dx, dy) => (dy === -1 ? 1 : dx === 1 ? 2 : dy === 1 ? 4 : 8);
  while (stack.length) {
    const cur = stack[stack.length - 1];
    const cx = cur % cols, cy = (cur / cols) | 0;
    const options = [];
    for (const [dx, dy] of DIRS) {
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      if (!seen[ny * cols + nx]) options.push([nx, ny, dx, dy]);
    }
    if (!options.length) { stack.pop(); continue; }
    const [nx, ny, dx, dy] = options[(rng() * options.length) | 0];
    walls[cur] &= ~bit(dx, dy);
    walls[ny * cols + nx] &= ~bit(-dx, -dy);
    seen[ny * cols + nx] = 1;
    stack.push(ny * cols + nx);
  }
  // braid: knock out ~14% of remaining interior walls so loops exist and
  // a wisp in a corridor is a detour, not a dead end for the whole run.
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const i = y * cols + x;
    if (x + 1 < cols && (walls[i] & 2) && rng() < 0.14) { walls[i] &= ~2; walls[i + 1] &= ~8; }
    if (y + 1 < rows && (walls[i] & 4) && rng() < 0.14) { walls[i] &= ~4; walls[i + cols] &= ~1; }
  }
  return walls;
}
function neighbours(walls, cols, rows, x, y) {
  const w = walls[y * cols + x], out = [];
  if (!(w & 1) && y > 0) out.push([x, y - 1]);
  if (!(w & 2) && x + 1 < cols) out.push([x + 1, y]);
  if (!(w & 4) && y + 1 < rows) out.push([x, y + 1]);
  if (!(w & 8) && x > 0) out.push([x - 1, y]);
  return out;
}
function bfs(walls, cols, rows, sx, sy) {
  const dist = new Int32Array(cols * rows).fill(-1);
  const prev = new Int32Array(cols * rows).fill(-1);
  const q = [sy * cols + sx]; dist[q[0]] = 0;
  for (let head = 0; head < q.length; head++) {
    const cur = q[head], cx = cur % cols, cy = (cur / cols) | 0;
    for (const [nx, ny] of neighbours(walls, cols, rows, cx, cy)) {
      const ni = ny * cols + nx;
      if (dist[ni] === -1) { dist[ni] = dist[cur] + 1; prev[ni] = cur; q.push(ni); }
    }
  }
  return { dist, prev };
}
function pathTo(prev, cols, tx, ty) {
  const path = []; let cur = ty * cols + tx;
  while (cur !== -1) { path.push([cur % cols, (cur / cols) | 0]); cur = prev[cur]; }
  return path.reverse();
}

// ---------- game state ----------
const DEPTHS = [
  { cols: 15, rows: 11, wisps: 1, shards: 4, oil: 95,  name: 'The Shallows' },
  { cols: 19, rows: 13, wisps: 2, shards: 5, oil: 115, name: 'The Drowned Stair' },
  { cols: 23, rows: 15, wisps: 3, shards: 6, oil: 140, name: 'The Sunken Heart' },
];
const VIEW = { x: 36, y: 84, w: 884, h: 600 };   // maze viewport
const PANEL_X = 948;                              // right-hand map / HUD panel

let state = 'title';   // title | play | paused | win | lose
let depth = 0, totalScore = 0, totalTime = 0, totalSteps = 0;
let level = null, flash = 0, shake = 0, banner = '', bannerT = 0;
let best = null;
try { best = JSON.parse(localStorage.getItem('lanterndeep-best') || 'null'); } catch (e) { best = null; }

function buildLevel(d) {
  const cfg = DEPTHS[d];
  const rng = mulberry32(seedBase + d * 7919);
  const walls = generateMaze(cfg.cols, cfg.rows, rng);
  const start = [0, cfg.rows - 1];
  const { dist } = bfs(walls, cfg.cols, cfg.rows, start[0], start[1]);
  // gate: the farthest reachable cell from the start
  let gate = start, bestD = -1;
  for (let y = 0; y < cfg.rows; y++) for (let x = 0; x < cfg.cols; x++) {
    if (dist[y * cfg.cols + x] > bestD) { bestD = dist[y * cfg.cols + x]; gate = [x, y]; }
  }
  // key: far from both start and gate, so the route bends back on itself
  const fromGate = bfs(walls, cfg.cols, cfg.rows, gate[0], gate[1]).dist;
  let key = start, keyScore = -1;
  for (let y = 0; y < cfg.rows; y++) for (let x = 0; x < cfg.cols; x++) {
    const i = y * cfg.cols + x;
    const s = Math.min(dist[i], fromGate[i]) + rng() * 4;
    if (s > keyScore && dist[i] > 4) { keyScore = s; key = [x, y]; }
  }
  const taken = new Set([start, gate, key].map(([x, y]) => y * cfg.cols + x));
  const scatter = (n, minDist) => {
    const out = []; let guard = 0;
    while (out.length < n && guard++ < 4000) {
      const x = (rng() * cfg.cols) | 0, y = (rng() * cfg.rows) | 0, i = y * cfg.cols + x;
      if (taken.has(i) || dist[i] < minDist) continue;
      taken.add(i); out.push([x, y]);
    }
    return out;
  };
  const shards = scatter(cfg.shards, 5).map(([x, y]) => ({ x, y, got: false, phase: rng() * 6.28 }));
  const flasks = scatter(2, 6).map(([x, y]) => ({ x, y, got: false }));
  const wisps = scatter(cfg.wisps, 9).map(([x, y]) => ({
    x, y, px: x, py: y, tx: x, ty: y, t: rng(), speed: 1.15 + d * 0.22 + rng() * 0.25,
    last: -1, phase: rng() * 6.28,
  }));
  const cell = Math.min(VIEW.w / cfg.cols, VIEW.h / cfg.rows);
  return {
    cfg, walls, start, gate, key, shards, flasks, wisps, cell,
    ox: VIEW.x + (VIEW.w - cell * cfg.cols) / 2,
    oy: VIEW.y + (VIEW.h - cell * cfg.rows) / 2,
    player: { x: start[0], y: start[1], px: start[0], py: start[1], face: 1, moving: 0 },
    explored: new Uint8Array(cfg.cols * cfg.rows),
    hasKey: false, shardsGot: 0, oil: cfg.oil, time: 0, steps: 0,
    hearts: 3, invuln: 0, dashCd: 0, path: [], particles: [], ripples: [],
    optimal: bestD, finished: false,
  };
}

function reveal() {
  const { cfg, player, explored } = level;
  const R = 3;
  for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
    const x = player.x + dx, y = player.y + dy;
    if (x < 0 || y < 0 || x >= cfg.cols || y >= cfg.rows) continue;
    if (dx * dx + dy * dy <= R * R + 1) explored[y * cfg.cols + x] = 1;
  }
}
function startRun() {
  depth = 0; totalScore = 0; totalTime = 0; totalSteps = 0;
  level = buildLevel(0); reveal();
  state = 'play'; banner = 'Depth I — ' + DEPTHS[0].name; bannerT = 2.6;
}
function nextDepth() {
  totalScore += levelScore();
  totalTime += level.time; totalSteps += level.steps;
  depth++;
  if (depth >= DEPTHS.length) { finishRun(true); return; }
  level = buildLevel(depth); reveal();
  banner = 'Depth ' + ['I', 'II', 'III'][depth] + ' — ' + DEPTHS[depth].name; bannerT = 2.6;
  state = 'play';
}
function levelScore() {
  if (!level) return 0;
  const shardPts = level.shardsGot * 150;
  const oilPts = Math.round(level.oil) * 4;
  const routePts = Math.max(0, 600 - Math.max(0, level.steps - level.optimal) * 6);
  return 500 + shardPts + oilPts + routePts;
}
function finishRun(won) {
  if (won && level && !level.finished) { /* score already banked per depth */ }
  state = won ? 'win' : 'lose';
  if (won) {
    sfx.win();
    const record = { score: totalScore, time: Math.round(totalTime), steps: totalSteps };
    if (!best || record.score > best.score) {
      best = record;
      try { localStorage.setItem('lanterndeep-best', JSON.stringify(best)); } catch (e) { /* private mode */ }
    }
  } else sfx.lose();
}

// ---------- input ----------
const keys = new Set();
let dashQueued = false;
addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
  if (k === 'm') { muted = !muted; return; }
  if (state === 'title' && (k === 'enter' || k === ' ')) { startRun(); return; }
  if ((state === 'win' || state === 'lose') && (k === 'enter' || k === 'r')) { startRun(); return; }
  if (k === 'p' || k === 'escape') {
    if (state === 'play') state = 'paused'; else if (state === 'paused') state = 'play';
    return;
  }
  if (k === 'r' && (state === 'play' || state === 'paused')) { startRun(); return; }
  if (k === 'shift' || k === ' ') dashQueued = true;
  keys.add(k);
});
addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
canvas.addEventListener('pointerdown', (e) => {
  if (state === 'title' || state === 'win' || state === 'lose') { startRun(); return; }
  if (state !== 'play' || !level) return;
  const rect = canvas.getBoundingClientRect();
  const mx = (e.clientX - rect.left) * (W / rect.width);
  const my = (e.clientY - rect.top) * (H / rect.height);
  const cx = Math.floor((mx - level.ox) / level.cell);
  const cy = Math.floor((my - level.oy) / level.cell);
  const { cfg } = level;
  if (cx < 0 || cy < 0 || cx >= cfg.cols || cy >= cfg.rows) return;
  const { prev, dist } = bfs(level.walls, cfg.cols, cfg.rows, level.player.x, level.player.y);
  if (dist[cy * cfg.cols + cx] > 0) level.path = pathTo(prev, cfg.cols, cx, cy).slice(1);
});

// ---------- update ----------
function tryStep(dx, dy) {
  const { cfg, walls, player } = level;
  const w = walls[player.y * cfg.cols + player.x];
  if (dy === -1 && (w & 1)) return false;
  if (dx === 1 && (w & 2)) return false;
  if (dy === 1 && (w & 4)) return false;
  if (dx === -1 && (w & 8)) return false;
  player.x += dx; player.y += dy;
  if (dx) player.face = dx;
  player.moving = 1;
  level.steps++;
  level.path = level.path.filter(([x, y]) => !(x === player.x && y === player.y));
  reveal(); sfx.step();
  onEnterCell();
  return true;
}
function burst(x, y, colour, n = 14) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * 6.28, v = 30 + Math.random() * 90;
    level.particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 30, life: 0.7, colour });
  }
}
function cellCentre(x, y) {
  return [level.ox + (x + 0.5) * level.cell, level.oy + (y + 0.5) * level.cell];
}
function onEnterCell() {
  const p = level.player;
  for (const s of level.shards) {
    if (!s.got && s.x === p.x && s.y === p.y) {
      s.got = true; level.shardsGot++; level.oil += 6;
      burst(...cellCentre(s.x, s.y), '#ffd97a'); sfx.shard(level.shardsGot);
      banner = 'Shard recovered  (' + level.shardsGot + ' / ' + level.shards.length + ')  +6 oil';
      bannerT = 1.6;
    }
  }
  for (const f of level.flasks) {
    if (!f.got && f.x === p.x && f.y === p.y) {
      f.got = true; level.oil += 22;
      burst(...cellCentre(f.x, f.y), '#ffb84d', 10); sfx.key();
      banner = 'Oil flask  +22'; bannerT = 1.6;
    }
  }
  if (!level.hasKey && level.key[0] === p.x && level.key[1] === p.y) {
    level.hasKey = true;
    burst(...cellCentre(p.x, p.y), '#ffe9a8', 22); sfx.key();
    banner = 'Brass key taken — the gate can open'; bannerT = 2.2;
  }
  if (level.gate[0] === p.x && level.gate[1] === p.y) {
    if (level.hasKey) { sfx.gate(); burst(...cellCentre(p.x, p.y), '#a8ffd8', 30); nextDepth(); }
    else { banner = 'The gate is locked. Find the brass key.'; bannerT = 2.0; }
  }
}
let moveTimer = 0;
function update(dt) {
  flash = Math.max(0, flash - dt * 2.2);
  shake = Math.max(0, shake - dt * 26);
  bannerT = Math.max(0, bannerT - dt);
  if (state !== 'play' || !level) return;
  const L = level;
  L.time += dt;
  L.oil -= dt * (dashQueued ? 2.4 : 1);
  L.invuln = Math.max(0, L.invuln - dt);
  L.dashCd = Math.max(0, L.dashCd - dt);
  if (L.oil <= 0) { L.oil = 0; banner = 'The lantern dies.'; finishRun(false); return; }

  moveTimer -= dt;
  const interval = (dashQueued && L.dashCd <= 0) ? 0.055 : 0.115;
  if (moveTimer <= 0) {
    let dx = 0, dy = 0;
    if (keys.has('a') || keys.has('arrowleft')) dx = -1;
    else if (keys.has('d') || keys.has('arrowright')) dx = 1;
    else if (keys.has('w') || keys.has('arrowup')) dy = -1;
    else if (keys.has('s') || keys.has('arrowdown')) dy = 1;
    if (dx || dy) { L.path = []; if (tryStep(dx, dy)) moveTimer = interval; }
    else if (L.path.length) {
      const [nx, ny] = L.path[0];
      if (tryStep(nx - L.player.x, ny - L.player.y)) moveTimer = interval;
      else L.path = [];
    }
    if (dashQueued && (dx || dy)) { sfx.dash(); L.dashCd = 0.4; }
  }
  dashQueued = false;

  // smooth visual position toward the logical cell
  const p = L.player, k = Math.min(1, dt * 14);
  p.px += (p.x - p.px) * k; p.py += (p.y - p.py) * k;
  p.moving = Math.max(0, p.moving - dt * 6);

  // wisps: wander the corridors, biased toward the lantern when close
  for (const wisp of L.wisps) {
    wisp.t += dt * wisp.speed;
    if (wisp.t >= 1) {
      wisp.t = 0; wisp.px = wisp.tx; wisp.py = wisp.ty; wisp.x = wisp.tx; wisp.y = wisp.ty;
      const opts = neighbours(L.walls, L.cfg.cols, L.cfg.rows, wisp.x, wisp.y)
        .filter(([x, y]) => y * L.cfg.cols + x !== wisp.last);
      const pool = opts.length ? opts : neighbours(L.walls, L.cfg.cols, L.cfg.rows, wisp.x, wisp.y);
      let pick = pool[(Math.random() * pool.length) | 0];
      const near = Math.abs(wisp.x - p.x) + Math.abs(wisp.y - p.y) <= 5;
      if (near && pool.length > 1 && Math.random() < 0.65) {
        const { dist } = bfs(L.walls, L.cfg.cols, L.cfg.rows, p.x, p.y);
        pick = pool.slice().sort((a, b) => dist[a[1] * L.cfg.cols + a[0]] - dist[b[1] * L.cfg.cols + b[0]])[0];
      }
      wisp.last = wisp.y * L.cfg.cols + wisp.x;
      wisp.tx = pick[0]; wisp.ty = pick[1];
    }
    const wx = wisp.px + (wisp.tx - wisp.px) * wisp.t;
    const wy = wisp.py + (wisp.ty - wisp.py) * wisp.t;
    if (L.invuln <= 0 && Math.hypot(wx - p.px, wy - p.py) < 0.45) {
      L.hearts--; L.invuln = 1.6; flash = 1; shake = 7; sfx.hurt();
      burst(...cellCentre(p.x, p.y), '#ff8a7a', 18);
      banner = L.hearts > 0 ? 'A wisp bites the flame!  ' + L.hearts + ' hearts left' : 'The wisps take the light.';
      bannerT = 2.0;
      if (L.hearts <= 0) { finishRun(false); return; }
    }
  }

  for (const pt of L.particles) {
    pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.vy += 160 * dt; pt.life -= dt;
  }
  L.particles = L.particles.filter((pt) => pt.life > 0);
  if (Math.random() < dt * 2.2) {
    L.ripples.push({ x: VIEW.x + Math.random() * VIEW.w, y: VIEW.y + Math.random() * VIEW.h, r: 2, a: 0.25 });
  }
  for (const r of L.ripples) { r.r += dt * 26; r.a -= dt * 0.22; }
  L.ripples = L.ripples.filter((r) => r.a > 0);
}

// ---------- drawing ----------
function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function text(str, x, y, size, colour, align = 'left', weight = '') {
  ctx.font = weight + ' ' + size + 'px Georgia, serif';
  ctx.fillStyle = colour; ctx.textAlign = align; ctx.textBaseline = 'middle';
  ctx.fillText(str, x, y);
}
function fmtTime(s) {
  const m = Math.floor(s / 60), ss = Math.floor(s % 60);
  return m + ':' + String(ss).padStart(2, '0');
}

function drawMaze(now) {
  const L = level, { cfg } = L, cell = L.cell;
  // flooded stone floor
  const grad = ctx.createLinearGradient(0, VIEW.y, 0, VIEW.y + VIEW.h);
  grad.addColorStop(0, '#12233a'); grad.addColorStop(1, '#0a1626');
  ctx.fillStyle = grad;
  roundRect(VIEW.x - 14, VIEW.y - 14, VIEW.w + 28, VIEW.h + 28, 14); ctx.fill();
  ctx.strokeStyle = 'rgba(140,190,230,0.35)'; ctx.lineWidth = 2; ctx.stroke();

  ctx.save();
  ctx.beginPath(); ctx.rect(VIEW.x, VIEW.y, VIEW.w, VIEW.h); ctx.clip();
  // floor tiles, brighter where explored
  for (let y = 0; y < cfg.rows; y++) for (let x = 0; x < cfg.cols; x++) {
    const seen = L.explored[y * cfg.cols + x];
    const checker = (x + y) % 2 === 0;
    ctx.fillStyle = seen ? (checker ? '#1d3a5c' : '#19324f') : (checker ? '#0d1c30' : '#0b1829');
    ctx.fillRect(L.ox + x * cell, L.oy + y * cell, cell + 1, cell + 1);
  }
  for (const r of L.ripples) {
    ctx.strokeStyle = 'rgba(150,210,255,' + r.a.toFixed(3) + ')';
    ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.ellipse(r.x, r.y, r.r, r.r * 0.42, 0, 0, 6.29); ctx.stroke();
  }
  // gate
  const [gx, gy] = cellCentre(L.gate[0], L.gate[1]);
  const gateSeen = L.explored[L.gate[1] * cfg.cols + L.gate[0]];
  if (gateSeen) {
    const pulse = 0.75 + Math.sin(now * 3) * 0.25;
    ctx.fillStyle = L.hasKey ? 'rgba(120,255,200,' + (0.28 * pulse) + ')' : 'rgba(255,190,90,0.16)';
    ctx.beginPath(); ctx.arc(gx, gy, cell * 0.62, 0, 6.29); ctx.fill();
    ctx.strokeStyle = L.hasKey ? '#7dffc4' : '#c9a24d'; ctx.lineWidth = 3;
    ctx.strokeRect(gx - cell * 0.3, gy - cell * 0.38, cell * 0.6, cell * 0.76);
    ctx.beginPath(); ctx.arc(gx, gy - cell * 0.38, cell * 0.3, Math.PI, 0); ctx.stroke();
    text(L.hasKey ? 'OPEN' : 'LOCKED', gx, gy + cell * 0.52, Math.max(9, cell * 0.3), L.hasKey ? '#a8ffd8' : '#e8c97a', 'center', 'bold');
  }
  // key, shards, flasks
  if (!L.hasKey && L.explored[L.key[1] * cfg.cols + L.key[0]]) {
    const [kx, ky] = cellCentre(L.key[0], L.key[1]);
    const bob = Math.sin(now * 4) * 2;
    ctx.strokeStyle = '#ffd97a'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(kx - 5, ky + bob, 6, 0, 6.29); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(kx, ky + bob); ctx.lineTo(kx + 13, ky + bob);
    ctx.moveTo(kx + 9, ky + bob); ctx.lineTo(kx + 9, ky + bob + 6);
    ctx.moveTo(kx + 13, ky + bob); ctx.lineTo(kx + 13, ky + bob + 7); ctx.stroke();
  }
  for (const s of L.shards) {
    if (s.got || !L.explored[s.y * cfg.cols + s.x]) continue;
    const [sx, sy] = cellCentre(s.x, s.y);
    const tw = 0.7 + Math.sin(now * 5 + s.phase) * 0.3, r = cell * 0.2 * tw + 3;
    ctx.fillStyle = '#ffe9a8';
    ctx.beginPath();
    ctx.moveTo(sx, sy - r); ctx.lineTo(sx + r * 0.55, sy); ctx.lineTo(sx, sy + r); ctx.lineTo(sx - r * 0.55, sy);
    ctx.closePath(); ctx.fill();
  }
  for (const f of L.flasks) {
    if (f.got || !L.explored[f.y * cfg.cols + f.x]) continue;
    const [fx, fy] = cellCentre(f.x, f.y);
    ctx.fillStyle = '#ffb84d';
    roundRect(fx - 5, fy - 3, 10, 13, 3); ctx.fill();
    ctx.fillStyle = '#8a5a1d'; ctx.fillRect(fx - 2.5, fy - 8, 5, 6);
  }
  // walls: stone blocks with a lit top edge
  for (let y = 0; y < cfg.rows; y++) for (let x = 0; x < cfg.cols; x++) {
    const w = L.walls[y * cfg.cols + x];
    const px = L.ox + x * cell, py = L.oy + y * cell, t = Math.max(5, cell * 0.2);
    const seen = L.explored[y * cfg.cols + x];
    ctx.fillStyle = seen ? '#33567e' : '#16283f';
    if (w & 1) ctx.fillRect(px - t / 2, py - t / 2, cell + t, t);
    if (w & 8) ctx.fillRect(px - t / 2, py - t / 2, t, cell + t);
    if (y === cfg.rows - 1 && (w & 4)) ctx.fillRect(px - t / 2, py + cell - t / 2, cell + t, t);
    if (x === cfg.cols - 1 && (w & 2)) ctx.fillRect(px + cell - t / 2, py - t / 2, t, cell + t);
    if (seen) {
      ctx.fillStyle = 'rgba(190,225,255,0.20)';
      if (w & 1) ctx.fillRect(px - t / 2, py - t / 2, cell + t, 2);
      if (w & 8) ctx.fillRect(px - t / 2, py - t / 2, 2, cell + t);
    }
  }
  // click-path breadcrumbs
  ctx.fillStyle = 'rgba(255,217,122,0.55)';
  for (const [x, y] of L.path) {
    const [cx, cy] = cellCentre(x, y);
    ctx.beginPath(); ctx.arc(cx, cy, 3, 0, 6.29); ctx.fill();
  }
  // wisps
  for (const wisp of L.wisps) {
    const wx = L.ox + (wisp.px + (wisp.tx - wisp.px) * wisp.t + 0.5) * cell;
    const wy = L.oy + (wisp.py + (wisp.ty - wisp.py) * wisp.t + 0.5) * cell + Math.sin(now * 6 + wisp.phase) * 3;
    const glow = ctx.createRadialGradient(wx, wy, 2, wx, wy, cell * 0.75);
    glow.addColorStop(0, 'rgba(170,240,255,0.85)');
    glow.addColorStop(0.35, 'rgba(90,180,255,0.35)');
    glow.addColorStop(1, 'rgba(90,180,255,0)');
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(wx, wy, cell * 0.75, 0, 6.29); ctx.fill();
    ctx.fillStyle = '#dff6ff';
    ctx.beginPath(); ctx.ellipse(wx, wy, cell * 0.16, cell * 0.24, 0, 0, 6.29); ctx.fill();
    ctx.fillStyle = '#0a2a44';
    ctx.beginPath(); ctx.arc(wx - 3.4, wy - 2, 1.9, 0, 6.29); ctx.arc(wx + 3.4, wy - 2, 1.9, 0, 6.29); ctx.fill();
  }
  // lantern-bearer
  const p = L.player;
  const px = L.ox + (p.px + 0.5) * cell, py = L.oy + (p.py + 0.5) * cell;
  const flicker = 1 + Math.sin(now * 11) * 0.04 + Math.sin(now * 23) * 0.03;
  const lampR = cell * 3.4 * flicker * (0.55 + 0.45 * Math.min(1, L.oil / 40));
  const lamp = ctx.createRadialGradient(px, py, 4, px, py, lampR);
  lamp.addColorStop(0, 'rgba(255,205,110,0.34)');
  lamp.addColorStop(0.55, 'rgba(255,170,70,0.12)');
  lamp.addColorStop(1, 'rgba(255,150,50,0)');
  ctx.fillStyle = lamp;
  ctx.beginPath(); ctx.arc(px, py, lampR, 0, 6.29); ctx.fill();
  const bobY = Math.sin(now * 10) * 1.6 * p.moving;
  const blink = L.invuln > 0 && Math.floor(now * 10) % 2 === 0;
  if (!blink) {
    ctx.fillStyle = '#274b73';                       // cloak
    ctx.beginPath();
    ctx.moveTo(px, py - cell * 0.34 + bobY);
    ctx.quadraticCurveTo(px + cell * 0.3, py + cell * 0.1, px + cell * 0.24, py + cell * 0.38);
    ctx.lineTo(px - cell * 0.24, py + cell * 0.38);
    ctx.quadraticCurveTo(px - cell * 0.3, py + cell * 0.1, px, py - cell * 0.34 + bobY);
    ctx.fill();
    ctx.fillStyle = '#f2c99a';                       // face
    ctx.beginPath(); ctx.arc(px, py - cell * 0.2 + bobY, cell * 0.15, 0, 6.29); ctx.fill();
    ctx.fillStyle = '#1d3a5c';                       // hood shadow
    ctx.beginPath(); ctx.arc(px, py - cell * 0.26 + bobY, cell * 0.17, Math.PI * 0.95, Math.PI * 2.05); ctx.fill();
    const lx = px + p.face * cell * 0.34, ly = py + cell * 0.08 + bobY;
    ctx.strokeStyle = '#c9a24d'; ctx.lineWidth = 2;
    ctx.strokeRect(lx - 5, ly - 7, 10, 14);
    ctx.fillStyle = '#ffd97a';
    ctx.beginPath(); ctx.ellipse(lx, ly, 3, 4.6, 0, 0, 6.29); ctx.fill();
  }
  for (const pt of L.particles) {
    ctx.globalAlpha = Math.max(0, pt.life);
    ctx.fillStyle = pt.colour;
    ctx.beginPath(); ctx.arc(pt.x, pt.y, 3, 0, 6.29); ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.restore();
}

function drawPanel(now) {
  const L = level, { cfg } = L;
  ctx.fillStyle = 'rgba(13,26,44,0.92)';
  roundRect(PANEL_X, 84, 296, 600, 14); ctx.fill();
  ctx.strokeStyle = 'rgba(140,190,230,0.35)'; ctx.lineWidth = 2; ctx.stroke();
  text('DEPTH ' + ['I', 'II', 'III'][depth], PANEL_X + 148, 116, 21, '#ffe9a8', 'center', 'bold');
  text(cfg.name, PANEL_X + 148, 142, 16, '#9fc6e8', 'center', 'italic');

  // the map that fills as you go
  const mw = 252, mh = 252 * cfg.rows / cfg.cols;
  const mx = PANEL_X + (296 - mw) / 2, my = 164;
  const mc = mw / cfg.cols;
  ctx.fillStyle = '#081426'; ctx.fillRect(mx - 4, my - 4, mw + 8, mh + 8);
  for (let y = 0; y < cfg.rows; y++) for (let x = 0; x < cfg.cols; x++) {
    if (!L.explored[y * cfg.cols + x]) continue;
    ctx.fillStyle = '#2c4f78';
    ctx.fillRect(mx + x * mc, my + y * mc, mc - 0.5, mc - 0.5);
  }
  const dot = (x, y, colour, r = 3.4) => {
    ctx.fillStyle = colour;
    ctx.beginPath(); ctx.arc(mx + (x + 0.5) * mc, my + (y + 0.5) * mc, r, 0, 6.29); ctx.fill();
  };
  if (L.explored[L.gate[1] * cfg.cols + L.gate[0]]) dot(L.gate[0], L.gate[1], L.hasKey ? '#7dffc4' : '#ffb84d', 4.4);
  if (!L.hasKey && L.explored[L.key[1] * cfg.cols + L.key[0]]) dot(L.key[0], L.key[1], '#ffd97a', 4);
  for (const s of L.shards) if (!s.got && L.explored[s.y * cfg.cols + s.x]) dot(s.x, s.y, '#ffe9a8', 2.6);
  dot(L.player.x, L.player.y, '#ffffff', 4);
  ctx.strokeStyle = 'rgba(255,217,122,0.8)'; ctx.lineWidth = 1.6;
  ctx.beginPath(); ctx.arc(mx + (L.player.x + 0.5) * mc, my + (L.player.y + 0.5) * mc, 7 + Math.sin(now * 4) * 1.6, 0, 6.29); ctx.stroke();
  const exploredPct = Math.round(100 * L.explored.reduce((a, b) => a + b, 0) / L.explored.length);
  text('charted ' + exploredPct + '%', PANEL_X + 148, my + mh + 20, 14, '#9fc6e8', 'center');

  let y = my + mh + 56;
  const row = (label, value, colour = '#e8f2fc') => {
    text(label, PANEL_X + 26, y, 16, '#9fc6e8');
    text(value, PANEL_X + 270, y, 17, colour, 'right', 'bold');
    y += 30;
  };
  row('Time', fmtTime(L.time));
  row('Steps', String(L.steps) + '  (best route ' + L.optimal + ')');
  row('Shards', L.shardsGot + ' / ' + L.shards.length, '#ffe9a8');
  row('Brass key', L.hasKey ? 'in hand' : 'not yet', L.hasKey ? '#7dffc4' : '#ffb84d');
  row('Hearts', '♥'.repeat(Math.max(0, L.hearts)) || '—', '#ff9a8a');
  row('Score', String(totalScore + (state === 'play' || state === 'paused' ? levelScore() : 0)));
  // oil gauge
  y += 2;
  text('Lantern oil', PANEL_X + 26, y, 16, '#9fc6e8');
  text(Math.ceil(L.oil) + 's', PANEL_X + 270, y, 16, L.oil < 18 ? '#ff8a7a' : '#ffd97a', 'right', 'bold');
  y += 18;
  ctx.fillStyle = '#0a1a2e'; roundRect(PANEL_X + 26, y, 244, 14, 7); ctx.fill();
  const frac = Math.max(0, Math.min(1, L.oil / cfg.oil));
  ctx.fillStyle = L.oil < 18 ? '#ff7a5c' : '#ffb84d';
  if (frac > 0.01) { roundRect(PANEL_X + 26, y, 244 * frac, 14, 7); ctx.fill(); }
  text('WASD / arrows · click to pathfind', PANEL_X + 148, 648, 13.5, '#7ea6c9', 'center');
  text('Shift dash · P pause · M mute · R restart', PANEL_X + 148, 668, 13.5, '#7ea6c9', 'center');
}

function drawHeader() {
  text('LANTERNDEEP', 40, 42, 30, '#ffe9a8', 'left', 'bold');
  text('the sunken maze', 296, 44, 17, '#9fc6e8', 'left', 'italic');
  if (best) text('best score ' + best.score + ' · ' + fmtTime(best.time) + ' · ' + best.steps + ' steps',
                 1240, 42, 16, '#9fc6e8', 'right');
  if (bannerT > 0 && banner) {
    ctx.globalAlpha = Math.min(1, bannerT);
    text(banner, 692, 42, 19, '#ffd97a', 'center', 'bold');
    ctx.globalAlpha = 1;
  }
}
function panel(title, lines, footer) {
  ctx.fillStyle = 'rgba(5,10,20,0.72)'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(13,26,44,0.96)';
  roundRect(340, 128, 600, 464, 18); ctx.fill();
  ctx.strokeStyle = 'rgba(255,217,122,0.55)'; ctx.lineWidth = 2; ctx.stroke();
  text(title, 640, 196, 44, '#ffe9a8', 'center', 'bold');
  lines.forEach((line, i) => text(line, 640, 250 + i * 31, 19, '#d7e9f8', 'center'));
  text(footer, 640, 556, 18, '#ffd97a', 'center', 'bold');
}
function draw(now) {
  ctx.save();
  if (shake > 0) ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#0b1728'); bg.addColorStop(1, '#060d18');
  ctx.fillStyle = bg; ctx.fillRect(-10, -10, W + 20, H + 20);
  if (level) { drawMaze(now); drawPanel(now); }
  drawHeader();
  ctx.restore();
  if (flash > 0) { ctx.fillStyle = 'rgba(255,90,70,' + (flash * 0.22) + ')'; ctx.fillRect(0, 0, W, H); }
  if (state === 'title') {
    panel('LANTERNDEEP', [
      'Three flooded labyrinths lie below the harbour.',
      'Find the brass key, gather the drowned shards,',
      'and reach the lit gate before your oil runs dry.',
      '',
      'Your map charts only where the lantern has been.',
      'Wisps patrol the corridors — three bites snuff you out.',
      '',
      'WASD / arrows to walk · click a corridor to pathfind',
      'Shift to dash (burns oil) · oil flasks refill the lamp',
    ], 'Press Enter or click to descend');
  } else if (state === 'paused') {
    panel('PAUSED', ['The water holds its breath.'], 'P to resume · R to restart');
  } else if (state === 'win') {
    panel('YOU SURFACE', [
      'All three depths charted, lantern still lit.',
      '',
      'Final score   ' + totalScore,
      'Total time    ' + fmtTime(totalTime),
      'Total steps   ' + totalSteps,
      best ? 'Best score    ' + best.score : '',
    ], 'Press Enter or click to dive again');
  } else if (state === 'lose') {
    panel('THE LIGHT GOES OUT', [
      banner || 'The maze keeps another lantern.',
      '',
      'Depth reached   ' + ['I', 'II', 'III'][depth] + ' — ' + DEPTHS[depth].name,
      'Shards held     ' + (level ? level.shardsGot : 0),
      'Time below      ' + fmtTime(totalTime + (level ? level.time : 0)),
    ], 'Press Enter or click to try again');
  }
}

// ---------- screenshot staging: deterministic, autopiloted ----------
function stageShot() {
  seedBase = 7;
  startRun();
  if (SHOT === 'title') { state = 'title'; return; }
  const walk = (tx, ty, maxSteps) => {
    const { prev } = bfs(level.walls, level.cfg.cols, level.cfg.rows, level.player.x, level.player.y);
    const path = pathTo(prev, level.cfg.cols, tx, ty).slice(1, 1 + maxSteps);
    for (const [nx, ny] of path) tryStep(nx - level.player.x, ny - level.player.y);
  };
  if (SHOT === 'play') {
    walk(level.key[0], level.key[1], 16);
    level.time = 41; level.oil -= 18;
  } else if (SHOT === 'deep') {
    // jump to depth III, mid-exploration, key in hand, gate charted
    depth = 2; totalScore = 2140; totalTime = 168; totalSteps = 121;
    level = buildLevel(2); reveal();
    walk(level.key[0], level.key[1], 999);
    walk(level.gate[0], level.gate[1], 12);
    level.time = 74; level.oil = 63;
    banner = 'Brass key taken — the gate can open'; bannerT = 2;
  } else if (SHOT === 'win') {
    depth = 2; level = buildLevel(2); reveal();
    walk(level.key[0], level.key[1], 999);
    totalScore = 3985; totalTime = 261; totalSteps = 214;
    level.shardsGot = 5; level.steps = 88; level.time = 96; level.oil = 44;
    state = 'win';
  }
  level.player.px = level.player.x; level.player.py = level.player.y;
  for (const w of level.wisps) { w.px = w.tx = w.x; w.py = w.ty = w.y; w.t = 0; }
  bannerT = Math.max(bannerT, 0);
  if (SHOT === 'play') { banner = 'Depth I — ' + DEPTHS[0].name; bannerT = 2; }
}

// ---------- main loop ----------
if (SHOT) stageShot();
else { level = buildLevel(0); reveal(); }
let last = performance.now();
function frame(nowMs) {
  const dt = Math.min(0.05, (nowMs - last) / 1000);
  last = nowMs;
  if (!SHOT) update(dt);
  else { bannerT = Math.max(bannerT, 0.5); }
  draw(nowMs / 1000);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
// exposed for automated play-tests
window.__lanterndeep = { get state() { return state; }, get level() { return level; }, startRun };
