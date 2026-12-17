/**
 * ui.js — 캔버스 그리기 (파형 · 스펙트럼 · EQ 곡선) 와 숫자 포맷
 */

import { chainResponse } from './biquad.js';

export const fmt = (v, d = 1) => {
  if (v == null || !Number.isFinite(v)) return '−∞';
  const s = v.toFixed(d);
  return s.replace('-', '−');
};

export const fmtTime = (sec) => {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
};

/* ---------------- 파형 ---------------- */

/** 채널들을 columns 개 구간의 (min,max) 쌍으로 요약 */
export function computePeaks(channels, columns = 3000) {
  const n = channels[0].length;
  const cols = Math.max(1, Math.min(columns, n));
  const peaks = new Float32Array(cols * 2);
  const step = n / cols;
  const nch = channels.length;
  for (let c = 0; c < cols; c++) {
    const s0 = Math.floor(c * step);
    const s1 = Math.max(s0 + 1, Math.min(n, Math.floor((c + 1) * step)));
    let mn = 0, mx = 0;
    for (let ch = 0; ch < nch; ch++) {
      const d = channels[ch];
      for (let i = s0; i < s1; i++) {
        const v = d[i];
        if (v < mn) mn = v;
        else if (v > mx) mx = v;
      }
    }
    peaks[c * 2] = mn;
    peaks[c * 2 + 1] = mx;
  }
  return peaks;
}

function drawPeaks(g, peaks, w, h, color, alpha) {
  if (!peaks) return;
  const cols = peaks.length / 2;
  const mid = h / 2;
  const amp = h / 2 - 5;
  g.globalAlpha = alpha;
  g.fillStyle = color;
  for (let x = 0; x < w; x++) {
    const c = Math.min(cols - 1, Math.floor((x / w) * cols));
    const mn = peaks[c * 2];
    const mx = peaks[c * 2 + 1];
    const y0 = mid - mx * amp;
    const y1 = mid - mn * amp;
    g.fillRect(x, y0, 1, Math.max(1, y1 - y0));
  }
  g.globalAlpha = 1;
}

export function drawWave(canvas, { peaks, peaksBg, position, duration, active }) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth || canvas.parentElement.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);

  const mid = h / 2;

  // 눈금
  g.strokeStyle = 'rgba(255,255,255,.045)';
  g.lineWidth = 1;
  for (let i = 1; i < 4; i++) {
    const y = (h / 4) * i;
    g.beginPath(); g.moveTo(0, y + 0.5); g.lineTo(w, y + 0.5); g.stroke();
  }
  // 시간 눈금 (1초 간격이 너무 촘촘하면 늘린다)
  if (duration > 0) {
    const targets = [0.5, 1, 2, 5, 10, 15, 30, 60, 120];
    let stepS = targets[targets.length - 1];
    for (const t of targets) if (w / (duration / t) > 60) { stepS = t; break; }
    g.strokeStyle = 'rgba(255,255,255,.05)';
    for (let t = stepS; t < duration; t += stepS) {
      const x = Math.round((t / duration) * w) + 0.5;
      g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke();
    }
  }

  // 기준선
  g.strokeStyle = 'rgba(255,255,255,.1)';
  g.beginPath(); g.moveTo(0, mid + 0.5); g.lineTo(w, mid + 0.5); g.stroke();

  const activeColor = active === 'original' ? '#ffb454' : '#31e0b6';
  const activePeaks = active === 'original' ? peaks : peaksBg;
  const bgPeaks = active === 'original' ? peaksBg : peaks;
  const bgColor = active === 'original' ? '#31e0b6' : '#ffb454';

  drawPeaks(g, bgPeaks, w, h, bgColor, 0.16);
  drawPeaks(g, activePeaks, w, h, activeColor, 0.9);

  // 재생 위치
  if (duration > 0) {
    const x = Math.max(0, Math.min(w, (position / duration) * w));
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, 'rgba(255,255,255,.14)');
    grad.addColorStop(1, 'rgba(255,255,255,.02)');
    g.fillStyle = grad;
    g.fillRect(0, 0, x, h);
    g.strokeStyle = '#ffffff';
    g.lineWidth = 1.4;
    g.beginPath(); g.moveTo(x + 0.5, 0); g.lineTo(x + 0.5, h); g.stroke();
    g.fillStyle = '#fff';
    g.beginPath();
    g.moveTo(x - 4, 0); g.lineTo(x + 4, 0); g.lineTo(x, 5);
    g.closePath(); g.fill();
  }
}

