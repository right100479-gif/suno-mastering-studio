/**
 * app.js — Suno Mastering Studio
 * 화면 조립, 파일 처리, 미리듣기(A/B), 내보내기를 담당한다.
 */

import { analyze, dcOffset, removeDc } from './loudness.js';
import { renderMaster } from './master.js';
import { encodeWav, wavFileName } from './wav.js';
import { PRESETS, BASE_PARAMS } from './presets.js';
import { computePeaks, drawWave, drawSpectrum, drawEqCurve, fmt, fmtTime } from './ui.js';
import { probeSampleRate } from './probe.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));

/* ================= 상태 ================= */

const state = {
  fileName: '',
  original: null,
  origChannels: null,
  peaksOrig: null,
  metricsOrig: null,
  dc: [0, 0],
  dcRemoved: false,
  master: null,
  masterBuffer: null,
  peaksMaster: null,
  params: { ...BASE_PARAMS },
  presetId: 'streaming',
  ab: 'master',
  levelMatch: true,
  rendering: false,
  token: 0,
  loaded: false,
};

/* ================= 오디오 ================= */

let audioCtx = null;
let analyser = null;
let analyserL = null;
let analyserR = null;
let splitter = null;
let outGain = null;
let source = null;

const play = { playing: false, startedAt: 0, offset: 0, duration: 0 };
const ptimeBuf = new Float32Array(1024);
const freqBuf = new Uint8Array(1024);
const hold = { L: 0, R: 0 };

function ensureCtx() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AC();
  }
  return audioCtx;
}

function ensureGraph() {
  const ctx = ensureCtx();
  if (analyser) return;

  // 분석 노드는 소리를 내지 않으면서(게인 0) 반드시 렌더되도록 종단에 연결한다.
  const sink = ctx.createGain();
  sink.gain.value = 0;
  sink.connect(ctx.destination);

  analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  analyser.smoothingTimeConstant = 0.8;
  analyser.connect(sink);

  analyserL = ctx.createAnalyser();
  analyserL.fftSize = 1024;
  analyserL.connect(sink);

  analyserR = ctx.createAnalyser();
  analyserR.fftSize = 1024;
  analyserR.connect(sink);

  splitter = ctx.createChannelSplitter(2);
  splitter.connect(analyserL, 0);
  splitter.connect(analyserR, 1);

  outGain = ctx.createGain();
  outGain.connect(ctx.destination);
}

/* ================= 유틸 ================= */

function toast(msg, isError = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.toggle('err', isError);
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), isError ? 5200 : 3200);
}

function setStatus(show, text = '') {
  const el = $('#renderStatus');
  el.hidden = !show;
  if (text) $('#renderStatusText').textContent = text;
}

function showOverlay(show, text = '', pct = 0) {
  const el = $('#overlay');
  el.hidden = !show;
  if (text) $('#overlayText').textContent = text;
  $('#overlayBar').style.width = `${pct}%`;
}

const tick = () => new Promise((r) => setTimeout(r, 16));

/* ================= 컨트롤 정의 ================= */

