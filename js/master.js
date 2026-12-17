/**
 * master.js — 마스터링 체인
 *
 * 미리듣기와 내보내기가 언제나 같은 결과를 쓰도록,
 * 모든 처리는 OfflineAudioContext 한 번의 렌더로 끝내고 그 버퍼를 그대로 재생·저장한다.
 *
 *  1) Web Audio 그래프 렌더 (게인 → 로우컷 → De-harsh/De-ess/저역정리 → 5밴드 EQ
 *     → 글루 컴프레서 → 스테레오 폭/모노 베이스 → 소프트 클리퍼)
 *  2) 라우드니스 측정 → 타겟 LUFS 로 게인 노멀라이즈
 *  3) 룩어헤드 트루피크 리미터 + 트루피크 검증 (필요하면 보정 반복)
 */

import { measureLoudness, truePeakDb, samplePeakDb } from './loudness.js';

const DB = (lin) => 20 * Math.log10(Math.max(lin, 1e-12));
const LIN = (db) => Math.pow(10, db / 20);

/* ---------------- 그래프 조각들 ---------------- */

function makeFilter(ctx, type, freq, Q, gain) {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  if (Q != null) f.Q.value = Q;
  if (gain != null) f.gain.value = gain;
  return f;
}

/** M/S 스테레오 폭 (100% = 원본, 0% = 모노, 180% = 넓게) */
function stereoWidthNode(ctx, input, width) {
  const sp = ctx.createChannelSplitter(2);
  input.connect(sp);

  const lh = ctx.createGain(); lh.gain.value = 0.5;
  const rh = ctx.createGain(); rh.gain.value = 0.5;
  const lnh = ctx.createGain(); lnh.gain.value = 0.5;
  const rnh = ctx.createGain(); rnh.gain.value = -0.5;
  sp.connect(lh, 0); sp.connect(rh, 1);
  sp.connect(lnh, 0); sp.connect(rnh, 1);

  const mid = ctx.createGain();
  const side = ctx.createGain();
  lh.connect(mid); rh.connect(mid);
  lnh.connect(side); rnh.connect(side);

  const sg = ctx.createGain(); sg.gain.value = width;
  const sgn = ctx.createGain(); sgn.gain.value = -width;
  side.connect(sg); side.connect(sgn);

  const merger = ctx.createChannelMerger(2);
  mid.connect(merger, 0, 0); mid.connect(merger, 0, 1);
  sg.connect(merger, 0, 0); sgn.connect(merger, 0, 1);
  return merger;
}

/** 200Hz 이하 모노 베이스 */
function monoBassNode(ctx, input, freq = 200) {
  const lp = makeFilter(ctx, 'lowpass', freq, 0.7071067811865476);
  const hp = makeFilter(ctx, 'highpass', freq, 0.7071067811865476);
  input.connect(lp);
  input.connect(hp);

  const sp = ctx.createChannelSplitter(2);
  lp.connect(sp);
  const gl = ctx.createGain(); gl.gain.value = 0.5;
  const gr = ctx.createGain(); gr.gain.value = 0.5;
  sp.connect(gl, 0); sp.connect(gr, 1);
  const mono = ctx.createGain();
  gl.connect(mono); gr.connect(mono);

  const merger = ctx.createChannelMerger(2);
  mono.connect(merger, 0, 0); mono.connect(merger, 0, 1);

  const mix = ctx.createGain();
  merger.connect(mix);
  hp.connect(mix);
  return mix;
}

/** 소프트 클리퍼 곡선 — 문턱 이하 완전 선형, 위만 부드럽게 압착 */
function softClipCurve(knee = 0.65) {
  const N = 8192;
  const curve = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const x = (i / (N - 1)) * 2 - 1;
    const a = Math.abs(x);
    const y = a <= knee ? a : knee + (1 - knee) * Math.tanh((a - knee) / (1 - knee));
    curve[i] = x < 0 ? -y : y;
  }
  return curve;
}

/* ---------------- 그래프 조립 ---------------- */