/* ---------------- 스펙트럼 ---------------- */

export function drawSpectrum(canvas, data, sampleRate) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);

  const nyq = sampleRate / 2;
  const bins = data.length;
  const fMin = 20, fMax = Math.min(20000, nyq);
  const logMin = Math.log10(fMin), logMax = Math.log10(fMax);

  // 격자
  g.strokeStyle = 'rgba(255,255,255,.05)';
  g.fillStyle = 'rgba(255,255,255,.22)';
  g.font = '9px ui-monospace,monospace';
  g.textAlign = 'center';
  for (const f of [100, 1000, 10000]) {
    const x = ((Math.log10(f) - logMin) / (logMax - logMin)) * w;
    g.beginPath(); g.moveTo(Math.round(x) + 0.5, 0); g.lineTo(Math.round(x) + 0.5, h - 10); g.stroke();
    g.fillText(f >= 1000 ? `${f / 1000}k` : `${f}`, x, h - 2);
  }

  const pts = [];
  for (let x = 0; x <= w; x++) {
    const f = Math.pow(10, logMin + (x / w) * (logMax - logMin));
    const bin = (f / nyq) * (bins - 1);
    const i0 = Math.floor(bin);
    const frac = bin - i0;
    const v = (data[i0] || 0) * (1 - frac) + (data[Math.min(i0 + 1, bins - 1)] || 0) * frac;
    const mag = v / 255;
    const y = h - 12 - Math.pow(mag, 1.35) * (h - 20);
    pts.push([x, Math.max(2, y)]);
  }

  // 채우기
  const fill = g.createLinearGradient(0, 0, 0, h);
  fill.addColorStop(0, 'rgba(49,224,182,.42)');
  fill.addColorStop(1, 'rgba(49,224,182,.02)');
  g.beginPath();
  g.moveTo(0, h - 12);
  for (const [x, y] of pts) g.lineTo(x, y);
  g.lineTo(w, h - 12);
  g.closePath();
  g.fillStyle = fill;
  g.fill();

  // 선
  g.beginPath();
  pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.strokeStyle = '#5ff0cd';
  g.lineWidth = 1.4;
  g.stroke();
}

/* ---------------- EQ 곡선 ---------------- */

export function drawEqCurve(canvas, params, sampleRate = 48000) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);

  const fMin = 20, fMax = 20000;
  const logMin = Math.log10(fMin), logMax = Math.log10(fMax);
  const range = 15; // ±15 dB
  const yFor = (db) => h / 2 - (db / range) * (h / 2 - 6);

  const steps = Math.max(64, Math.floor(w));
  const freqs = [];
  for (let i = 0; i <= steps; i++) {
    freqs.push(Math.pow(10, logMin + (i / steps) * (logMax - logMin)));
  }
  const resp = chainResponse(params, sampleRate, freqs);

  // 0dB 선
  g.strokeStyle = 'rgba(255,255,255,.18)';
  g.beginPath(); g.moveTo(0, Math.round(yFor(0)) + 0.5); g.lineTo(w, Math.round(yFor(0)) + 0.5); g.stroke();
  // dB 눈금
  g.strokeStyle = 'rgba(255,255,255,.05)';
  for (const db of [-12, -6, 6, 12]) {
    g.beginPath(); g.moveTo(0, Math.round(yFor(db)) + 0.5); g.lineTo(w, Math.round(yFor(db)) + 0.5); g.stroke();
  }
  // 격자
  g.strokeStyle = 'rgba(255,255,255,.045)';
  for (const f of [100, 1000, 10000]) {
    const x = ((Math.log10(f) - logMin) / (logMax - logMin)) * w;
    g.beginPath(); g.moveTo(Math.round(x) + 0.5, 0); g.lineTo(Math.round(x) + 0.5, h); g.stroke();
  }

  g.beginPath();
  for (let i = 0; i < resp.length; i++) {
    const x = (i / (resp.length - 1)) * w;
    const y = yFor(Math.max(-range, Math.min(range, resp[i])));
    i ? g.lineTo(x, y) : g.moveTo(x, y);
  }
  g.strokeStyle = '#6aa9ff';
  g.lineWidth = 1.9;
  g.stroke();

  g.lineTo(w, yFor(0));
  g.lineTo(0, yFor(0));
  g.closePath();
  g.fillStyle = 'rgba(106,169,255,.12)';
  g.fill();
}