const SECTIONS = [
  {
    title: '입력 · 로우컷',
    items: [
      { k: 'inputGain', label: '입력 게인', min: -12, max: 12, step: 0.1, unit: 'dB', d: 1 },
      { k: 'lowcut', label: '30Hz 로우컷', hint: '초저역 럼블 정리 (Clean Low End)', type: 'toggle' },
    ],
  },
  {
    title: 'AI 보이스 · 톤 정리',
    items: [
      { k: 'cutMud', label: '250Hz 멍함 제거', min: 0, max: 6, step: 0.1, unit: 'dB', d: 1, neg: true },
      { k: 'deHarsh', label: '날카로움 억제', hint: '3.8–5.2kHz 시머 (De-harsh)', min: 0, max: 6, step: 0.1, unit: 'dB', d: 1, neg: true },
      { k: 'deEss', label: '치찰음 억제', hint: '9kHz (De-ess)', min: 0, max: 6, step: 0.1, unit: 'dB', d: 1, neg: true },
      { k: 'low110', label: '저역 뭉침 정리', hint: '110Hz 저셸프 (Suno Fix)', min: 0, max: 6, step: 0.1, unit: 'dB', d: 1, neg: true },
    ],
  },
  {
    title: '5밴드 파라메트릭 EQ',
    items: [
      { k: 'eq80', label: '80 Hz · 저역', min: -12, max: 12, step: 0.1, unit: 'dB', d: 1 },
      { k: 'eq250', label: '250 Hz · 멍함', min: -12, max: 12, step: 0.1, unit: 'dB', d: 1 },
      { k: 'eq1k', label: '1 kHz · 중심', min: -12, max: 12, step: 0.1, unit: 'dB', d: 1 },
      { k: 'eq4k', label: '4 kHz · 존재감', min: -12, max: 12, step: 0.1, unit: 'dB', d: 1 },
      { k: 'eq12k', label: '12 kHz · 공기감', min: -12, max: 12, step: 0.1, unit: 'dB', d: 1 },
    ],
  },
  {
    title: '다이내믹스',
    items: [
      { k: 'compOn', label: '글루 컴프레서', hint: 'Suno 과압축 방지용 순한 세팅', type: 'toggle' },
      { k: 'compAmount', label: '컴프레션 강도', min: 0, max: 100, step: 1, unit: '%', d: 0 },
    ],
  },
  {
    title: '스테레오',
    items: [
      { k: 'width', label: '스테레오 폭', min: 0, max: 180, step: 1, unit: '%', d: 0 },
      { k: 'monoBass', label: '모노 베이스', hint: '200Hz 이하를 한가운데로', type: 'toggle' },
    ],
  },
  {
    title: '리미터 · 출력',
    items: [
      { k: 'softClip', label: '소프트 클리퍼', type: 'toggle' },
      { k: 'ceiling', label: '트루피크 상한', min: -3, max: -0.1, step: 0.1, unit: 'dBTP', d: 1 },
      { k: 'normalize', label: '타겟 자동 노멀라이즈', type: 'toggle' },
      { k: 'targetLufs', label: '타겟 라우드니스', min: -18, max: -9, step: 0.1, unit: 'LUFS', d: 1 },
    ],
  },
];

let controlEls = new Map();

function buildControls() {
  const root = $('#controls');
  root.innerHTML = '';
  controlEls = new Map();

  for (const sec of SECTIONS) {
    const group = document.createElement('div');
    group.className = 'group';

    const head = document.createElement('div');
    head.className = 'group-head';
    head.innerHTML = `<span class="group-title">${sec.title}</span>`;
    group.appendChild(head);

    for (const it of sec.items) {
      if (it.type === 'toggle') {
        const row = document.createElement('div');
        row.className = 'ctl-row';
        const id = `tg_${it.k}`;
        row.innerHTML = `
          <label for="${id}">${it.label}${it.hint ? `<span class="ctl-hint" style="display:block">${it.hint}</span>` : ''}</label>
          <label class="switch"><input type="checkbox" id="${id}"><span></span></label>`;
        const input = row.querySelector('input');
        input.addEventListener('change', () => {
          state.params[it.k] = input.checked;
          state.presetId = null;
          markPresets();
          scheduleRender();
        });
        controlEls.set(it.k, { kind: 'toggle', input });
        group.appendChild(row);
      } else {
        const wrap = document.createElement('div');
        wrap.className = 'ctl';
        const id = `rg_${it.k}`;
        const hint = it.hint ? `<span class="ctl-hint" style="display:block">${it.hint}</span>` : '';
        wrap.innerHTML = `
          <label for="${id}">${it.label}${hint}</label>
          <span class="val" id="v_${it.k}"></span>
          <input type="range" id="${id}" min="${it.min}" max="${it.max}" step="${it.step}">`;
        const input = wrap.querySelector('input');
        const valEl = wrap.querySelector('.val');
        const setPct = () => {
          const pct = ((input.value - it.min) / (it.max - it.min)) * 100;
          input.style.setProperty('--pct', `${pct}%`);
        };
        input.addEventListener('input', () => {
          const v = parseFloat(input.value);
          state.params[it.k] = v;
          valEl.textContent = fmtVal(it, v);
          setPct();
          if (['eq80', 'eq250', 'eq1k', 'eq4k', 'eq12k', 'deHarsh', 'deEss', 'low110', 'cutMud', 'lowcut'].includes(it.k)) {
            drawEqCurve($('#eqCurve'), state.params, state.params.sampleRate);
          }
          state.presetId = null;
          markPresets();
          scheduleRender();
        });
        controlEls.set(it.k, { kind: 'range', input, valEl, setPct, spec: it });
        group.appendChild(wrap);
      }
    }
    root.appendChild(group);
  }
  syncControls();
}