function buildGraph(ctx, buffer, p) {
  const src = ctx.createBufferSource();
  src.buffer = buffer;

  let node = ctx.createGain();
  src.connect(node);

  // 입력 게인
  const inGain = ctx.createGain();
  inGain.gain.value = LIN(p.inputGain);
  node.connect(inGain);
  node = inGain;

  // 30Hz 로우컷
  if (p.lowcut) {
    const f = makeFilter(ctx, 'highpass', 30, 0.7071067811865476);
    node.connect(f); node = f;
  }

  // De-harsh (3.8–5.2kHz 부근)
  if (p.deHarsh > 0.01) {
    const f = makeFilter(ctx, 'peaking', 4400, 0.9, -p.deHarsh);
    node.connect(f); node = f;
  }
  // De-ess (9kHz)
  if (p.deEss > 0.01) {
    const f = makeFilter(ctx, 'peaking', 9000, 1.1, -p.deEss);
    node.connect(f); node = f;
  }
  // 110Hz 저역 뭉침 (Suno Fix)
  if (p.low110 > 0.01) {
    const f = makeFilter(ctx, 'lowshelf', 110, 0.9, -p.low110);
    node.connect(f); node = f;
  }
  // 250Hz 멍함
  if (p.cutMud > 0.01) {
    const f = makeFilter(ctx, 'peaking', 250, 1.1, -p.cutMud);
    node.connect(f); node = f;
  }

  // 5밴드 EQ
  const eq = [
    ['lowshelf', 80, 1.0, p.eq80],
    ['peaking', 250, 1.2, p.eq250],
    ['peaking', 1000, 1.0, p.eq1k],
    ['peaking', 4000, 1.0, p.eq4k],
    ['highshelf', 12000, 1.0, p.eq12k],
  ];
  for (const [type, f0, Q, g] of eq) {
    if (Math.abs(g) < 0.01) continue;
    const f = makeFilter(ctx, type, f0, Q, g);
    node.connect(f); node = f;
  }

  // 글루 컴프레서 (Suno 과압축 방지용 순한 세팅)
  if (p.compOn) {
    const amt = Math.min(1, Math.max(0, p.compAmount / 100));
    const c = ctx.createDynamicsCompressor();
    c.threshold.value = -10 - amt * 14;   // -10 ~ -24 dB
    c.knee.value = 12;
    c.ratio.value = 1.3 + amt * 1.7;      // 1.3 ~ 3.0
    c.attack.value = 0.02;
    c.release.value = 0.25;
    node.connect(c); node = c;
  }

  // 스테레오 폭
  if (Math.abs(p.width - 100) > 0.5) {
    node = stereoWidthNode(ctx, node, p.width / 100);
  }

  // 모노 베이스
  if (p.monoBass) {
    node = monoBassNode(ctx, node, 200);
  }

  // 소프트 클리퍼
  if (p.softClip) {
    const ws = ctx.createWaveShaper();
    ws.curve = softClipCurve(p.clipKnee ?? 0.65);
    ws.oversample = '4x';
    node.connect(ws);
    node = ws;
  }

  node.connect(ctx.destination);
  return src;
}

/* ---------------- 리미터 ---------------- */

const boxBlur = (src, dst, w) => {
  const n = src.length;
  const inv = 1 / w;
  const head = Math.min(w, n);
  let acc = 0;
  for (let i = 0; i < head; i++) acc += src[i];
  for (let i = 0; i < n; i++) {
    dst[i] = acc * inv;
    acc -= src[i];
    if (i + w < n) acc += src[i + w];
  }
};

/**
 * 룩어헤드 리미터 (제자리 처리).
 * 청크 단위로 처리해 메모리를 아끼고, 청크 경계는 마진 구간을 버퍼로 써 이어 붙인다.
 */
function limitInPlace(channels, sampleRate, ceilingDb, opts = {}) {
  const n = channels[0].length;
  const ceil = LIN(ceilingDb);
  const look = Math.max(1, Math.round((sampleRate * (opts.lookaheadMs ?? 5)) / 1000));
  const releaseMs = opts.releaseMs ?? 80;
  const relCoef = Math.exp(-1 / ((sampleRate * releaseMs) / 1000));
  const margin = look * 4 + 4096;
  const chunkLen = Math.max(16384, Math.round(sampleRate * 4));
  const cap = chunkLen + margin * 2;

  const req = new Float32Array(cap);
  const tgt = new Float32Array(cap);
  const env = new Float32Array(cap);
  const dq = new Int32Array(cap);

  const chL = channels[0];
  const chR = channels.length > 1 ? channels[1] : channels[0];
  let maxReduction = 0;

  for (let start = 0; start < n; start += chunkLen) {
    const end = Math.min(n, start + chunkLen);
    const a = Math.max(0, start - margin);
    const b = Math.min(n, end + margin);
    const len = b - a;

    // 1) 필요한 게인
    for (let i = 0; i < len; i++) {
      const idx = a + i;
      const l = Math.abs(chL[idx]);
      const r = Math.abs(chR[idx]);
      const pk = l > r ? l : r;
      req[i] = pk > ceil ? ceil / pk : 1;
    }

    // 2) ±look 구간 최소값 (뒤로 한 번, 앞으로 한 번)
    for (let i = 0; i < len; i++) tgt[i] = req[i];
    let head = 0, tail = 0;
    for (let i = len - 1; i >= 0; i--) {
      while (tail > head && tgt[dq[tail - 1]] >= tgt[i]) tail--;
      dq[tail++] = i;
      while (dq[head] > i + look) head++;
      tgt[i] = tgt[dq[head]];
    }
    // 앞 방향: tgt 를 기준으로 [i-look, i] 최소 → 결과를 env 에 임시 저장
    head = 0; tail = 0;
    for (let i = 0; i < len; i++) {
      while (tail > head && tgt[dq[tail - 1]] >= tgt[i]) tail--;
      dq[tail++] = i;
      while (dq[head] < i - look) head++;
      env[i] = tgt[dq[head]];
    }

    // 3) 부드럽게 (삼각 창 = 박스 두 번)
    boxBlur(env, tgt, look + 1);
    boxBlur(tgt, env, look + 1);

    // 4) 적용 (릴리즈 상태는 청크마다 새로 시작해도 안전하도록 마진 안에서 수렴)
    let g = 1;
    for (let i = 0; i < len; i++) {
      const t = env[i] < 1 ? env[i] : 1;
      if (t < g) g = t;
      else g = t + (g - t) * relCoef;
      const idx = a + i;
      if (idx < start || idx >= end) continue;
      if (g < 1) {
        chL[idx] *= g;
        if (channels.length > 1) chR[idx] *= g;
      }
      if (g < 1 && DB(g) < maxReduction) maxReduction = DB(g);
    }
  }
  return maxReduction;
}

