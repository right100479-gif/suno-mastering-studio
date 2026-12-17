/**
 * loudness.js — ITU-R BS.1770-4 / EBU R128 측정
 *
 *  · K-weighting (2단 바이쿼드: 하이셸프 + 하이패스)
 *  · 통합 라우드니스 (400ms 블록 / 75% 중첩, 절대 -70 게이트 + 상대 게이트)
 *  · LRA (3초 숏텀 / 2/3 중첩, 절대 -70 + 상대 -20 게이트)
 *  · 트루 피크 (4× 오버샘플링, 윈도우드 사인크 보간)
 *  · 샘플 피크
 *
 * 모든 함수는 Float32Array 채널 배열을 받는다. (오디오 스레드 밖, 일반 JS)
 */

export const GATE_ABS = -70;
const BLOCK = 0.4;      // s
const HOP = 0.1;        // s
const LRA_BLOCK = 3.0;  // s
const LRA_HOP = 1.0;    // s

/* ---------------- K-weighting ---------------- */

export function kWeightingCoeffs(fs) {
  // BS.1770-4 의 기준 파라미터
  const shelf = { f0: 1681.974450955533, G: 3.999843853973347, Q: 0.7071752369554196 };
  const hp = { f0: 38.13547087602444, Q: 0.5003270373238773 };

  // 1단: 하이셸프
  const K1 = Math.tan((Math.PI * shelf.f0) / fs);
  const Vh = Math.pow(10, shelf.G / 20);
  const Vb = Math.pow(Vh, 0.4996667741545416);
  const a0s = 1 + K1 / shelf.Q + K1 * K1;
  const stage1 = {
    b0: (Vh + (Vb * K1) / shelf.Q + K1 * K1) / a0s,
    b1: (2 * (K1 * K1 - Vh)) / a0s,
    b2: (Vh - (Vb * K1) / shelf.Q + K1 * K1) / a0s,
    a1: (2 * (K1 * K1 - 1)) / a0s,
    a2: (1 - K1 / shelf.Q + K1 * K1) / a0s,
  };

  // 2단: 하이패스
  const K2 = Math.tan((Math.PI * hp.f0) / fs);
  const a0h = 1 + K2 / hp.Q + K2 * K2;
  const stage2 = {
    b0: 1,
    b1: -2,
    b2: 1,
    a1: (2 * (K2 * K2 - 1)) / a0h,
    a2: (1 - K2 / hp.Q + K2 * K2) / a0h,
  };

  return [stage1, stage2];
}

/** src → dest 로 직접필터(IIR) 적용. dest === src 이면 제자리 처리 */
export function applyBiquad(src, c, dest) {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  const { b0, b1, b2, a1, a2 } = c;
  for (let i = 0; i < src.length; i++) {
    const x = src[i];
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x;
    y2 = y1; y1 = y;
    dest[i] = y;
  }
}

/* ---------------- 블록 에너지 ---------------- */

/**
 * 100ms 홉 단위로 K-weighting 된 신호의 제곱합을 누적한다.
 * (400ms/3s 블록은 이 값들을 더해서 정확히 구한다)
 */
function hopEnergies(channels, sampleRate, scratch) {
  const n = channels[0].length;
  const hop = Math.max(1, Math.round(sampleRate * HOP));
  const hops = Math.floor(n / hop);
  const e = new Float64Array(hops);
  const stages = kWeightingCoeffs(sampleRate);
  const kw = scratch && scratch.length >= n ? scratch : new Float32Array(n);

  for (let ch = 0; ch < channels.length; ch++) {
    applyBiquad(channels[ch], stages[0], kw);
    applyBiquad(kw, stages[1], kw);
    for (let h = 0; h < hops; h++) {
      const s0 = h * hop;
      const s1 = s0 + hop;
      let acc = 0;
      for (let i = s0; i < s1; i++) acc += kw[i] * kw[i];
      e[h] += acc;
    }
  }
  return { e, hop, hops };
}

const toLufs = (meanSquare) => -0.691 + 10 * Math.log10(Math.max(meanSquare, 1e-20));

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/* ---------------- 통합 라우드니스 + LRA ---------------- */

