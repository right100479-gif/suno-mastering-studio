/**
 * probe.js — 파일 헤더에서 원본 샘플레이트를 읽는다.
 *
 * decodeAudioData 는 항상 AudioContext 의 샘플레이트로 리샘플하므로,
 * 원본 그대로 다루려면 디코딩 전에 규격을 알아야 한다.
 * (WAV · MP3 · FLAC · M4A/MP4 지원, OGG 등은 판별 실패 시 기본값 사용)
 */

export function probeSampleRate(buffer) {
  try {
    const dv = new DataView(buffer);
    if (buffer.byteLength < 16) return null;

    const tag = (o, n) => {
      let s = '';
      for (let i = 0; i < n; i++) s += String.fromCharCode(dv.getUint8(o + i));
      return s;
    };

    // ---- RIFF / WAV ----
    if (tag(0, 4) === 'RIFF' && tag(8, 4) === 'WAVE') {
      let off = 12;
      while (off + 8 <= buffer.byteLength) {
        const id = tag(off, 4);
        const size = dv.getUint32(off + 4, true);
        if (id === 'fmt ') {
          const sr = dv.getUint32(off + 12, true);
          if (sr >= 8000 && sr <= 192000) return sr;
          return null;
        }
        off += 8 + size + (size % 2);
      }
      return null;
    }

    // ---- FLAC ----
    if (tag(0, 4) === 'fLaC') {
      const b = 8; // STREAMINFO 블록 데이터 시작
      const sr = (dv.getUint8(b + 10) << 12) | (dv.getUint8(b + 11) << 4) | (dv.getUint8(b + 12) >> 4);
      if (sr >= 8000 && sr <= 192000) return sr;
      return null;
    }

    // ---- MP4 / M4A ----
    const lim = Math.min(buffer.byteLength, 512 * 1024);
    for (let i = 4; i + 32 < lim; i++) {
      if (dv.getUint8(i) === 0x6d && dv.getUint8(i + 1) === 0x64 && dv.getUint8(i + 2) === 0x68 && dv.getUint8(i + 3) === 0x64) {
        // 'mdhd' — 데이터는 i+4 부터
        const ver = dv.getUint8(i + 4);
        const at = ver === 0 ? i + 16 : i + 24;
        if (at + 4 > buffer.byteLength) return null;
        const ts = dv.getUint32(at, false);
        if (ts >= 8000 && ts <= 192000) return ts;
        return null;
      }
    }

    // ---- MP3 ----
    let off = 0;
    if (tag(0, 3) === 'ID3') {
      const sz = ((dv.getUint8(6) & 0x7f) << 21) | ((dv.getUint8(7) & 0x7f) << 14) |
                 ((dv.getUint8(8) & 0x7f) << 7) | (dv.getUint8(9) & 0x7f);
      off = 10 + sz;
    }
    const stop = Math.min(buffer.byteLength - 4, off + 200000);
    for (let i = off; i < stop; i++) {
      if (dv.getUint8(i) !== 0xff) continue;
      const b1 = dv.getUint8(i + 1);
      if ((b1 & 0xe0) !== 0xe0) continue;
      const version = (b1 >> 3) & 3;
      const srIdx = (dv.getUint8(i + 2) >> 2) & 3;
      if (version === 1 || srIdx === 3) continue;
      const table = {
        3: [44100, 48000, 32000],
        2: [22050, 24000, 16000],
        0: [11025, 12000, 8000],
      }[version];
      if (!table) continue;
      return table[srIdx];
    }
    return null;
  } catch (e) {
    return null;
  }
}