/* ---------------- 렌더 파이프라인 ---------------- */

/**
 * @param {AudioBuffer} original
 * @param {object} p 파라미터
 * @param {(pct:number, label:string)=>void} report
 * @returns {Promise<{channels:Float32Array[], sampleRate:number, metrics:object, limiterDb:number}>}
 */
export async function renderMaster(original, p, report = () => {}) {
  const sr = p.sampleRate;
  const length = Math.max(1, Math.ceil(original.duration * sr));

  report(4, '그래프 준비');
  const ctx = new OfflineAudioContext(2, length, sr);
  const src = buildGraph(ctx, original, p);
  src.start(0);

  report(10, 'DSP 처리 중');
  const rendered = await ctx.startRendering();
  const chL = rendered.getChannelData(0);
  const chR = rendered.getChannelData(1);

  // 이후 단계에서 제자리 수정하므로, 원본 그래프 결과는 '기준(base)'으로 쓴다.
  const base = [chL, chR];
  const scratch = new Float32Array(length);

  report(42, '라우드니스 측정');
  await tick();
  const pre = measureLoudness(base, sr, scratch);

  // 게인 노멀라이즈
  let gainDb = 0;
  if (p.normalize && Number.isFinite(pre.integrated)) {
    gainDb = p.targetLufs - pre.integrated;
    gainDb = Math.max(-24, Math.min(24, gainDb));
  }
  if (Math.abs(gainDb) > 0.001) {
    const g = LIN(gainDb);
    for (const ch of base) for (let i = 0; i < length; i++) ch[i] *= g;
  }

  report(55, '트루피크 리미팅');
  await tick();
  let work = [new Float32Array(chL), new Float32Array(chR)];
  const limOpts = { releaseMs: p.limiterRelease ?? 80 };
  let limiterDb = limitInPlace(work, sr, p.ceiling, limOpts);

  // 트루피크 검증 후 보정
  let tp = truePeakDb(work);
  if (tp > p.ceiling + 0.01) {
    const trim = LIN(p.ceiling - tp);
    for (const ch of work) for (let i = 0; i < length; i++) ch[i] *= trim;
    gainDb += DB(trim);
  }

  report(74, '결과 측정');
  await tick();
  let post = measureLoudness(work, sr, scratch);

  // 리미팅이 깎아먹은 라우드니스를 타겟에 수렴시킨다.
  // 개선되는 후보만 채택하고, 더 나아지지 않으면 곧바로 되돌리고 멈춘다.
  if (p.normalize && Number.isFinite(post.integrated)) {
    let bestDiff = Math.abs(p.targetLufs - post.integrated);
    for (let i = 0; i < 5 && bestDiff > 0.05; i++) {
      const diff = p.targetLufs - post.integrated;
      const step = Math.max(-2.5, Math.min(2.5, diff * 1.6));
      const g = LIN(step);
      for (const ch of base) for (let k = 0; k < length; k++) ch[k] *= g;

      report(74 + i * 4, '타겟 맞춤 재처리');
      await tick();
      const cand = [new Float32Array(base[0]), new Float32Array(base[1])];
      const candLim = limitInPlace(cand, sr, p.ceiling, limOpts);
      let trimDb = 0;
      const candTp = truePeakDb(cand);
      if (candTp > p.ceiling + 0.01) {
        trimDb = p.ceiling - candTp;
        const trim = LIN(trimDb);
        for (const ch of cand) for (let k = 0; k < length; k++) ch[k] *= trim;
      }
      const candPost = measureLoudness(cand, sr, scratch);
      const candDiff = Math.abs(p.targetLufs - candPost.integrated);

      if (candDiff < bestDiff - 0.005) {
        work = cand;
        post = candPost;
        limiterDb = candLim;
        gainDb += step + trimDb;
        bestDiff = candDiff;
      } else {
        const back = LIN(-step);
        for (const ch of base) for (let k = 0; k < length; k++) ch[k] *= back;
        break;
      }
    }
  }

  report(96, '마무리');
  const metrics = {
    lufs: post.integrated,
    lra: post.lra,
    truePeak: truePeakDb(work),
    samplePeak: samplePeakDb(work),
  };

  return { channels: work, sampleRate: sr, length, metrics, gainDb, limiterDb };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