function fmtVal(it, v) {
  const s = Number(v).toFixed(it.d).replace('-', '−');
  return `${it.neg && v > 0 ? '−' : ''}${s} ${it.unit}`;
}

function syncControls() {
  for (const [k, el] of controlEls) {
    const v = state.params[k];
    if (el.kind === 'toggle') {
      el.input.checked = !!v;
    } else {
      el.input.value = v;
      el.valEl.textContent = fmtVal(el.spec, v);
      el.setPct();
    }
  }
  drawEqCurve($('#eqCurve'), state.params, state.params.sampleRate);
  $('#sampleRate').value = String(state.params.sampleRate);
  $('#bitDepth').value = String(state.params.bitDepth);
  $('#targetBadge').textContent = `목표 ${fmt(state.params.targetLufs, 1)} LUFS / ${fmt(state.params.ceiling, 1)} dBTP`;
}

/* ================= 프리셋 ================= */

function buildPresets() {
  const root = $('#presets');
  root.innerHTML = '';
  for (const p of PRESETS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'preset';
    btn.dataset.id = p.id;
    btn.innerHTML = `
      <div class="preset-top">
        <span class="preset-name">${p.name}</span>
        ${p.badge ? `<span class="preset-badge">${p.badge}</span>` : ''}
      </div>
      <span class="preset-spec">${p.spec}</span>
      <span class="preset-desc">${p.desc}</span>`;
    btn.addEventListener('click', () => applyPreset(p.id));
    root.appendChild(btn);
  }
  markPresets();
}

function markPresets() {
  $$('.preset').forEach((b) => b.classList.toggle('is-active', b.dataset.id === state.presetId));
}

function applyPreset(id) {
  const p = PRESETS.find((x) => x.id === id);
  if (!p) return;
  state.params = { ...BASE_PARAMS, ...p.params };
  state.presetId = id;
  syncControls();
  markPresets();
  if (state.loaded) scheduleRender(60);
}

/* ================= 파일 ================= */