export function measureLoudness(channels, sampleRate, scratch) {
  const { e, hop, hops } = hopEnergies(channels, sampleRate, scratch);
  const perBlock = Math.round(BLOCK / HOP); // 4
  const totalSamples = hop * perBlock;

  const loud = [];   // 각 400ms 블록의 라우드니스
  const zs = [];     // 각 블록의 평균 제곱
  for (let i = 0; i + perBlock <= hops; i++) {
    let acc = 0;
    for (let k = 0; k < perBlock; k++) acc += e[i + k];
    const z = acc / totalSamples;
    zs.push(z);
    loud.push(toLufs(z));
  }

  let integrated = -Infinity;
  if (loud.length) {
    // 절대 게이트
    const abs = [];
    for (let i = 0; i < loud.length; i++) if (loud[i] > GATE_ABS) abs.push(i);
    if (abs.length) {
      let zSum = 0;
      for (const i of abs) zSum += zs[i];
      const relGate = toLufs(zSum / abs.length) - 10;
      let zSum2 = 0, cnt = 0;
      for (const i of abs) if (loud[i] > relGate) { zSum2 += zs[i]; cnt++; }
      if (cnt) integrated = toLufs(zSum2 / cnt);
    }
  }

  // LRA
  let lra = 0;
  const lraPer = Math.round(LRA_BLOCK / HOP);   // 30
  const lraStep = Math.round(LRA_HOP / HOP);    // 10
  const shortTerm = [];
  const stSamples = hop * lraPer;
  for (let i = 0; i + lraPer <= hops; i += lraStep) {
    let acc = 0;
    for (let k = 0; k < lraPer; k++) acc += e[i + k];
    const z = acc / stSamples;
    shortTerm.push(toLufs(z));
  }
  if (shortTerm.length) {
    const abs = shortTerm.filter((v) => v > GATE_ABS);
    if (abs.length) {
      const mean = abs.reduce((a, b) => a + b, 0) / abs.length;
      const rel = mean - 20;
      const kept = abs.filter((v) => v > rel).sort((a, b) => a - b);
      if (kept.length >= 2) lra = Math.max(0, percentile(kept, 0.95) - percentile(kept, 0.1));
    }
  }

  return { integrated, lra };
}

/* ---------------- 트루 피크 ---------------- */

const TP_HALF_TAPS = 8;

function sinc(x) {
  if (x === 0) return 1;
  const px = Math.PI * x;
  return Math.sin(px) / px;
}

/** t(샘플 단위, 소수 가능) 위치의 보간값 — Hann 창 사인크 */
function interpAt(x, t) {
  const m = Math.floor(t);
  const frac = t - m;
  let sum = 0;
  for (let k = -TP_HALF_TAPS + 1; k <= TP_HALF_TAPS; k++) {
    const idx = m + k;
    if (idx < 0 || idx >= x.length) continue;
    const d = k - frac;
    const w = 0.5 + 0.5 * Math.cos((Math.PI * d) / TP_HALF_TAPS);
    if (w <= 0) continue;
    sum += x[idx] * sinc(d) * w;
  }
  return sum;
}

/**
 * 4× 오버샘플링 트루 피크(dBTP).
 * 전 샘플을 4배로 늘리지 않고, 국소 최대점 주변만 보간해 빠르게 구한다.
 */
export function truePeakDb(channels) {
  let maxAbs = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      const a = ch[i] < 0 ? -ch[i] : ch[i];
      if (a > maxAbs) maxAbs = a;
    }
  }
  if (!(maxAbs > 0)) return -Infinity;

  const thr = Math.max(maxAbs * 0.05, 1e-7);
  let peak = maxAbs;

  for (const ch of channels) {
    const n = ch.length;
    for (let i = 1; i < n - 1; i++) {
      const v = ch[i];
      const a = v < 0 ? -v : v;
      if (a < thr) continue;
      const ap = ch[i - 1] < 0 ? -ch[i - 1] : ch[i - 1];
      const an = ch[i + 1] < 0 ? -ch[i + 1] : ch[i + 1];
      if (a < ap || a < an) continue; // 국소 최대만 검사
      for (let p = 1; p < 4; p++) {
        const y = Math.abs(interpAt(ch, i + p / 4));
        if (y > peak) peak = y;
      }
    }
  }
  return 20 * Math.log10(peak);
}

export function samplePeakDb(channels) {
  let maxAbs = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      const a = ch[i] < 0 ? -ch[i] : ch[i];
      if (a > maxAbs) maxAbs = a;
    }
  }
  return maxAbs > 0 ? 20 * Math.log10(maxAbs) : -Infinity;
}

/* ---------------- 전체 측정 ---------------- */

/**
 * @param {Float32Array[]} channels
 * @param {number} sampleRate
 * @param {{scratch?:Float32Array, skipTruePeak?:boolean}} opts
 */
export function analyze(channels, sampleRate, opts = {}) {
  const { integrated, lra } = measureLoudness(channels, sampleRate, opts.scratch);
  return {
    lufs: integrated,
    lra,
    samplePeak: samplePeakDb(channels),
    truePeak: opts.skipTruePeak ? null : truePeakDb(channels),
  };
}

/* ---------------- DC 오프셋 ---------------- */

export function dcOffset(channels) {
  const out = [];
  for (const ch of channels) {
    let sum = 0;
    for (let i = 0; i < ch.length; i++) sum += ch[i];
    out.push(sum / (ch.length || 1));
  }
  return out;
}

/** DC 성분을 채널별로 제거(제자리) */
export function removeDc(channels, offset) {
  for (let c = 0; c < channels.length; c++) {
    const o = offset[c] || 0;
    if (!o) continue;
    const ch = channels[c];
    for (let i = 0; i < ch.length; i++) ch[i] -= o;
  }
}
