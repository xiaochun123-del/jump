(() => {
  'use strict';

  /* ============================================================
     跳一跳 —— 等距视角按住蓄力小游戏
     ============================================================ */

  /* ---------------- DOM ---------------- */
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const scoreEl = document.getElementById('score');
  const bestEl = document.getElementById('best');
  const hintEl = document.getElementById('hint');
  const overlay = document.getElementById('overlay');
  const startCard = document.getElementById('startCard');
  const overCard = document.getElementById('overCard');
  const finalScoreEl = document.getElementById('finalScore');
  const finalBestEl = document.getElementById('finalBest');
  const soundBtn = document.getElementById('soundBtn');

  /* ---------------- helpers ---------------- */
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const rand = (a, b) => a + Math.random() * (b - a);
  const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

  /* ---------------- constants ---------------- */
  const COS30 = Math.cos(Math.PI / 6); // ≈ 0.866
  const SIN30 = Math.sin(Math.PI / 6); // 0.5

  const PLATFORM_H = 26;   // 方块厚度（世界单位）
  const CHARGE_MS = 1000;  // 蓄满力所需时间
  const MIN_DIST = 55;     // 最短跳跃距离
  const MAX_DIST = 195;    // 最长跳跃距离
  const PERFECT_EPS = 5;   // 完美判定阈值（世界单位）
  const HUES = [212, 258, 330, 24, 158, 282, 42];

  /* ---------------- local storage ---------------- */
  let best = 0;
  let muted = false;
  try { best = Number(localStorage.getItem('jump_best') || 0) || 0; } catch (e) { /* ignore */ }
  try { muted = localStorage.getItem('jump_muted') === '1'; } catch (e) { /* ignore */ }

  /* ---------------- view / camera ---------------- */
  let W = 0, H = 0, DPR = 1, scale = 1;
  const cam = { ox: 0, oy: 0, tx: 0, ty: 0 };
  let shake = 0;

  function sx(x, y) {
    return (x - y) * COS30 * scale + cam.ox;
  }
  function sy(x, y, z) {
    return (x + y) * SIN30 * scale - (z || 0) * scale + cam.oy;
  }

  function updateCamera(dt) {
    cam.tx = W * 0.5 - (player.x - player.y) * COS30 * scale;
    cam.ty = H * 0.60 - (player.x + player.y) * SIN30 * scale;
    const k = 1 - Math.exp(-dt / 110);
    cam.ox += (cam.tx - cam.ox) * k;
    cam.oy += (cam.ty - cam.oy) * k;
  }

  function snapCamera() {
    updateCamera(10000);
    cam.ox = cam.tx;
    cam.oy = cam.ty;
  }

  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth;
    H = window.innerHeight;
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    scale = clamp(Math.min(W / 900, H / 820) * 1.22, 0.72, 1.8);
    snapCamera();
  }

  /* ---------------- state ---------------- */
  const player = { x: 0, y: 0, z: 0, sqX: 1, sqY: 1, tilt: 0 };
  let platforms = [];
  let currentIdx = 0;
  let state = 'title'; // title | idle | charging | jumping | falling | over
  let score = 0;
  let combo = 0;
  let power = 0;
  let chargeStart = 0;
  let jump = null;
  let fall = null;
  let settle = null;
  let particles = [];
  let popups = [];
  let hintHidden = true;

  /* ---------------- audio ---------------- */
  let actx = null;

  function ensureAudio() {
    if (!actx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        try { actx = new AC(); } catch (e) { actx = null; }
      }
    }
    if (actx && actx.state === 'suspended') actx.resume();
  }

  function tone(freq, dur, type, vol, slideTo) {
    if (!actx || muted) return;
    try {
      const t0 = actx.currentTime;
      const osc = actx.createOscillator();
      const gain = actx.createGain();
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freq, t0);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
      gain.gain.setValueAtTime(vol || 0.05, t0);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain);
      gain.connect(actx.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.03);
    } catch (e) { /* ignore */ }
  }

  function chime() {
    tone(880, 0.14, 'sine', 0.045, 1180);
    setTimeout(() => tone(1320, 0.22, 'sine', 0.035, 1500), 85);
  }

  /* ---------------- world ---------------- */
  function buildWorld() {
    platforms = [{ x: 0, y: 0, size: 32, hue: 212 }];
    currentIdx = 0;
    makeNext();
    makeNext();

    player.x = 0;
    player.y = 0;
    player.z = 0;
    player.sqX = 1;
    player.sqY = 1;
    player.tilt = 0;

    score = 0;
    combo = 0;
    power = 0;
    particles = [];
    popups = [];
    jump = null;
    fall = null;
    settle = null;
    shake = 0;

    scoreEl.textContent = '0';
    snapCamera();
  }

  function pickHue(prev) {
    let h = prev;
    let guard = 0;
    while (h === prev && guard++ < 24) {
      h = HUES[(Math.random() * HUES.length) | 0];
    }
    return h;
  }

  function makeNext() {
    const cur = platforms[platforms.length - 1];
    const size = rand(26, 38);
    const gap = rand(30, 70);
    const alongX = Math.random() < 0.5;
    const dist = cur.size + gap + size;
    const x = alongX ? cur.x + dist : cur.x;
    const y = alongX ? cur.y : cur.y + dist;
    platforms.push({ x, y, size, hue: pickHue(cur.hue) });
  }

  function maybePrune() {
    if (currentIdx > 20) {
      const cut = currentIdx - 10;
      platforms.splice(0, cut);
      currentIdx -= cut;
    }
  }

  function platformUnder(x, y) {
    for (let i = Math.max(0, currentIdx - 2); i < platforms.length; i++) {
      const p = platforms[i];
      if (Math.abs(x - p.x) <= p.size && Math.abs(y - p.y) <= p.size) return p;
    }
    return null;
  }

  /* ---------------- game flow ---------------- */
  function startGame() {
    ensureAudio();
    startCard.classList.add('hidden');
    overCard.classList.add('hidden');
    overlay.classList.add('hidden');
    hintEl.classList.remove('hide');
    hintHidden = false;
    buildWorld();
    state = 'idle';
  }

  function startCharge() {
    if (state !== 'idle') return;
    ensureAudio();
    state = 'charging';
    power = 0;
    chargeStart = performance.now();
    if (!hintHidden) {
      hintEl.classList.add('hide');
      hintHidden = true;
    }
  }

  function releaseJump() {
    if (state !== 'charging') return;
    power = clamp((performance.now() - chargeStart) / CHARGE_MS, 0, 1);

    // 若还在回正，先结束回正
    if (settle) {
      if (settle.axis === 'x') player.x = settle.to;
      else player.y = settle.to;
      settle = null;
    }

    const cur = platforms[currentIdx];
    const next = platforms[currentIdx + 1];
    if (!cur || !next) return;

    const alongX = next.x !== cur.x;
    const dist = MIN_DIST + (MAX_DIST - MIN_DIST) * power;
    const x0 = player.x;
    const y0 = player.y;

    jump = {
      x0,
      y0,
      dist,
      alongX,
      t: 0,
      dur: 280 + dist,
      h: 40 + dist * 0.28,
    };

    player.sqY = 1.24;
    player.sqX = 0.86;
    player.z = 0;
    state = 'jumping';

    spawnTakeoffDust();
    tone(320, 0.16, 'sine', 0.05, 660);
  }

  function resolveLanding() {
    const j = jump;
    if (!j) return;

    // 在落点附近找一块可以站的方块
    let landedIdx = -1;
    let landed = null;
    const limit = Math.min(platforms.length, currentIdx + 4);
    for (let i = currentIdx + 1; i < limit; i++) {
      const p = platforms[i];
      if (
        Math.abs(player.x - p.x) <= p.size * 0.86 &&
        Math.abs(player.y - p.y) <= p.size * 0.86
      ) {
        landedIdx = i;
        landed = p;
        break;
      }
    }

    if (!landed) {
      startFall();
      return;
    }

    player.z = 0;
    player.sqY = 0.74;
    player.sqX = 1.18;

    const off = j.alongX ? player.x - landed.x : player.y - landed.y;
    const perfect = Math.abs(off) <= PERFECT_EPS;

    if (perfect) {
      combo++;
      score += 2;
      addPopup(combo > 1 ? '完美 ×' + combo : '完美', '#f59e0b', 22);
      chime();
    } else {
      combo = 0;
      score += 1;
      addPopup('+1', '#3f5bd6', 18);
      tone(210, 0.1, 'triangle', 0.04, 120);
    }

    setScoreUI();
    spawnLandDust(perfect);

    // 把横向的偏移慢慢收回方块中线
    const axis = j.alongX ? 'y' : 'x';
    const from = axis === 'x' ? player.x : player.y;
    const to = axis === 'x' ? landed.x : landed.y;
    if (Math.abs(from - to) > 0.4) {
      settle = { axis, from, to, t: 0, dur: 170 };
    }

    currentIdx = landedIdx;
    while (platforms.length < currentIdx + 2) makeNext();
    maybePrune();

    jump = null;
    state = 'idle';
  }

  function startFall() {
    state = 'falling';
    const j = jump;
    fall = {
      x: player.x,
      y: player.y,
      z: 0,
      vx: j && j.alongX ? 55 : 0,
      vy: j && !j.alongX ? 55 : 0,
      vz: 20,
      t: 0,
    };
    player.tilt = 0;
    shake = 1;
    combo = 0;
    tone(280, 0.45, 'sawtooth', 0.035, 60);
  }

  function gameOver() {
    state = 'over';
    if (score > best) {
      best = score;
      try { localStorage.setItem('jump_best', String(best)); } catch (e) { /* ignore */ }
    }
    bestEl.textContent = String(best);
    finalScoreEl.textContent = String(score);
    finalBestEl.textContent = '最高分 ' + best;
    startCard.classList.add('hidden');
    overCard.classList.remove('hidden');
    overlay.classList.remove('hidden');
    hintEl.classList.add('hide');
  }

  /* ---------------- particles / popups ---------------- */
  function spawnTakeoffDust() {
    for (let i = 0; i < 10; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = rand(20, 70);
      particles.push({
        x: player.x,
        y: player.y,
        z: 3,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        vz: rand(30, 120),
        life: 0,
        max: rand(0.3, 0.55),
        r: rand(1.6, 3.4),
        color: 'rgba(255,255,255,0.95)',
      });
    }
  }

  function spawnLandDust(perfect) {
    const n = perfect ? 22 : 12;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = rand(30, 130);
      particles.push({
        x: player.x,
        y: player.y,
        z: 2,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        vz: rand(40, 160),
        life: 0,
        max: rand(0.35, 0.7),
        r: rand(1.5, 3.8),
        color: perfect ? 'rgba(255,222,120,0.95)' : 'rgba(255,255,255,0.9)',
      });
    }
  }

  function addPopup(text, color, size) {
    popups.push({
      x: player.x,
      y: player.y,
      z: 58,
      text: text,
      color: color,
      size: size || 20,
      life: 0,
      max: 0.95,
    });
  }

  /* ---------------- HUD ---------------- */
  let popTimer = 0;
  function setScoreUI() {
    scoreEl.textContent = String(score);
    scoreEl.classList.add('pop');
    clearTimeout(popTimer);
    popTimer = setTimeout(() => scoreEl.classList.remove('pop'), 140);
  }

  function updateSoundBtn() {
    soundBtn.textContent = muted ? '🔇' : '🔊';
  }

  /* ---------------- update ---------------- */
  function update(dt) {
    const dtS = dt / 1000;

    if (state === 'charging') {
      power = clamp((performance.now() - chargeStart) / CHARGE_MS, 0, 1);
      const k = 1 - Math.exp(-dt / 55);
      player.sqY += (1 - 0.34 * power - player.sqY) * k;
      player.sqX += (1 + 0.2 * power - player.sqX) * k;
    } else if (state === 'jumping') {
      const k = 1 - Math.exp(-dt / 170);
      player.sqY += (1 - player.sqY) * k;
      player.sqX += (1 - player.sqX) * k;
    } else {
      const k = 1 - Math.exp(-dt / 90);
      player.sqY += (1 - player.sqY) * k;
      player.sqX += (1 - player.sqX) * k;
    }

    if (state === 'jumping' && jump) {
      jump.t += dt;
      const u = clamp(jump.t / jump.dur, 0, 1);
      player.x = lerp(jump.x0, jump.x0 + (jump.alongX ? jump.dist : 0), u);
      player.y = lerp(jump.y0, jump.y0 + (jump.alongX ? 0 : jump.dist), u);
      player.z = jump.h * 4 * u * (1 - u);
      if (u >= 1) {
        player.z = 0;
        resolveLanding();
      }
    } else if (state === 'falling' && fall) {
      fall.t += dt;
      fall.vz -= 2600 * dtS;
      fall.x += fall.vx * dtS;
      fall.y += fall.vy * dtS;
      fall.z += fall.vz * dtS;
      player.x = fall.x;
      player.y = fall.y;
      player.z = fall.z;
      player.tilt = Math.min(1.5, (fall.t / 400) * 1.5);
      if (fall.t > 760) gameOver();
    }

    if (settle) {
      settle.t += dt;
      const u = clamp(settle.t / settle.dur, 0, 1);
      const e = easeOutCubic(u);
      if (settle.axis === 'x') player.x = lerp(settle.from, settle.to, e);
      else player.y = lerp(settle.from, settle.to, e);
      if (u >= 1) settle = null;
    }

    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life += dt;
      if (p.life >= p.max) {
        particles.splice(i, 1);
        continue;
      }
      p.vz -= 900 * dtS;
      p.x += p.vx * dtS;
      p.y += p.vy * dtS;
      p.z += p.vz * dtS;
      if (p.z < 0) {
        p.z = 0;
        p.vz *= -0.32;
        p.vx *= 0.72;
        p.vy *= 0.72;
      }
      const damp = Math.max(0, 1 - 2.2 * dtS);
      p.vx *= damp;
      p.vy *= damp;
    }

    for (let i = popups.length - 1; i >= 0; i--) {
      popups[i].life += dt;
      if (popups[i].life >= popups[i].max) popups.splice(i, 1);
    }

    if (shake > 0) shake = Math.max(0, shake - dt / 260);
  }

  /* ---------------- drawing ---------------- */
  function roundRect(x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function drawBackground() {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#e6f3ff');
    g.addColorStop(0.52, '#f4f8ff');
    g.addColorStop(1, '#ffeef7');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    const t = performance.now() / 1000;
    const blobs = [
      { x: 0.16, y: 0.22, r: 0.36, c: 'rgba(132,176,255,0.20)', ph: 0 },
      { x: 0.86, y: 0.32, r: 0.3, c: 'rgba(255,166,208,0.17)', ph: 2.1 },
      { x: 0.55, y: 0.88, r: 0.34, c: 'rgba(140,228,216,0.16)', ph: 4.2 },
      { x: 0.1, y: 0.78, r: 0.24, c: 'rgba(196,180,255,0.15)', ph: 1.2 },
    ];
    for (let i = 0; i < blobs.length; i++) {
      const b = blobs[i];
      const cx = W * b.x + Math.sin(t * 0.11 + b.ph) * 28;
      const cy = H * b.y + Math.cos(t * 0.09 + b.ph) * 22;
      const r = Math.min(W, H) * b.r;
      const rg = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      rg.addColorStop(0, b.c);
      rg.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = rg;
      ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    }
  }

  function drawPlatform(p) {
    const s = p.size;
    const dh = PLATFORM_H * scale;
    const h0 = p.hue;

    const ax = sx(p.x - s, p.y - s), ay = sy(p.x - s, p.y - s, 0);
    const bx = sx(p.x + s, p.y - s), by = sy(p.x + s, p.y - s, 0);
    const cx = sx(p.x + s, p.y + s), cy = sy(p.x + s, p.y + s, 0);
    const dx = sx(p.x - s, p.y + s), dy = sy(p.x - s, p.y + s, 0);

    // 右侧面
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy + dh);
    ctx.lineTo(bx, by + dh);
    ctx.closePath();
    ctx.fillStyle = 'hsl(' + h0 + ', 52%, 55%)';
    ctx.fill();

    // 左侧面
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(dx, dy);
    ctx.lineTo(dx, dy + dh);
    ctx.lineTo(cx, cy + dh);
    ctx.closePath();
    ctx.fillStyle = 'hsl(' + h0 + ', 46%, 47%)';
    ctx.fill();

    // 顶面
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.lineTo(cx, cy);
    ctx.lineTo(dx, dy);
    ctx.closePath();
    const tg = ctx.createLinearGradient(ax, ay, cx, cy);
    tg.addColorStop(0, 'hsl(' + h0 + ', 64%, 79%)');
    tg.addColorStop(1, 'hsl(' + h0 + ', 58%, 66%)');
    ctx.fillStyle = tg;
    ctx.fill();

    // 顶面内嵌高光
    const k = 0.58;
    const ix = (u, v) => sx(p.x + u * s * k, p.y + v * s * k);
    const iy = (u, v) => sy(p.x + u * s * k, p.y + v * s * k, 0);
    ctx.beginPath();
    ctx.moveTo(ix(-1, -1), iy(-1, -1));
    ctx.lineTo(ix(1, -1), iy(1, -1));
    ctx.lineTo(ix(1, 1), iy(1, 1));
    ctx.lineTo(ix(-1, 1), iy(-1, 1));
    ctx.closePath();
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    ctx.fill();

    // 顶边高光
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.lineTo(cx, cy);
    ctx.lineTo(dx, dy);
    ctx.closePath();
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.lineWidth = Math.max(1, scale * 1.1);
    ctx.stroke();
  }

  function drawFigure() {
    const S = scale * 1.15;

    // 底座
    ctx.beginPath();
    ctx.ellipse(0, -1 * S, 12.5 * S, 4.6 * S, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#2f3d8f';
    ctx.fill();

    // 身体
    ctx.beginPath();
    ctx.moveTo(-10.5 * S, -3 * S);
    ctx.bezierCurveTo(-12 * S, -14 * S, -8.5 * S, -24 * S, -6.5 * S, -26 * S);
    ctx.quadraticCurveTo(0, -28.2 * S, 6.5 * S, -26 * S);
    ctx.bezierCurveTo(8.5 * S, -24 * S, 12 * S, -14 * S, 10.5 * S, -3 * S);
    ctx.quadraticCurveTo(0, 1.6 * S, -10.5 * S, -3 * S);
    ctx.closePath();
    const bg = ctx.createLinearGradient(-10 * S, -27 * S, 10 * S, 0);
    bg.addColorStop(0, '#7d8dff');
    bg.addColorStop(1, '#4655d6');
    ctx.fillStyle = bg;
    ctx.fill();

    // 身体高光
    ctx.beginPath();
    ctx.ellipse(-3.6 * S, -17 * S, 3 * S, 6.2 * S, -0.28, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.26)';
    ctx.fill();

    // 头
    ctx.beginPath();
    ctx.arc(0, -35 * S, 9.2 * S, 0, Math.PI * 2);
    const hg = ctx.createLinearGradient(-7 * S, -44 * S, 7 * S, -26 * S);
    hg.addColorStop(0, '#fff5de');
    hg.addColorStop(1, '#ffd79a');
    ctx.fillStyle = hg;
    ctx.fill();

    // 眼睛
    ctx.fillStyle = '#3a3350';
    ctx.beginPath();
    ctx.arc(-3.1 * S, -36 * S, 1.35 * S, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(3.1 * S, -36 * S, 1.35 * S, 0, Math.PI * 2);
    ctx.fill();

    // 腮红
    ctx.fillStyle = 'rgba(255,150,150,0.35)';
    ctx.beginPath();
    ctx.arc(-6.2 * S, -32 * S, 2 * S, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(6.2 * S, -32 * S, 2 * S, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawCharacter() {
    const gx = player.x;
    const gy = player.y;

    // 影子（只落在方块上）
    if (state !== 'falling') {
      const under = platformUnder(gx, gy);
      if (under) {
        const k = clamp(1 - player.z / 240, 0.25, 1);
        ctx.save();
        ctx.globalAlpha = 0.2 * k;
        ctx.fillStyle = '#1b2b52';
        ctx.beginPath();
        ctx.ellipse(sx(gx, gy), sy(gx, gy, 0), 16 * scale * k, 7 * scale * k, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    ctx.save();
    ctx.translate(sx(gx, gy), sy(gx, gy, player.z));
    if (player.tilt) ctx.rotate(player.tilt);
    ctx.scale(player.sqX, player.sqY);
    drawFigure();
    ctx.restore();
  }

  function drawWorld() {
    const items = [];
    for (let i = 0; i < platforms.length; i++) {
      const p = platforms[i];
      const px = sx(p.x, p.y);
      const py = sy(p.x, p.y, 0);
      if (px < -360 || px > W + 360 || py < -360 || py > H + 360) continue;
      items.push({ d: p.x + p.y, p: p });
    }
    items.push({ d: player.x + player.y + 0.01, p: null });
    items.sort((a, b) => a.d - b.d);
    for (let i = 0; i < items.length; i++) {
      if (items[i].p) drawPlatform(items[i].p);
      else drawCharacter();
    }
  }

  function drawParticles() {
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      const a = 1 - p.life / p.max;
      if (a <= 0) continue;
      ctx.globalAlpha = a * 0.9;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(sx(p.x, p.y), sy(p.x, p.y, p.z), p.r * scale * (0.55 + a * 0.45), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function drawPopups() {
    for (let i = 0; i < popups.length; i++) {
      const p = popups[i];
      const t = p.life / p.max;
      const a = 1 - t * t;
      const x = sx(p.x, p.y);
      const y = sy(p.x, p.y, p.z) - t * 62;
      ctx.save();
      ctx.globalAlpha = a;
      ctx.font = '800 ' + (p.size * scale) + 'px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 5 * scale;
      ctx.strokeStyle = 'rgba(255,255,255,0.92)';
      ctx.strokeText(p.text, x, y);
      ctx.fillStyle = p.color;
      ctx.fillText(p.text, x, y);
      ctx.restore();
    }
  }

  function drawPowerBar() {
    if (state !== 'charging') return;
    const w = Math.min(210, W * 0.44);
    const h = 9;
    const x = (W - w) / 2;
    const y = H - 62;

    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.72)';
    roundRect(x - 4, y - 4, w + 8, h + 8, (h + 8) / 2);
    ctx.fill();

    const hue = 152 - 132 * power;
    ctx.fillStyle = 'hsl(' + hue + ', 78%, 58%)';
    roundRect(x, y, Math.max(h, w * power), h, h / 2);
    ctx.fill();

    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    roundRect(x, y, Math.max(h, w * power), h * 0.42, h * 0.21);
    ctx.fill();
    ctx.restore();
  }

  function render(dt) {
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.clearRect(0, 0, W, H);
    drawBackground();

    ctx.save();
    if (shake > 0) {
      const s = shake * shake * 10;
      ctx.translate(rand(-s, s), rand(-s, s));
    }
    drawWorld();
    drawParticles();
    drawPopups();
    ctx.restore();

    drawPowerBar();
  }

  /* ---------------- loop ---------------- */
  let lastT = 0;

  function loop(now) {
    if (!lastT) lastT = now;
    const dt = Math.min(now - lastT, 48);
    lastT = now;

    update(dt);
    updateCamera(dt);
    render(dt);

    requestAnimationFrame(loop);
  }

  /* ---------------- input ---------------- */
  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (state === 'idle') startCharge();
  });

  window.addEventListener('pointerup', (e) => {
    if (state === 'charging') {
      e.preventDefault();
      releaseJump();
    }
  });

  window.addEventListener('pointercancel', () => {
    if (state === 'charging') {
      state = 'idle';
      power = 0;
    }
  });

  window.addEventListener('blur', () => {
    if (state === 'charging') {
      state = 'idle';
      power = 0;
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' || e.code === 'Enter') {
      if (state === 'title' || state === 'over') {
        e.preventDefault();
        startGame();
        return;
      }
    }
    if (e.code === 'Space') {
      e.preventDefault();
      if (!e.repeat && state === 'idle') startCharge();
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space' && state === 'charging') {
      e.preventDefault();
      releaseJump();
    }
  });

  document.getElementById('startBtn').addEventListener('click', startGame);
  document.getElementById('retryBtn').addEventListener('click', startGame);

  soundBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    muted = !muted;
    try { localStorage.setItem('jump_muted', muted ? '1' : '0'); } catch (err) { /* ignore */ }
    updateSoundBtn();
    if (!muted) {
      ensureAudio();
      tone(720, 0.08, 'sine', 0.03);
    }
  });

  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', resize);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  /* ---------------- boot ---------------- */
  bestEl.textContent = String(best);
  updateSoundBtn();
  resize();
  buildWorld();
  state = 'title';
  requestAnimationFrame(loop);
})();