async function handleFile(file) {
  if (!file) return;
  if (state.rendering) {
    toast('아직 처리 중입니다. 잠시 후 다시 시도해 주세요.', true);
    return;
  }
  stopPlayback(true);
  resetResult();
  showOverlay(true, '음원을 읽는 중…', 12);
  await tick();

  try {
    const ctx = ensureCtx();
    const arr = await file.arrayBuffer();
    showOverlay(true, '디코딩 중…', 26);
    await tick();

    let buf;
    try {
      // 원본 샘플레이트를 유지한 채로 디코딩한다 (AudioContext 기본값으로 리샘플되는 것을 막음)
      const native = probeSampleRate(arr);
      const rate = native && native >= 8000 && native <= 192000 ? native : ctx.sampleRate;
      const decCtx = new OfflineAudioContext(1, 1, rate);
      buf = await decCtx.decodeAudioData(arr);
    } catch (e) {
      throw new Error('이 파일의 오디오를 읽을 수 없습니다. MP3 · WAV · FLAC · M4A · OGG 파일을 사용해 주세요.');
    }

    if (buf.duration > 900) {
      toast('15분이 넘는 파일입니다. 처리에 시간이 걸릴 수 있습니다.');
    }

    state.fileName = file.name;
    state.original = buf;
    state.master = null;
    state.masterBuffer = null;
    state.peaksMaster = null;

    // 채널 꺼내기
    const chs = [];
    for (let c = 0; c < buf.numberOfChannels; c++) chs.push(buf.getChannelData(c));
    state.origChannels = chs;

    // DC 오프셋 탐지 · 제거
    const dc = dcOffset(chs);
    const dcMax = Math.max(...dc.map(Math.abs));
    state.dc = dc;
    state.dcRemoved = dcMax > 0.0004; // 약 -68 dBFS 이상이면 제거
    if (state.dcRemoved) removeDc(chs, dc);

    // 파일 정보 표시
    renderFileInfo(buf, file);

    showOverlay(true, '라우드니스 · 트루피크 측정 중…', 45);
    await tick();

    state.metricsOrig = analyze(chs, buf.sampleRate);
    state.peaksOrig = computePeaks(chs);

    state.loaded = true;
    $('#playBtn').disabled = false;
    $('#waveEmpty').hidden = true;

    showOverlay(true, '마스터 렌더링 중…', 62);
    await tick();

    play.duration = buf.duration;
    play.offset = 0;
    updateMetrics();
    updateTime();

    showOverlay(false);
    await doRender(true);
  } catch (e) {
    showOverlay(false);
    console.error(e);
    toast(e.message || '파일을 불러오지 못했습니다.', true);
  }
}

function resetResult() {
  state.master = null;
  state.masterBuffer = null;
  state.peaksMaster = null;
  state.metricsOrig = null;
  state.loaded = false;
  play.offset = 0;
  play.duration = 0;
  $('#exportBtn').disabled = true;
  $('#playBtn').disabled = true;
  $('#exportNote').textContent = '마스터가 완성되면 내보낼 수 있습니다.';
  $('#fileStrip').hidden = true;
  $('#waveEmpty').hidden = false;
  const w = $('#wave');
  const g = w.getContext('2d');
  g.clearRect(0, 0, w.width, w.height);
  updateMetrics();
  updateTime();
}

function dcDbValue() {
  const vals = state.dc.map((v) => Math.abs(v || 0));
  return 20 * Math.log10(Math.max(...vals, 1e-9));
}

function renderFileInfo(buf, file) {
  $('#fileName').textContent = file.name;
  $('#fileStrip').hidden = false;

  const tags = [];
  tags.push(`<span class="tag">${(file.size / 1048576).toFixed(1)} MB</span>`);
  tags.push(`<span class="tag">${buf.numberOfChannels === 1 ? '모노' : '스테레오'}</span>`);
  tags.push(`<span class="tag">${(buf.sampleRate / 1000).toFixed(1)} kHz</span>`);
  tags.push(`<span class="tag">${buf.sampleRate === 44100 ? '44.1k' : (buf.sampleRate / 1000).toFixed(0) + 'k'} · ${fmtTime(buf.duration)}</span>`);

  if (state.dcRemoved) {
    const db = dcDbValue();
    tags.push(`<span class="tag tag-warn">DC 제거됨 ${fmt(db, 1)} dBFS</span>`);
  } else {
    tags.push(`<span class="tag tag-ok">DC 없음</span>`);
  }
  $('#fileTags').innerHTML = tags.join('');
}

/* ================= 렌더 ================= */

let renderTimer = null;
function scheduleRender(delay = 340) {
  clearTimeout(renderTimer);
  if (!state.loaded) return;
  renderTimer = setTimeout(() => doRender(false), delay);
}

