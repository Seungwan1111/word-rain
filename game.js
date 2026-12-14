// Patent Word Rain — 게임 로직
// words.js의 WORDS를 사용한다. 빌드 도구 없이 일반 <script>로 로드.

(() => {
  'use strict';

  // ───────────────────────── 설정 ─────────────────────────
  const CONFIG = {
    maxHp: 100,
    hitDamage: 10,          // 단어가 땅에 닿을 때 줄어드는 체력
    levelEvery: 20,         // 몇 초마다 속도 레벨 +1
    baseFallTime: 13,       // Lv1에서 맨 위 → 땅까지 걸리는 시간(초)
    fallTimeStep: 0.75,     // 레벨당 줄어드는 낙하 시간
    minFallTime: 4.5,
    baseSpawn: 2.6,         // Lv1 생성 간격(초)
    spawnStep: 0.18,
    minSpawn: 0.75,
    maxOnScreen: 14,
    goldenChance: 0.07,     // 단어 생성 시 황금 단어가 될 확률
    goldenMinTime: 15,      // 시작 후 이 시간(초)이 지나야 황금 단어 등장
    goldenMultiplier: 3,
    comboMinForBonus: 3,    // 이 콤보부터 보너스 점수
    revealMs: 1800,         // 암기 모드에서 놓친 단어 정답 표시 시간
    stageUnlock: [0, 30, 70], // '전체' 단계에서 1·2·3단계가 합류하는 시점(초)

    // 휴대폰(터치 화면) 전용
    touchFallScale: 1.3,    // 낙하 시간 ×1.3 → 약 23% 느리게
    touchSpawnScale: 1.25,  // 생성 간격도 조금 넓게
    narrowMaxOnScreen: 8,   // 폭이 좁은 화면에서 동시에 떠 있는 최대 단어 수
    autoSubmitWaitMs: 700,  // 'patent'처럼 더 긴 단어의 앞부분일 때 잠깐 기다렸다가 자동 처리
  };

  // ───────────────────────── 유틸 ─────────────────────────
  const $ = (s) => document.querySelector(s);
  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const normalize = (s) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  const letterCount = (s) => s.replace(/\s+/g, '').length;
  const fmt = (n) => n.toLocaleString('ko-KR');
  const HANGUL = /[ㄱ-ㅎㅏ-ㅣ가-힣]/;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // 휴대폰·태블릿: 마우스 없이 손가락으로 조작하는 화면
  const IS_TOUCH = window.matchMedia('(hover: none) and (pointer: coarse)').matches;
  document.body.classList.toggle('touch', IS_TOUCH);

  function retrigger(el, cls) {
    el.classList.remove(cls);
    void el.offsetWidth; // 리플로우로 애니메이션 재시작
    el.classList.add(cls);
  }

  const store = {
    get(key, fallback) {
      try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); }
      catch { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 저장 불가 환경은 무시 */ }
    },
  };

  // ───────────────────────── 데이터 ─────────────────────────
  (function validateWords() {
    const seen = new Map();
    for (const w of WORDS) {
      if (seen.has(w.ko)) console.warn(`[words.js] 한국어 뜻 중복: "${w.ko}" (${seen.get(w.ko)} / ${w.en})`);
      seen.set(w.ko, w.en);
    }
  })();

  const STAGE_LABEL = { 1: '1단계', 2: '2단계', 3: '3단계', all: '전체' };
  const MODE_LABEL = { typing: '타자 모드', memory: '암기 모드' };

  function unlockedStageCount(elapsed) {
    return CONFIG.stageUnlock.filter((t) => elapsed >= t).length;
  }
  function getPool(stage, elapsed) {
    if (stage === 'all') {
      const n = unlockedStageCount(elapsed);
      return WORDS.filter((w) => w.stage <= n);
    }
    return WORDS.filter((w) => String(w.stage) === String(stage));
  }

  // ───────────────────────── 사운드 (Web Audio) ─────────────────────────
  const Sound = {
    ctx: null, master: null, noise: null, lastKey: 0,
    on: store.get('pwr.sound', true),

    init() {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.gain.value = 0.6;
        this.master.connect(this.ctx.destination);
        // 1초짜리 화이트 노이즈 (타자 소리·쿵 소리 재료)
        const len = this.ctx.sampleRate;
        const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const data = buf.getChannelData(0);
        for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
        this.noise = buf;
      }
      if (this.ctx.state === 'suspended') this.ctx.resume();
    },
    ready() { return this.on && this.ctx && this.ctx.state === 'running'; },

    tone(freq, { type = 'sine', dur = 0.2, gain = 0.3, attack = 0.005, to = null, delay = 0 } = {}) {
      const c = this.ctx, t = c.currentTime + delay;
      const osc = c.createOscillator(), g = c.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t);
      if (to) osc.frequency.exponentialRampToValueAtTime(to, t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(gain, t + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(g).connect(this.master);
      osc.start(t);
      osc.stop(t + dur + 0.05);
    },
    hiss({ dur = 0.05, gain = 0.3, filter = 'bandpass', freq = 3000, q = 1, delay = 0 } = {}) {
      const c = this.ctx, t = c.currentTime + delay;
      const src = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
      src.buffer = this.noise;
      f.type = filter; f.frequency.value = freq; f.Q.value = q;
      g.gain.setValueAtTime(gain, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(f).connect(g).connect(this.master);
      src.start(t, Math.random() * 0.5);
      src.stop(t + dur + 0.02);
    },

    // 탁탁: 짧은 노이즈 + 낮은 클릭
    key() {
      if (!this.ready()) return;
      const now = performance.now();
      if (now - this.lastKey < 18) return;
      this.lastKey = now;
      this.hiss({ dur: 0.035, gain: 0.35, freq: rand(2600, 3800), q: 0.9 });
      this.tone(rand(170, 220), { type: 'triangle', dur: 0.04, gain: 0.12, attack: 0.002 });
    },
    // 띵: 콤보가 오를수록 음이 살짝 올라감
    ding(combo = 0) {
      if (!this.ready()) return;
      const f = 1046.5 * Math.pow(2, Math.min(combo, 12) / 24);
      this.tone(f, { dur: 0.55, gain: 0.26 });
      this.tone(f * 2, { dur: 0.3, gain: 0.07 });
      this.tone(f * 3, { dur: 0.15, gain: 0.03 });
    },
    // 쿵: 아래로 떨어지는 저음 + 묵직한 노이즈
    thud() {
      if (!this.ready()) return;
      this.tone(150, { to: 42, dur: 0.4, gain: 0.75, attack: 0.004 });
      this.hiss({ dur: 0.2, gain: 0.35, filter: 'lowpass', freq: 380, q: 0.7 });
    },
    wrong() {
      if (!this.ready()) return;
      this.tone(196, { type: 'square', dur: 0.09, gain: 0.06 });
      this.tone(147, { type: 'square', dur: 0.14, gain: 0.06, delay: 0.08 });
    },
    golden() {
      if (!this.ready()) return;
      [1046.5, 1318.5, 1568, 2093].forEach((f, i) =>
        this.tone(f, { type: 'triangle', dur: 0.4, gain: 0.18, delay: i * 0.07 }));
      this.hiss({ dur: 0.6, gain: 0.06, filter: 'highpass', freq: 6000, delay: 0.25 });
    },
    sparkle(i) {
      if (!this.ready()) return;
      this.tone(1568 * Math.pow(2, (i % 8) / 12), { type: 'triangle', dur: 0.12, gain: 0.07 });
    },
    levelUp() {
      if (!this.ready()) return;
      this.tone(784, { type: 'triangle', dur: 0.15, gain: 0.12 });
      this.tone(1175, { type: 'triangle', dur: 0.25, gain: 0.12, delay: 0.1 });
    },
    gameOver() {
      if (!this.ready()) return;
      [523.3, 392, 329.6, 261.6].forEach((f, i) =>
        this.tone(f, { type: 'triangle', dur: 0.5, gain: 0.16, delay: i * 0.18 }));
    },
  };

  // ───────────────────────── 겨울 밤하늘 (캔버스) ─────────────────────────
  const Sky = (() => {
    const canvas = $('#sky');
    const ctx = canvas.getContext('2d');
    let W = 0, H = 0, stars = [], flakes = [], meteor = null, nextMeteor = 6;

    const makeFlake = (top) => ({
      x: rand(0, W), y: top ? rand(-40, -4) : rand(0, H),
      r: rand(0.6, 2.4), vy: rand(10, 34), amp: rand(4, 16), fr: rand(0.3, 0.9), ph: rand(0, 6.28),
    });

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = window.innerWidth; H = window.innerHeight;
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      stars = Array.from({ length: Math.round((W * H) / 7000) }, () => ({
        x: rand(0, W), y: Math.pow(Math.random(), 1.6) * H * 0.8,
        r: rand(0.3, 1.3), tw: rand(0.6, 2.2), ph: rand(0, 6.28), b: rand(0.4, 1),
      }));
      flakes = Array.from({ length: reducedMotion ? 0 : Math.round(clamp(W / 16, 30, 110)) }, () => makeFlake(false));
    }

    function draw(t, dt) {
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = '#eaf2ff';
      for (const s of stars) {
        ctx.globalAlpha = s.b * (0.55 + 0.45 * Math.sin(t * s.tw + s.ph));
        ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, 6.283); ctx.fill();
      }

      // 가끔 지나가는 별똥별
      if (!reducedMotion) {
        nextMeteor -= dt;
        if (nextMeteor <= 0 && !meteor) {
          meteor = { x: rand(W * 0.1, W * 0.7), y: rand(H * 0.05, H * 0.3), vx: rand(380, 520), vy: rand(120, 200), life: 0 };
          nextMeteor = rand(9, 18);
        }
        if (meteor) {
          meteor.life += dt; meteor.x += meteor.vx * dt; meteor.y += meteor.vy * dt;
          const a = Math.max(0, 1 - meteor.life / 0.9);
          const tx = meteor.x - meteor.vx * 0.18, ty = meteor.y - meteor.vy * 0.18;
          const g = ctx.createLinearGradient(meteor.x, meteor.y, tx, ty);
          g.addColorStop(0, `rgba(255,255,255,${a})`); g.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.globalAlpha = 1; ctx.strokeStyle = g; ctx.lineWidth = 1.6;
          ctx.beginPath(); ctx.moveTo(meteor.x, meteor.y); ctx.lineTo(tx, ty); ctx.stroke();
          if (meteor.life > 0.9) meteor = null;
        }
      }

      // 배경 눈
      ctx.fillStyle = '#ffffff';
      for (const f of flakes) {
        f.y += f.vy * dt; f.ph += f.fr * dt;
        if (f.y > H + 4) Object.assign(f, makeFlake(true));
        ctx.globalAlpha = 0.3 + f.r * 0.18;
        ctx.beginPath(); ctx.arc(f.x + Math.sin(f.ph) * f.amp, f.y, f.r, 0, 6.283); ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    return { resize, draw };
  })();

  // ───────────────────────── DOM ─────────────────────────
  const ui = {
    field: $('#field'), ground: $('#ground'), input: $('#answer'), hint: $('#hint'),
    score: $('#score'), hudMode: $('#hudMode'), hudStage: $('#hudStage'), hudLevel: $('#hudLevel'),
    hpFill: $('#hpFill'), hpBar: $('.hp-bar'),
    combo: $('#combo'), banner: $('#banner'), flash: $('#flash'),
    soundBtn: $('#soundBtn'), pauseBtn: $('#pauseBtn'),
    setup: $('#setupOverlay'), modeSeg: $('#modeSeg'), stageSeg: $('#stageSeg'), startBtn: $('#startBtn'),
    pause: $('#pauseOverlay'), resumeBtn: $('#resumeBtn'), quitBtn: $('#quitBtn'),
    startBest: $('#startBest'),
    over: $('#overOverlay'), overTitle: $('#overTitle'), overScore: $('#overScore'), overMeta: $('#overMeta'),
    newBest: $('#newBest'), stHits: $('#stHits'), stCpm: $('#stCpm'), stBest: $('#stBest'),
    missCount: $('#missCount'), missList: $('#missList'),
    retryBtn: $('#retryBtn'), setupBtn: $('#setupBtn'),
  };

  // 최고 기록: 모드 × 단계 조합마다 따로 브라우저(localStorage)에 저장
  const Best = {
    key: (mode, stage) => `${mode}-${stage}`,
    get(mode, stage) { return store.get('pwr.best', {})[this.key(mode, stage)] || 0; },
    submit(mode, stage, score) {
      const all = store.get('pwr.best', {});
      const prev = all[this.key(mode, stage)] || 0;
      if (score > prev) { all[this.key(mode, stage)] = score; store.set('pwr.best', all); }
      return { best: Math.max(prev, score), isNew: score > prev && score > 0 };
    },
  };

  // ───────────────────────── 상태 ─────────────────────────
  const prefs = Object.assign({ mode: 'typing', stage: '1' }, store.get('pwr.prefs', {}));
  if (!(prefs.mode in MODE_LABEL)) prefs.mode = 'typing';
  if (!(prefs.stage in STAGE_LABEL)) prefs.stage = '1';

  const state = {
    phase: 'setup', // setup | playing | paused | over
    mode: 'typing', stage: '1',
    score: 0, hp: CONFIG.maxHp, combo: 0, maxCombo: 0,
    elapsed: 0, level: 1, spawnTimer: 0, unlocked: 1,
    recent: [], fw: 0, fh: 0, overAt: 0, revealSlot: 0,
    hits: 0,            // 직접 입력해서 맞힌 단어 수
    typedChars: 0,      // 맞힌 입력의 글자 수 (타자 속도 계산용)
    missed: new Map(),  // 이번 판에 놓친 단어: en → { data, count }
  };
  let words = [];
  let comboTimer = 0;

  // ───────────────────────── 설정 창 ─────────────────────────
  function renderSetup() {
    for (const b of ui.modeSeg.querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset.mode === prefs.mode));
    for (const b of ui.stageSeg.querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset.stage === prefs.stage));
    const best = Best.get(prefs.mode, prefs.stage);
    ui.startBest.textContent = best ? fmt(best) : '-';
  }
  function onSegClick(e, key) {
    const b = e.target.closest('button');
    if (!b) return;
    prefs[key] = b.dataset[key];
    store.set('pwr.prefs', prefs);
    renderSetup();
    Sound.init(); Sound.key();
    if (e.detail > 0) b.blur(); // 마우스로 누른 경우 Enter가 바로 '시작'으로 가도록
  }
  ui.modeSeg.addEventListener('click', (e) => onSegClick(e, 'mode'));
  ui.stageSeg.addEventListener('click', (e) => onSegClick(e, 'stage'));

  function showSetup() {
    state.phase = 'setup';
    ui.over.hidden = true; ui.pause.hidden = true;
    renderSetup();
    ui.setup.hidden = false;
  }

  // ───────────────────────── 게임 진행 ─────────────────────────
  function measureField() {
    state.fw = ui.field.clientWidth;
    state.fh = ui.field.clientHeight;
  }

  // 게임 영역 크기가 바뀌면(키보드 열림·닫힘, 화면 회전) 단어의 높이 비율과 남은 낙하 시간을 유지
  function onFieldResize() {
    const oldH = state.fh;
    measureField();
    if (!oldH || !state.fh || oldH === state.fh) {
      for (const w of words) clampX(w);
      return;
    }
    const ratio = state.fh / oldH;
    for (const w of words) {
      w.y *= ratio;
      w.speed *= ratio;
      clampX(w);
      place(w);
    }
  }
  function clampX(w) {
    w.baseX = clamp(w.baseX, 8 + w.amp, Math.max(8 + w.amp, state.fw - w.w - 8 - w.amp));
  }

  // 휴대폰 키보드 대응: #app을 실제로 보이는 영역(visualViewport)에 딱 맞춘다.
  // iOS는 키보드가 떠도 레이아웃 높이가 그대로라서, 이걸 안 하면 입력창이 키보드 뒤로 숨는다.
  const appEl = $('#app');
  function syncViewport() {
    const vv = window.visualViewport;
    const h = vv ? vv.height : window.innerHeight;
    const top = vv ? vv.offsetTop : 0;
    appEl.style.height = `${Math.round(h)}px`;
    appEl.style.transform = top > 0 ? `translateY(${Math.round(top)}px)` : '';
    document.body.classList.toggle('compact', h < 560);
    onFieldResize();
  }

  function clearField() {
    ui.field.querySelectorAll('.word, .burst, .score-pop, .reveal').forEach((n) => n.remove());
    ui.combo.className = 'combo';
    ui.banner.className = 'banner';
    words = [];
  }

  function startGame() {
    Sound.init();
    clearField();
    Object.assign(state, {
      phase: 'playing', mode: prefs.mode, stage: prefs.stage,
      score: 0, hp: CONFIG.maxHp, combo: 0, maxCombo: 0,
      elapsed: 0, level: 1, spawnTimer: 0.4, unlocked: 1, recent: [], revealSlot: 0,
      hits: 0, typedChars: 0, missed: new Map(),
    });
    ui.setup.hidden = true; ui.over.hidden = true; ui.pause.hidden = true;
    ui.hudMode.textContent = MODE_LABEL[state.mode];
    ui.hudStage.textContent = STAGE_LABEL[state.stage];
    ui.input.placeholder = IS_TOUCH
      ? (state.mode === 'memory' ? '뜻에 맞는 영어 표현을 끝까지 입력' : '떨어지는 표현을 끝까지 입력')
      : (state.mode === 'memory' ? '한국어 뜻에 맞는 영어 표현 입력 후 Enter' : '떨어지는 표현을 그대로 입력 후 Enter');
    ui.input.disabled = false;
    ui.input.value = '';
    ui.hint.textContent = '';
    measureField();
    updateHud();
    ui.input.focus();
  }

  const fallTime = (lv) =>
    Math.max(CONFIG.minFallTime, CONFIG.baseFallTime - (lv - 1) * CONFIG.fallTimeStep)
    * (IS_TOUCH ? CONFIG.touchFallScale : 1);
  const spawnInterval = (lv) =>
    Math.max(CONFIG.minSpawn, CONFIG.baseSpawn - (lv - 1) * CONFIG.spawnStep)
    * (IS_TOUCH ? CONFIG.touchSpawnScale : 1) * rand(0.85, 1.15);
  const maxOnScreen = () => (state.fw < 600 ? CONFIG.narrowMaxOnScreen : CONFIG.maxOnScreen);

  function update(dt) {
    state.elapsed += dt;

    const lv = 1 + Math.floor(state.elapsed / CONFIG.levelEvery);
    if (lv > state.level) {
      state.level = lv;
      updateHud();
      showBanner(`❄ 속도 Lv ${lv}`, 'small');
      Sound.levelUp();
    }
    if (state.stage === 'all') {
      const u = unlockedStageCount(state.elapsed);
      if (u > state.unlocked) {
        state.unlocked = u;
        showBanner(`${u}단계 표현 합류!`, 'small');
      }
    }

    state.spawnTimer -= dt;
    if (!words.length && state.spawnTimer > 0.5) state.spawnTimer = 0.5; // 화면이 비면 바로 다음 단어
    if (state.spawnTimer <= 0) {
      if (words.length < maxOnScreen()) spawn();
      state.spawnTimer = spawnInterval(state.level);
    }

    for (let i = words.length - 1; i >= 0; i--) {
      const w = words[i];
      w.t += dt;
      w.y += w.speed * dt;
      place(w);
      if (w.y + w.h >= state.fh) {
        missWord(w);
        if (state.phase !== 'playing') return;
      }
    }
  }

  function pickWord() {
    const pool = getPool(state.stage, state.elapsed);
    const active = new Set(words.map((w) => w.data.en));
    let cands = pool.filter((w) => !active.has(w.en) && !state.recent.includes(w.en));
    if (!cands.length) cands = pool.filter((w) => !active.has(w.en));
    if (!cands.length) return null;
    const pick = cands[Math.floor(Math.random() * cands.length)];
    state.recent.push(pick.en);
    const cap = Math.min(10, Math.floor(pool.length / 2));
    while (state.recent.length > cap) state.recent.shift();
    return pick;
  }

  function spawn() {
    const data = pickWord();
    if (!data) return;
    const golden = state.elapsed >= CONFIG.goldenMinTime
      && !words.some((w) => w.golden)
      && Math.random() < CONFIG.goldenChance;

    const el = document.createElement('div');
    el.className = `word ${state.mode === 'memory' ? 'ko' : 'en'}${golden ? ' golden' : ''}`;
    const inner = document.createElement('div');
    inner.className = 'word-inner';
    let typed = null, rest = null;
    if (state.mode === 'memory') {
      inner.textContent = data.ko;
    } else {
      typed = document.createElement('span'); typed.className = 'typed';
      rest = document.createElement('span'); rest.className = 'rest'; rest.textContent = data.en;
      inner.append(typed, rest);
    }
    el.append(inner);
    el.style.visibility = 'hidden';
    ui.field.append(el);

    // 화면 폭보다 긴 표현(예: non-transitory computer-readable medium)은 줄바꿈
    const maxWidth = state.fw - 16;
    if (el.offsetWidth > maxWidth) {
      el.classList.add('wrap');
      inner.style.maxWidth = `${maxWidth}px`;
    }
    const ww = el.offsetWidth, wh = el.offsetHeight;
    const amp = reducedMotion || el.classList.contains('wrap') ? 0 : rand(5, 13);
    const minX = 8 + amp;
    const maxX = Math.max(minX, state.fw - ww - 8 - amp);

    // 위쪽에 있는 단어와 최대한 겹치지 않는 x 고르기
    let bestX = rand(minX, maxX), bestGap = -Infinity;
    for (let k = 0; k < 8; k++) {
      const x = rand(minX, maxX);
      let gap = Infinity;
      for (const o of words) {
        if (o.y > wh * 4) continue;
        gap = Math.min(gap, Math.max(o.baseX - (x + ww), x - (o.baseX + o.w)));
      }
      if (gap > bestGap) { bestGap = gap; bestX = x; }
      if (gap > 24) break;
    }

    // 긴 표현은 조금 천천히
    const lenFactor = data.en.length > 24 ? 0.8 : data.en.length > 14 ? 0.9 : 1;
    const answers = state.mode === 'memory' ? [data.en, ...(data.alt || [])] : [data.en];

    const w = {
      data, el, typed, rest, golden,
      w: ww, h: wh, baseX: bestX, x: bestX, y: -wh, t: 0,
      amp, freq: rand(1.1, 1.9), phase: rand(0, Math.PI * 2), rot: reducedMotion ? 0 : rand(1.5, 4),
      speed: (state.fh / fallTime(state.level)) * lenFactor * (golden ? 0.85 : 1) * rand(0.92, 1.08),
      answers: answers.map(normalize),
    };
    words.push(w);
    place(w);
    applyHighlight(w, currentPrefix());
    el.style.visibility = '';
  }

  // 눈송이처럼 좌우로 살랑살랑
  function place(w) {
    const ph = w.t * w.freq + w.phase;
    w.x = w.baseX + Math.sin(ph) * w.amp;
    const rot = Math.sin(ph + 0.8) * w.rot;
    w.el.style.transform = `translate3d(${w.x.toFixed(1)}px, ${w.y.toFixed(1)}px, 0) rotate(${rot.toFixed(2)}deg)`;
  }

  function removeFromList(w) {
    const i = words.indexOf(w);
    if (i >= 0) words.splice(i, 1);
  }

  // ───────────────────────── 입력 ─────────────────────────
  function currentPrefix() {
    return ui.input.value.replace(/^\s+/, '').replace(/\s+/g, ' ').toLowerCase();
  }

  // 타자 모드: 지금까지 친 글자와 앞부분이 같은 단어를 하이라이트
  function applyHighlight(w, prefix) {
    if (!w.typed) return;
    const en = w.data.en;
    const match = prefix.length > 0 && en.toLowerCase().startsWith(prefix);
    w.typed.textContent = match ? en.slice(0, prefix.length) : '';
    w.rest.textContent = match ? en.slice(prefix.length) : en;
    w.el.classList.toggle('targeted', match);
  }

  function onInputChanged() {
    const prefix = currentPrefix();
    for (const w of words) applyHighlight(w, prefix);
    ui.hint.textContent = HANGUL.test(ui.input.value) ? '한/영 키를 눌러 영어로 입력하세요' : '';
  }

  ui.input.addEventListener('input', () => {
    if (state.phase !== 'playing') return;
    Sound.key();
    onInputChanged();
    if (IS_TOUCH) tryAutoSubmit();
  });

  // 휴대폰: Enter 없이, 화면의 단어와 정확히 같아지는 순간 자동 정답 처리
  let autoTimer = 0;
  function tryAutoSubmit() {
    clearTimeout(autoTimer);
    const raw = ui.input.value;
    if (/\s$/.test(raw)) return; // 끝에 띄어쓰기 = 아직 치는 중 (예: 'prior ' → 'prior art')
    const ans = normalize(raw);
    if (!ans || !words.some((w) => w.answers.includes(ans))) return;
    // 'patent'를 쳤는데 'patent office'도 떠 있으면 바로 터뜨리지 않고 잠깐 기다린다
    const longer = words.some((w) => w.answers.some((a) => a.length > ans.length && a.startsWith(ans)));
    if (!longer) { submit(); return; }
    autoTimer = setTimeout(() => {
      if (state.phase === 'playing' && normalize(ui.input.value) === ans) submit();
    }, CONFIG.autoSubmitWaitMs);
  }

  ui.input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    if (e.isComposing || e.keyCode === 229) return; // 한글 조합 중 Enter 무시
    e.preventDefault();
    if (state.phase === 'playing') submit();
  });

  function submit() {
    clearTimeout(autoTimer);
    const ans = normalize(ui.input.value);
    if (!ans) return;
    let target = null;
    for (const w of words) {
      if (w.answers.includes(ans) && (!target || w.y > target.y)) target = w; // 땅에 가까운 것부터
    }
    if (target) {
      state.hits++;
      state.typedChars += ans.length;
      hitWord(target);
    } else {
      if (state.combo) { state.combo = 0; hideCombo(); }
      Sound.wrong();
      retrigger(ui.input, 'shake');
    }
    ui.input.value = '';
    onInputChanged();
  }

  // ───────────────────────── 정답 / 실패 ─────────────────────────
  function hitWord(w) {
    removeFromList(w);
    state.combo++;
    state.maxCombo = Math.max(state.maxCombo, state.combo);

    const base = letterCount(w.data.en) * 10 * state.level;
    const bonus = state.combo >= CONFIG.comboMinForBonus
      ? Math.round(base * Math.min(state.combo, 20) * 0.05)
      : 0;
    const gain = (w.golden ? base * CONFIG.goldenMultiplier : base) + bonus;
    state.score += gain;

    popEffect(w);
    scorePop(w.x + w.w / 2, w.y, `+${fmt(gain)}`, w.golden ? 'gold' : bonus ? 'bonus' : '');
    if (state.combo >= 2) showCombo(state.combo, bonus);

    if (w.golden) {
      Sound.golden();
      clearAll();
    } else {
      Sound.ding(state.combo);
    }
    retrigger(ui.score, 'bump');
    updateHud();
  }

  // 황금 단어: 화면의 모든 단어를 차례로 터뜨린다
  function clearAll() {
    const others = words.slice();
    words = [];
    let total = 0;
    others.forEach((o, i) => {
      const g = letterCount(o.data.en) * 10 * state.level;
      total += g;
      setTimeout(() => {
        popEffect(o);
        scorePop(o.x + o.w / 2, o.y, `+${fmt(g)}`, 'gold small');
        Sound.sparkle(i);
      }, 80 + i * 55);
    });
    state.score += total;
    retrigger(ui.flash, 'on');
    showBanner(others.length ? `★ 황금 단어! 눈송이 ${others.length}개 모두 제거` : '★ 황금 단어!', 'gold');
    state.spawnTimer = Math.max(state.spawnTimer, 1.2);
  }

  function missWord(w) {
    removeFromList(w);
    state.hp = Math.max(0, state.hp - CONFIG.hitDamage);
    if (state.combo) { state.combo = 0; hideCombo(); }

    const rec = state.missed.get(w.data.en);
    if (rec) rec.count++;
    else state.missed.set(w.data.en, { data: w.data, count: 1 });

    w.el.classList.add('melting');
    setTimeout(() => w.el.remove(), 650);
    if (state.mode === 'memory') reveal(w);

    retrigger(ui.ground, 'hit');
    if (!reducedMotion) retrigger(ui.field, 'quake');
    Sound.thud();
    updateHud();
    if (state.hp <= 0) endGame(false);
  }

  // 암기 모드: 놓친 단어 자리에 '한국어 → 정답 영어'를 잠깐 보여준다
  function reveal(w) {
    const r = document.createElement('div');
    r.className = 'reveal';
    const ko = document.createElement('span'); ko.className = 'r-ko'; ko.textContent = w.data.ko;
    const arrow = document.createElement('span'); arrow.className = 'r-arrow'; arrow.textContent = '→';
    const en = document.createElement('span'); en.className = 'r-en'; en.textContent = w.data.en;
    r.append(ko, arrow, en);
    // 동시에 여러 개가 떨어져도 겹치지 않게 높이를 번갈아 배치
    r.style.bottom = `${8 + (state.revealSlot++ % 3) * 38}px`;
    ui.field.append(r);
    const half = r.offsetWidth / 2;
    r.style.left = `${clamp(w.x + w.w / 2, half + 8, Math.max(half + 8, state.fw - half - 8))}px`;
    setTimeout(() => r.remove(), CONFIG.revealMs);
  }

  function endGame(quit) {
    if (state.phase !== 'playing' && state.phase !== 'paused') return;
    state.phase = 'over';
    ui.pause.hidden = true;
    ui.input.disabled = true;
    ui.input.blur();
    ui.hint.textContent = '';
    hideCombo();
    for (const w of words) w.el.classList.add('frozen');
    if (!quit) {
      Sound.gameOver();
      showBanner('땅의 눈이 모두 녹았어요', 'over');
    }
    const record = Best.submit(state.mode, state.stage, state.score);
    setTimeout(() => showResult(quit, record), quit ? 150 : 1400);
  }

  // 분당 타수: 맞힌 입력의 글자 수(띄어쓰기 포함) ÷ 실제 플레이 시간(일시정지 제외)
  function typingSpeed() {
    const minutes = state.elapsed / 60;
    return minutes > 0 ? Math.round(state.typedChars / minutes) : 0;
  }

  function showResult(quit, record) {
    ui.overMeta.textContent = `${MODE_LABEL[state.mode]} · ${STAGE_LABEL[state.stage]}`;
    ui.overTitle.textContent = quit ? '게임 종료' : '게임 오버';
    ui.overScore.textContent = fmt(state.score);
    ui.newBest.hidden = !record.isNew;
    ui.stHits.textContent = fmt(state.hits);
    ui.stCpm.textContent = fmt(typingSpeed());
    ui.stBest.textContent = fmt(record.best);
    renderMissList();
    ui.over.hidden = false;
    ui.over.scrollTop = 0;
    state.overAt = performance.now();
  }

  // 오답 단어장: 이번 판에 놓친 단어와 뜻
  function renderMissList() {
    const items = [...state.missed.values()];
    ui.missCount.textContent = String(items.length);
    ui.missList.replaceChildren();
    if (!items.length) {
      const li = document.createElement('li');
      li.className = 'term-empty';
      li.textContent = '놓친 단어가 없어요. 완벽해요! ❄';
      ui.missList.append(li);
      return;
    }
    for (const { data, count } of items) {
      const li = document.createElement('li');
      li.className = 'term';
      const chip = document.createElement('span');
      chip.className = `chip s${data.stage}`;
      chip.textContent = `${data.stage}단계`;
      const main = document.createElement('div');
      main.className = 'term-main';
      const en = document.createElement('span'); en.className = 'term-en'; en.textContent = data.en;
      const ko = document.createElement('span'); ko.className = 'term-ko'; ko.textContent = data.ko;
      main.append(en, ko);
      const cnt = document.createElement('span');
      cnt.className = 'term-count';
      cnt.textContent = count > 1 ? `×${count}` : '';
      li.append(chip, main, cnt);
      if (data.note) {
        const note = document.createElement('p');
        note.className = 'term-note';
        note.textContent = data.note;
        li.append(note);
      }
      ui.missList.append(li);
    }
  }

  // ───────────────────────── 이펙트 ─────────────────────────
  function popEffect(w) {
    burst(w.x + w.w / 2, w.y + w.h / 2, w.golden);
    w.el.classList.add('popping');
    setTimeout(() => w.el.remove(), 320);
  }

  function burst(cx, cy, gold) {
    const b = document.createElement('div');
    b.className = `burst${gold ? ' gold' : ''}`;
    b.style.left = `${cx}px`;
    b.style.top = `${cy}px`;
    const ring = document.createElement('div');
    ring.className = 'ring';
    b.append(ring);
    const n = gold ? 16 : 12;
    for (let i = 0; i < n; i++) {
      const p = document.createElement('span');
      const flake = i % 3 === 0;
      p.className = flake ? 'p flake' : 'p';
      if (flake) p.textContent = gold ? '★' : '❄';
      const ang = (i / n) * Math.PI * 2 + rand(-0.2, 0.2);
      const dist = rand(34, gold ? 95 : 70);
      p.style.setProperty('--dx', `${(Math.cos(ang) * dist).toFixed(1)}px`);
      p.style.setProperty('--dy', `${(Math.sin(ang) * dist).toFixed(1)}px`);
      p.style.setProperty('--rot', `${Math.round(rand(-180, 180))}deg`);
      b.append(p);
    }
    ui.field.append(b);
    setTimeout(() => b.remove(), 750);
  }

  function scorePop(x, y, text, cls) {
    const s = document.createElement('div');
    s.className = `score-pop ${cls}`;
    s.textContent = text;
    s.style.left = `${clamp(x, 30, state.fw - 30)}px`;
    s.style.top = `${Math.max(y, 30)}px`;
    ui.field.append(s);
    setTimeout(() => s.remove(), 950);
  }

  function showCombo(combo, bonus) {
    ui.combo.replaceChildren();
    const n = document.createElement('b'); n.textContent = combo;
    const label = document.createElement('span'); label.className = 'label'; label.textContent = 'COMBO';
    ui.combo.append(n, label);
    if (bonus) {
      const bn = document.createElement('span'); bn.className = 'bonus'; bn.textContent = `보너스 +${fmt(bonus)}`;
      ui.combo.append(bn);
    }
    const tier = combo >= 20 ? ' tier3' : combo >= 10 ? ' tier2' : combo >= 5 ? ' tier1' : '';
    ui.combo.className = `combo${tier}`;
    void ui.combo.offsetWidth;
    ui.combo.classList.add('show');
    clearTimeout(comboTimer);
    comboTimer = setTimeout(hideCombo, 1600);
  }

  function hideCombo() {
    clearTimeout(comboTimer);
    if (ui.combo.classList.contains('show')) {
      ui.combo.classList.remove('show');
      ui.combo.classList.add('fade');
    }
  }

  function showBanner(text, cls = '') {
    ui.banner.textContent = text;
    ui.banner.className = `banner ${cls}`;
    void ui.banner.offsetWidth;
    ui.banner.classList.add('show');
  }

  function updateHud() {
    ui.score.textContent = fmt(state.score);
    ui.hudLevel.textContent = `Lv ${state.level}`;
    const ratio = state.hp / CONFIG.maxHp;
    ui.hpFill.style.width = `${ratio * 100}%`;
    ui.hpFill.classList.toggle('low', ratio <= 0.3);
    ui.hpBar.setAttribute('aria-valuenow', String(state.hp));
    ui.ground.style.setProperty('--hp', ratio.toFixed(2));
  }

  // ───────────────────────── 일시정지 ─────────────────────────
  function setPaused(paused) {
    if (paused && state.phase === 'playing') {
      state.phase = 'paused';
      ui.pause.hidden = false;
      ui.input.disabled = true;
    } else if (!paused && state.phase === 'paused') {
      state.phase = 'playing';
      ui.pause.hidden = true;
      ui.input.disabled = false;
      ui.input.focus();
    }
  }

  // ───────────────────────── 이벤트 ─────────────────────────
  ui.startBtn.addEventListener('click', startGame);
  ui.retryBtn.addEventListener('click', startGame);
  ui.setupBtn.addEventListener('click', showSetup);
  ui.pauseBtn.addEventListener('click', (e) => {
    if (e.detail > 0) ui.pauseBtn.blur();
    setPaused(state.phase === 'playing');
  });
  ui.resumeBtn.addEventListener('click', () => setPaused(false));
  ui.quitBtn.addEventListener('click', () => endGame(true));

  function renderSoundBtn() {
    ui.soundBtn.textContent = Sound.on ? '🔊' : '🔇';
    ui.soundBtn.setAttribute('aria-pressed', String(Sound.on));
  }
  ui.soundBtn.addEventListener('click', (e) => {
    Sound.on = !Sound.on;
    store.set('pwr.sound', Sound.on);
    Sound.init();
    renderSoundBtn();
    if (e.detail > 0) ui.soundBtn.blur();
    if (state.phase === 'playing') ui.input.focus();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (state.phase === 'playing' || state.phase === 'paused') {
        e.preventDefault();
        setPaused(state.phase === 'playing');
      }
      return;
    }
    if (e.key !== 'Enter' || e.isComposing) return;
    if (document.activeElement && document.activeElement.tagName === 'BUTTON') return;
    if (state.phase === 'setup') { e.preventDefault(); startGame(); }
    else if (state.phase === 'over' && !ui.over.hidden && performance.now() - state.overAt > 600) {
      e.preventDefault(); startGame();
    }
  });

  // 게임 중 빈 곳을 눌러도 입력창 포커스 유지
  ui.field.addEventListener('mousedown', (e) => {
    if (state.phase === 'playing') { e.preventDefault(); ui.input.focus(); }
  });
  // 휴대폰: 키보드를 내렸다면 게임 화면을 탭해서 다시 올릴 수 있다
  ui.field.addEventListener('touchend', (e) => {
    if (state.phase === 'playing') { e.preventDefault(); ui.input.focus(); }
  });
  ui.input.addEventListener('blur', () => {
    if (IS_TOUCH && state.phase === 'playing') ui.hint.textContent = '화면을 탭하면 키보드가 다시 열려요';
  });
  ui.input.addEventListener('focus', () => {
    if (state.phase === 'playing') onInputChanged();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) setPaused(true);
  });

  // 키보드가 열고 닫힐 때마다 별을 새로 뿌리면 깜빡이므로, 폭이 바뀌거나 크게 커질 때만 다시 그림
  let skyW = window.innerWidth, skyH = window.innerHeight;
  window.addEventListener('resize', () => {
    if (window.innerWidth !== skyW || window.innerHeight > skyH) {
      skyW = window.innerWidth; skyH = window.innerHeight;
      Sky.resize();
    }
    syncViewport();
  });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncViewport);
    window.visualViewport.addEventListener('scroll', syncViewport);
  }

  // ───────────────────────── 메인 루프 ─────────────────────────
  let lastTs = 0;
  function frame(ts) {
    const dt = lastTs ? Math.min((ts - lastTs) / 1000, 0.1) : 0; // 탭 복귀 시 튀는 dt 제한
    lastTs = ts;
    Sky.draw(ts / 1000, dt);
    if (state.phase === 'playing') update(dt);
    requestAnimationFrame(frame);
  }

  Sky.resize();
  syncViewport();
  renderSoundBtn();
  renderSetup();
  updateHud();
  requestAnimationFrame(frame);
})();
