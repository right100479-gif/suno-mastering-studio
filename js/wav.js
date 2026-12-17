/**
 * wav.js — 32-bit float 채널 배열을 판매용 PCM WAV 로 인코딩
 *   · 16-bit : TPDF 디더링 적용
 *   · 24-bit : 무디더 (표준 24-bit PCM)
 */

function writeString(view, offset, str) {
  for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
}

/**
 * @param {Float32Array[]} channels
 * @param {number} sampleRate
 * @param {16|24} bitDepth
 * @returns {Blob}
 */
export function encodeWav(channels, sampleRate, bitDepth = 24) {
  const numCh = channels.length;
  const numFrames = channels[0].length;
  const bytesPerSample = bitDepth === 16 ? 2 : 3;
  const blockAlign = numCh * bytesPerSample;
  const dataSize = numFrames * blockAlign;
  const ab = new ArrayBuffer(44 + dataSize);
  const view = new DataView(ab);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, 'WAVE');
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true);           // fmt 청크 크기
  view.setUint16(20, 1, true);            // PCM
  view.setUint16(22, numCh, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  const ch = [];
  for (let c = 0; c < numCh; c++) ch.push(channels[c]);

  let off = 44;
  if (bitDepth === 16) {
    for (let i = 0; i < numFrames; i++) {
      for (let c = 0; c < numCh; c++) {
        // TPDF 디더: 균등분포 두 개의 차 → 삼각분포 (±1 LSB)
        const d = (Math.random() - Math.random()) / 32768;
        let s = ch[c][i] + d;
        if (s > 1) s = 1; else if (s < -1) s = -1;
        view.setInt16(off, Math.round(s * 32767), true);
        off += 2;
      }
    }
  } else {
    for (let i = 0; i < numFrames; i++) {
      for (let c = 0; c < numCh; c++) {
        let s = ch[c][i];
        if (s > 1) s = 1; else if (s < -1) s = -1;
        const v = Math.round(s * 8388607);
        view.setUint8(off, v & 0xff);
        view.setUint8(off + 1, (v >> 8) & 0xff);
        view.setUint8(off + 2, (v >> 16) & 0xff);
        off += 3;
      }
    }
  }

  return new Blob([ab], { type: 'audio/wav' });
}

/** 곡명_mastered_48k24b.wav */
export function wavFileName(baseName, sampleRate, bitDepth) {
  const base = (baseName || 'track').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_').trim() || 'track';
  const k = Math.round(sampleRate / 1000);
  return `${base}_mastered_${k}k${bitDepth}b.wav`;
}