async function doRender(isInitial) {
  if (!state.original) return;
  const token = ++state.token;
  state.rendering = true;
  const wasPlaying = play.playing;
  const resumeAt = currentPosition();

  setStatus(true, '처리 중…');
  const t0 = performance.now();

  try {
    const res = await renderMaster(state.original, state.params, (pct, label) => {
      if (token === state.token) setStatus(true, `${label}… ${pct}%`);
    });
    if (token !== state.token) return;

    // 재생용 AudioBuffer 로 옮기고 중간 배열은 버린다 (메모리 절약)
    const ctx = ensureCtx();
    const buf = ctx.createBuffer(2, res.length, res.sampleRate);
    buf.copyToChannel(res.channels[0], 0);
    buf.copyToChannel(res.channels[1], 1);
    const masterChannels = [buf.getChannelData(0), buf.getChannelData(1)];
    res.channels = null;
    state.master = res;
    state.masterBuffer = buf;

    setStatus(true, '파형 준비…');
    await tick();
    state.peaksMaster = computePeaks(masterChannels);
    if (token !== state.token) return;

    updateMetrics();

    const ms = Math.round(performance.now() - t0);
    setStatus(false);
    $('#exportBtn').disabled = false;
    $('#exportNote').textContent = `${wavFileName(state.fileName, res.sampleRate, state.params.bitDepth)} · 약 ${(res.length * 2 * (state.params.bitDepth / 8) / 1048576).toFixed(1)} MB`;

    if (wasPlaying) startPlayback(Math.min(resumeAt, play.duration));
    else if (state.ab === 'master') updateTime();

    if (isInitial) toast(`마스터 준비 완료 · ${fmt(res.metrics.lufs, 1)} LUFS / ${fmt(res.metrics.truePeak, 1)} dBTP`);
    else if (ms > 1200) toast(`재처리 완료 (${(ms / 1000).toFixed(1)}초)`);
  } catch (e) {
    if (token === state.token) {
      setStatus(false);
      console.error(e);
      toast('처리 중 오류가 발생했습니다: ' + (e.message || e), true);
    }
  } finally {
    if (token === state.token) state.rendering = false;
  }
}

/* ================= 측정값 표시 ================= */

function updateMetrics() {
  const o = state.metricsOrig;
  const m = state.master ? state.master.metrics : null;

  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };

  set('m-lufs-o', o ? fmt(o.lufs, 1) : '—');
  set('m-tp-o', o ? fmt(o.truePeak, 1) : '—');
  set('m-sp-o', o ? fmt(o.samplePeak, 1) : '—');
  set('m-lra-o', o ? fmt(o.lra, 1) : '—');

  const dcDb = dcDbValue();
  set('m-dc-o', state.loaded ? (state.dcRemoved ? `${fmt(dcDb, 1)}` : '0.0') : '—');
  set('m-dc-m', state.loaded ? '제거됨' : '—');
  set('m-dc-d', '');

  set('m-lufs-m', m ? fmt(m.lufs, 1) : '—');
  set('m-tp-m', m ? fmt(m.truePeak, 1) : '—');
  set('m-sp-m', m ? fmt(m.samplePeak, 1) : '—');
  set('m-lra-m', m ? fmt(m.lra, 1) : '—');

  const diff = (a, b, digits = 1, suffix = '') => {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return '—';
    const d = b - a;
    const el = d > 0.05 ? '↑' : d < -0.05 ? '↓' : '=';
    return `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(digits)}${suffix} ${el}`;
  };
  if (o && m) {
    set('m-lufs-d', diff(o.lufs, m.lufs, 1));
    set('m-tp-d', diff(o.truePeak, m.truePeak, 1));
    set('m-sp-d', diff(o.samplePeak, m.samplePeak, 1));
    set('m-lra-d', diff(o.lra, m.lra, 1));
    document.getElementById('m-lufs-d').className = 'm-diff ' + (m.lufs >= o.lufs ? 'diff-up' : 'diff-down');
    document.getElementById('m-tp-d').className = 'm-diff ' + (m.truePeak >= o.truePeak ? 'diff-up' : 'diff-down');
  } else {
    ['m-lufs-d', 'm-tp-d', 'm-sp-d', 'm-lra-d'].forEach((id) => set(id, '—'));
  }

  $('#targetBadge').textContent = `목표 ${fmt(state.params.targetLufs, 1)} LUFS / ${fmt(state.params.ceiling, 1)} dBTP`;

  const foot = $('#metricsFoot');
  if (state.loaded && m) {
    const parts = [];
    if (Math.abs(m.lufs - state.params.targetLufs) <= 0.2) parts.push(`<b>타겟 도달</b> — ${fmt(m.lufs, 1)} LUFS`);
    else parts.push(`타겟 대비 <b>${fmt(m.lufs - state.params.targetLufs, 1)} LU</b>`);
    if (m.truePeak <= state.params.ceiling + 0.05) parts.push(`트루피크 상한 준수 (${fmt(m.truePeak, 1)} dBTP)`);
    else parts.push(`<b>트루피크 초과</b> (${fmt(m.truePeak, 1)} dBTP)`);
    if (state.master.limiterDb < -0.1) parts.push(`리미터 최대 ${fmt(state.master.limiterDb, 1)} dB 감쇠`);
    if (state.dcRemoved) parts.push('DC 오프셋 자동 제거');
    foot.innerHTML = parts.join(' · ');
  } else {
    foot.textContent = '음원을 불러오면 원본과 마스터를 나란히 비교합니다.';
  }

  $('#liveLufs').textContent = m ? fmt(m.lufs, 1) : '—';
  updateTime();
}

