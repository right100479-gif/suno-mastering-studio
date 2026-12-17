/**
 * biquad.js — 필터 계수 설계와 주파수 응답 (EQ 곡선 표시용)
 *
 * Web Audio API 의 BiquadFilterNode 는 Audio EQ Cookbook(RBJ) 계수를 쓰므로,
 * 같은 식으로 계산하면 화면에 그리는 곡선이 실제 처리 결과와 일치한다.
 */

/** 계수 묶음 {b0,b1,b2,a1,a2} (a0 = 1 로 정규화) */
export function peaking(fs, f0, Q, gainDb) {
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * f0) / fs;
  const alpha = Math.sin(w0) / (2 * Q);
  const cosw = Math.cos(w0);
  const a0 = 1 + alpha / A;
  return {
    b0: (1 + alpha * A) / a0,
    b1: (-2 * cosw) / a0,
    b2: (1 - alpha * A) / a0,
    a1: (-2 * cosw) / a0,
    a2: (1 - alpha / A) / a0,
  };
}

export function lowShelf(fs, f0, gainDb, S = 1) {
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * f0) / fs;
  const cosw = Math.cos(w0);
  const alpha = (Math.sin(w0) / 2) * Math.sqrt((A + 1 / A) * (1 / S - 1) + 2);
  const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
  const a0 = A + 1 + (A - 1) * cosw + twoSqrtAAlpha;
  return {
    b0: (A * (A + 1 - (A - 1) * cosw + twoSqrtAAlpha)) / a0,
    b1: (2 * A * (A - 1 - (A + 1) * cosw)) / a0,
    b2: (A * (A + 1 - (A - 1) * cosw - twoSqrtAAlpha)) / a0,
    a1: (-2 * (A - 1 + (A + 1) * cosw)) / a0,
    a2: (A + 1 + (A - 1) * cosw - twoSqrtAAlpha) / a0,
  };
}

export function highShelf(fs, f0, gainDb, S = 1) {
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * f0) / fs;
  const cosw = Math.cos(w0);
  const alpha = (Math.sin(w0) / 2) * Math.sqrt((A + 1 / A) * (1 / S - 1) + 2);
  const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
  const a0 = A + 1 - (A - 1) * cosw + twoSqrtAAlpha;
  return {
    b0: (A * (A + 1 + (A - 1) * cosw + twoSqrtAAlpha)) / a0,
    b1: (-2 * A * (A - 1 + (A + 1) * cosw)) / a0,
    b2: (A * (A + 1 + (A - 1) * cosw - twoSqrtAAlpha)) / a0,
    a1: (2 * (A - 1 - (A + 1) * cosw)) / a0,
    a2: (A + 1 - (A - 1) * cosw - twoSqrtAAlpha) / a0,
  };
}

export function highPass(fs, f0, Q) {
  const w0 = (2 * Math.PI * f0) / fs;
  const cosw = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Q);
  const a0 = 1 + alpha;
  return {
    b0: (1 + cosw) / 2 / a0,
    b1: (-(1 + cosw)) / a0,
    b2: (1 + cosw) / 2 / a0,
    a1: (-2 * cosw) / a0,
    a2: (1 - alpha) / a0,
  };
}

/** 복소 주파수 응답 크기(dB) — z = e^{jw} */
export function magnitudeDb(c, fs, f) {
  const w = (2 * Math.PI * f) / fs;
  const cw = Math.cos(w), sw = Math.sin(w);
  const cw2 = Math.cos(2 * w), sw2 = Math.sin(2 * w);
  const nr = c.b0 + c.b1 * cw + c.b2 * cw2;
  const ni = -(c.b1 * sw + c.b2 * sw2);
  const dr = 1 + c.a1 * cw + c.a2 * cw2;
  const di = -(c.a1 * sw + c.a2 * sw2);
  const num = Math.sqrt(nr * nr + ni * ni);
  const den = Math.sqrt(dr * dr + di * di) || 1e-12;
  return 20 * Math.log10(num / den);
}

/**
 * 마스터링 체인의 정적 EQ 부분 응답(합성 dB).
 * 컴프레서·리미터처럼 레벨에 따라 달라지는 처리는 제외한다.
 */
export function chainResponse(params, fs, freqs) {
  const filters = [];
  if (params.lowcut) filters.push(highPass(fs, 30, 0.7071067811865476));
  if (params.deHarsh > 0.01) filters.push(peaking(fs, 4400, 0.9, -params.deHarsh));
  if (params.deEss > 0.01) filters.push(peaking(fs, 9000, 1.1, -params.deEss));
  if (params.low110 > 0.01) filters.push(lowShelf(fs, 110, -params.low110, 0.9));
  if (params.cutMud > 0.01) filters.push(peaking(fs, 250, 1.1, -params.cutMud));
  if (Math.abs(params.eq80) > 0.01) filters.push(lowShelf(fs, 80, params.eq80, 1));
  if (Math.abs(params.eq250) > 0.01) filters.push(peaking(fs, 250, 1.2, params.eq250));
  if (Math.abs(params.eq1k) > 0.01) filters.push(peaking(fs, 1000, 1.0, params.eq1k));
  if (Math.abs(params.eq4k) > 0.01) filters.push(peaking(fs, 4000, 1.0, params.eq4k));
  if (Math.abs(params.eq12k) > 0.01) filters.push(highShelf(fs, 12000, params.eq12k, 1));

  return freqs.map((f) => filters.reduce((sum, c) => sum + magnitudeDb(c, fs, f), 0));
}
