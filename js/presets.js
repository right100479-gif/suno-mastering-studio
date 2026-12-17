/**
 * presets.js — Suno 음원 판매·유통용 원클릭 프리셋
 */

export const BASE_PARAMS = {
  inputGain: 0,
  lowcut: true,
  deHarsh: 0,
  deEss: 0,
  low110: 0,
  cutMud: 0,
  eq80: 0,
  eq250: 0,
  eq1k: 0,
  eq4k: 0,
  eq12k: 0,
  compOn: true,
  compAmount: 25,
  width: 100,
  monoBass: false,
  softClip: true,
  clipKnee: 0.65,
  ceiling: -1.0,
  targetLufs: -14.0,
  normalize: true,
  sampleRate: 48000,
  bitDepth: 24,
};

export const PRESETS = [
  {
    id: 'streaming',
    name: '음원 유통·스트리밍',
    badge: '추천',
    desc: '멜론·스포티파이·유튜브 뮤직 규격. 가장 무난한 기본값.',
    spec: '−14.0 LUFS · −1.0 dBTP · 48kHz 24-bit',
    params: {
      targetLufs: -14.0, ceiling: -1.0, sampleRate: 48000, bitDepth: 24,
      lowcut: true, deHarsh: 0.6, deEss: 0, low110: 0, cutMud: 0.6,
      eq80: 0.5, eq250: -0.5, eq1k: 0, eq4k: 0.3, eq12k: 0.8,
      compOn: true, compAmount: 25, width: 106, monoBass: true, softClip: true,
    },
  },
  {
    id: 'sunofix',
    name: '수노 AI 치찰음 클린',
    badge: 'Suno Fix',
    desc: '3.8–5.2kHz 시머, 9kHz 치찰음, 110Hz 저역 뭉침을 동시에 정리.',
    spec: '−14.0 LUFS · −1.0 dBTP · 48kHz 24-bit',
    params: {
      targetLufs: -14.0, ceiling: -1.0, sampleRate: 48000, bitDepth: 24,
      lowcut: true, deHarsh: 1.5, deEss: 1.2, low110: 1.2, cutMud: 0.8,
      eq80: 0.5, eq250: -0.8, eq1k: 0, eq4k: 0, eq12k: 0.4,
      compOn: true, compAmount: 20, width: 100, monoBass: true, softClip: true,
    },
  },
  {
    id: 'stock',
    name: '스톡·BGM 판매용',
    badge: '',
    desc: '여유 있는 다이내믹스. 영상 배경음·스톡 판매에 적합.',
    spec: '−16.0 LUFS · −1.0 dBTP · 44.1kHz 24-bit',
    params: {
      targetLufs: -16.0, ceiling: -1.0, sampleRate: 44100, bitDepth: 24,
      lowcut: true, deHarsh: 0.4, deEss: 0, low110: 0, cutMud: 0.5,
      eq80: 0.5, eq250: -0.3, eq1k: 0, eq4k: 0, eq12k: 0.5,
      compOn: true, compAmount: 15, width: 104, monoBass: true, softClip: true,
    },
  },
  {
    id: 'cd',
    name: 'CD·고음압 마스터',
    badge: '',
    desc: '크게 들리는 마스터. 리미터가 더 세게 눌러 음압을 올린다.',
    spec: '−11.5 LUFS · −0.5 dBTP · 44.1kHz 16-bit TPDF',
    params: {
      targetLufs: -11.5, ceiling: -0.5, sampleRate: 44100, bitDepth: 16,
      lowcut: true, deHarsh: 0.8, deEss: 0, low110: 0, cutMud: 0.4,
      eq80: 0.8, eq250: -0.4, eq1k: 0, eq4k: 0.5, eq12k: 0.6,
      compOn: true, compAmount: 60, width: 104, monoBass: true, softClip: true,
      clipKnee: 0.55,
    },
  },
];

export function presetById(id) {
  return PRESETS.find((p) => p.id === id) || null;
}