/* ================= 재생 ================= */

function currentBuffer() {
  if (state.ab === 'original') return state.original;
  return state.masterBuffer;
}

function currentSampleRate() {
  return state.ab === 'original' ? (state.original?.sampleRate || 48000) : (state.master?.sampleRate || 48000);
}

function levelGain(which) {
  if (!state.levelMatch) return 1;
  const m = which === 'original' ? state.metricsOrig : (state.master ? state.master.metrics : null);
  if (!m || !Number.isFinite(m.lufs)) return 1;
  const db = Math.max(-30, Math.min(15, state.params.targetLufs - m.lufs));
  return Math.pow(10, db / 20);
}

function volGain() {
  const v = parseFloat($('#volume').value);
  return Math.pow(10, v / 20);
}

function applyGain() {
  if (!outGain) return;
  const g = levelGain(state.ab) * volGain();
  const t = audioCtx.currentTime;
  outGain.gain.cancelScheduledValues(t);
  outGain.gain.setTargetAtTime(g, t, 0.02);
}

function currentPosition() {
  if (!play.playing) return play.offset;
  return Math.min(play.duration, audioCtx.currentTime - play.startedAt + play.offset);
}

function startPlayback(at = null) {
  const ctx = ensureCtx();
  ensureGraph();
  if (ctx.state === 'suspended') ctx.resume();

  const buf = currentBuffer();
  if (!buf) return;

  stopSource();
  const pos = at == null ? play.offset : at;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(outGain);
  src.connect(analyser);
  src.connect(splitter);

  src.onended = () => {
    if (source === src && play.playing) {
      const end = currentPosition();
      if (end >= play.duration - 0.02) {
        stopPlayback(true);
        play.offset = 0;
        updateTime();
      }
    }
  };

  const safePos = Math.max(0, Math.min(pos, Math.max(0, buf.duration - 0.02)));
  src.start(0, safePos);
  source = src;
  play.playing = true;
  play.startedAt = ctx.currentTime;
  play.offset = safePos;
  applyGain();
  updatePlayIcon();
}

function stopSource() {
  if (source) {
    try { source.onended = null; source.stop(); } catch (e) { /* already stopped */ }
    try { source.disconnect(); } catch (e) { /* noop */ }
    source = null;
  }
}

function stopPlayback(reset = false) {
  if (play.playing) play.offset = currentPosition();
  play.playing = false;
  stopSource();
  updatePlayIcon();
  if (reset) play.offset = 0;
}

function togglePlay() {
  if (!state.loaded) return;
  if (play.playing) {
    stopPlayback();
  } else {
    if (!currentBuffer()) return;
    if (play.offset >= play.duration - 0.02) play.offset = 0;
    startPlayback(play.offset);
  }
}

function updatePlayIcon() {
  const p = document.getElementById('playIcon');
  if (!p) return;
  p.setAttribute('d', play.playing ? 'M7.5 5h3v14h-3zM13.5 5h3v14h-3z' : 'M8 5.5v13l11-6.5z');
  $('#playBtn').setAttribute('aria-label', play.playing ? '일시정지' : '재생');
}

function updateTime() {
  const pos = play.playing ? currentPosition() : play.offset;
  $('#tCur').textContent = fmtTime(pos);
  const dur = state.master ? state.master.length / state.master.sampleRate : (state.original ? state.original.duration : 0);
  $('#tTot').textContent = fmtTime(dur);
  play.duration = dur;
}

/* ================= 내보내기 ================= */

async function doExport() {
  if (!state.master) {
    toast('먼저 마스터를 만들어 주세요.', true);
    return;
  }
  const btn = $('#exportBtn');
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'WAV 인코딩 중…';
  await tick();

  try {
    const bit = parseInt($('#bitDepth').value, 10);
    // 샘플레이트를 바꿨다면 그 규격으로 다시 렌더해야 한다.
    if (state.master.sampleRate !== parseInt($('#sampleRate').value, 10)) {
      toast('샘플레이트가 바뀌어 다시 처리합니다…');
      await doRender(false);
    }
    const blob = encodeWav(
      [state.masterBuffer.getChannelData(0), state.masterBuffer.getChannelData(1)],
      state.master.sampleRate, bit);
    const name = wavFileName(state.fileName, state.master.sampleRate, bit);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    toast(`저장했습니다 · ${name}`);
  } catch (e) {
    console.error(e);
    toast('내보내기에 실패했습니다: ' + (e.message || e), true);
  } finally {
    btn.disabled = false;
    btn.textContent = old;
    $('#exportNote').textContent = state.master
      ? `${wavFileName(state.fileName, state.master.sampleRate, parseInt($('#bitDepth').value, 10))} · 약 ${(state.master.length * 2 * (parseInt($('#bitDepth').value, 10) / 8) / 1048576).toFixed(1)} MB`
      : '';
  }
}

/* ================= 그리기 루프 ================= */

function drawLoop() {
  if (state.loaded) {
    drawWave($('#wave'), {
      peaks: state.peaksMaster,
      peaksBg: state.peaksOrig,
      position: play.playing ? currentPosition() : play.offset,
      duration: play.duration,
      active: state.ab,
    });

    if (analyser) {
      analyser.getByteFrequencyData(freqBuf);
      drawSpectrum($('#spectrum'), freqBuf, audioCtx ? audioCtx.sampleRate : 48000);
    } else {
      drawSpectrum($('#spectrum'), new Uint8Array(1024), 48000);
    }

    if (play.playing && analyserL && analyserR) {
      analyserL.getFloatTimeDomainData(ptimeBuf);
      let pl = 0;
      for (let i = 0; i < ptimeBuf.length; i++) { const a = Math.abs(ptimeBuf[i]); if (a > pl) pl = a; }
      analyserR.getFloatTimeDomainData(ptimeBuf);
      let pr = 0;
      for (let i = 0; i < ptimeBuf.length; i++) { const a = Math.abs(ptimeBuf[i]); if (a > pr) pr = a; }
      hold.L = Math.max(pl, hold.L * 0.93);
      hold.R = Math.max(pr, hold.R * 0.93);
    } else {
      hold.L *= 0.9;
      hold.R *= 0.9;
    }
    paintMeter('L', hold.L);
    paintMeter('R', hold.R);

    if (play.playing) updateTime();
  }
  requestAnimationFrame(drawLoop);
}

function paintMeter(ch, v) {
  const row = document.querySelector(`.pk[data-ch="${ch}"]`);
  if (!row) return;
  const bar = row.querySelector('i');
  const val = row.querySelector('.pk-val');
  const db = v > 0 ? 20 * Math.log10(v) : -Infinity;
  const pct = Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
  bar.style.width = `${pct}%`;
  bar.classList.toggle('is-hot', db > -1);
  val.textContent = db < -90 || !Number.isFinite(db) ? '−∞' : fmt(db, 1);
}

/* ================= 이벤트 연결 ================= */

function wire() {
  const dz = $('#dropzone');
  const fi = $('#fileInput');

  dz.addEventListener('click', () => fi.click());
  dz.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fi.click(); }
  });
  $('#changeFile').addEventListener('click', () => fi.click());

  fi.addEventListener('change', () => {
    const f = fi.files && fi.files[0];
    if (f) handleFile(f);
    fi.value = '';
  });

  ['dragenter', 'dragover'].forEach((ev) =>
    dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('is-drag'); }));
  ['dragleave', 'dragend'].forEach((ev) =>
    dz.addEventListener(ev, () => dz.classList.remove('is-drag')));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('is-drag');
    const f = e.dataTransfer?.files?.[0];
    if (f) handleFile(f);
  });
  // 페이지 어디에 놓아도 열리도록
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    if (e.target.closest('#dropzone')) return;
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    if (f) handleFile(f);
  });

  $('#playBtn').addEventListener('click', togglePlay);

  $$('.ab-btn').forEach((b) => {
    b.addEventListener('click', () => setAB(b.dataset.ab));
  });

  $('#levelMatch').addEventListener('change', (e) => {
    state.levelMatch = e.target.checked;
    applyGain();
  });

  $('#volume').addEventListener('input', () => applyGain());

  $('#wave').addEventListener('click', (e) => {
    if (!state.loaded) return;
    const r = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    const pos = ratio * play.duration;
    if (play.playing) startPlayback(pos);
    else { play.offset = pos; updateTime(); }
  });

  $('#resetChain').addEventListener('click', () => {
    state.params = { ...BASE_PARAMS };
    state.presetId = null;
    markPresets();
    syncControls();
    scheduleRender(60);
  });

  $('#sampleRate').addEventListener('change', (e) => {
    state.params.sampleRate = parseInt(e.target.value, 10);
    scheduleRender(60);
  });
  $('#bitDepth').addEventListener('change', (e) => {
    state.params.bitDepth = parseInt(e.target.value, 10);
    if (state.master) {
      $('#exportNote').textContent = `${wavFileName(state.fileName, state.master.sampleRate, state.params.bitDepth)} · 약 ${(state.master.length * 2 * (state.params.bitDepth / 8) / 1048576).toFixed(1)} MB`;
    }
  });

  $('#exportBtn').addEventListener('click', doExport);

  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input, select, textarea')) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'a' || e.key === 'A') setAB('original');
    else if (e.key === 'b' || e.key === 'B') setAB('master');
  });

  window.addEventListener('resize', () => {
    if (state.loaded) {
      drawWave($('#wave'), {
        peaks: state.peaksMaster, peaksBg: state.peaksOrig,
        position: play.playing ? currentPosition() : play.offset,
        duration: play.duration, active: state.ab,
      });
    }
    if (state.master) drawEqCurve($('#eqCurve'), state.params, state.params.sampleRate);
  });
}

function setAB(which) {
  if (which === state.ab) return;
  const buffer = which === 'master' ? state.masterBuffer : state.original;
  if (!buffer) {
    toast(which === 'master' ? '아직 마스터가 준비되지 않았습니다.' : '원본이 없습니다.');
    return;
  }
  const pos = currentPosition();
  const wasPlaying = play.playing;
  state.ab = which;
  $$('.ab-btn').forEach((b) => b.classList.toggle('is-active', b.dataset.ab === which));
  applyGain();
  if (wasPlaying) startPlayback(pos);
  $('#liveLufs').textContent = fmt(which === 'original'
    ? state.metricsOrig?.lufs
    : state.master?.metrics?.lufs, 1);
}

/* ================= 시작 ================= */

function init() {
  buildControls();
  buildPresets();
  $('#sampleRate').value = String(state.params.sampleRate);
  $('#bitDepth').value = String(state.params.bitDepth);
  wire();
  updateMetrics();
  updateTime();
  requestAnimationFrame(drawLoop);
}

init();
