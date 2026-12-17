#!/usr/bin/env python3
"""테스트용 오디오 파일 생성 (검증용, 저장소에는 올리지 않음)"""
import numpy as np
import wave, struct, os

SR = 48000
OUT = os.path.dirname(os.path.abspath(__file__))


def write_wav(path, data, sr=SR):
    """data: float32 (n, 2) in [-1,1]"""
    n, ch = data.shape
    pcm = np.clip(data, -1.0, 1.0)
    ints = (pcm * 32767.0).astype('<i2')
    with wave.open(path, 'wb') as w:
        w.setnchannels(ch)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(ints.tobytes())
    print(path, f'{n/sr:.1f}s', f'{os.path.getsize(path)/1e6:.2f}MB')


# ---------------------------------------------------------------- 1. 기준 톤
def ref_tone():
    dur = 10.0
    t = np.arange(int(SR * dur)) / SR
    a = 10 ** (-20 / 20)
    s = a * np.sin(2 * np.pi * 997.0 * t)
    data = np.stack([s, s], axis=1)
    write_wav(os.path.join(OUT, 'tone_997_-20dBFS_48k.wav'), data)


# ---------------------------------------------------------------- 2. 수노풍 데모
def demo():
    dur = 36.0
    n = int(SR * dur)
    t = np.arange(n) / SR
    rng = np.random.default_rng(7)

    mix = np.zeros((n, 2))

    # 코드 진행 (A minor 계열) — 패드
    chords = [
        [220.0, 261.63, 329.63],   # Am
        [174.61, 220.0, 261.63],   # F
        [196.0, 246.94, 293.66],   # G
        [130.81, 164.81, 196.0],   # C
    ]
    bar = 4.0
    for b in range(int(dur / bar) + 1):
        ch = chords[b % len(chords)]
        s0 = int(b * bar * SR)
        s1 = min(n, int((b + 1) * bar * SR))
        if s1 <= s0:
            break
        seg = t[s0:s1] - t[s0]
        env = np.minimum(1.0, seg / 0.35) * np.exp(-seg / 6.0)
        for i, f in enumerate(ch):
            for det in (-0.12, 0.0, 0.12):
                v = np.sin(2 * np.pi * (f + det) * seg + i)
                pan = 0.5 + 0.35 * np.sin(i * 2.1 + det * 5)
                mix[s0:s1, 0] += 0.055 * v * env * (1 - pan)
                mix[s0:s1, 1] += 0.055 * v * env * pan

    # 베이스 (킥 대신 낮은 사인)
    for b in range(int(dur / 1.0) + 1):
        s0 = int(b * 1.0 * SR)
        s1 = min(n, s0 + int(0.55 * SR))
        if s1 <= s0:
            break
        seg = t[s0:s1] - t[s0]
        f = 55.0 * np.exp(-seg * 1.2) + 41.0
        v = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-seg / 0.22)
        mix[s0:s1, 0] += 0.30 * v
        mix[s0:s1, 1] += 0.30 * v

    # 드럼 느낌의 트랜지언트
    for k in range(int(dur / 0.5)):
        s0 = int(k * 0.5 * SR)
        L = int(0.09 * SR)
        s1 = min(n, s0 + L)
        if s1 <= s0:
            break
        seg = np.arange(s1 - s0) / SR
        click = rng.standard_normal(s1 - s0) * np.exp(-seg / 0.012)
        click = np.convolve(click, np.ones(4) / 4, mode='same')
        mix[s0:s1, 0] += 0.05 * click
        mix[s0:s1, 1] += 0.05 * click

    # 보컬 같은 사인 + 비브라토
    mel = [440, 523.25, 493.88, 392, 440, 523.25, 587.33, 523.25]
    for k in range(int(dur / 2.0)):
        s0 = int(k * 2.0 * SR)
        s1 = min(n, s0 + int(1.7 * SR))
        if s1 <= s0:
            break
        seg = np.arange(s1 - s0) / SR
        f = mel[k % len(mel)] * (1 + 0.006 * np.sin(2 * np.pi * 5.2 * seg))
        phase = 2 * np.pi * np.cumsum(f) / SR
        v = (np.sin(phase) + 0.32 * np.sin(2 * phase) + 0.16 * np.sin(3 * phase)
             + 0.08 * np.sin(4 * phase) + 0.05 * np.sin(6 * phase))
        env = np.minimum(1, seg / 0.08) * np.exp(-seg / 1.4)
        v = v * env
        mix[s0:s1, 0] += 0.075 * v
        mix[s0:s1, 1] += 0.072 * v

    # AI 특유의 시머 / 치찰음 (4.5kHz, 9kHz 노이즈 버스트)
    for k in range(6, int(dur) - 1):
        s0 = int((k + 0.55) * SR)
        L = int(0.22 * SR)
        s1 = min(n, s0 + L)
        if s1 <= s0:
            break
        seg = np.arange(s1 - s0) / SR
        noise = rng.standard_normal(s1 - s0) * np.exp(-seg / 0.07)
        # 4.5kHz 밴드
        ph = 2 * np.pi * 4500 * seg
        band1 = noise * np.sin(ph)
        ph2 = 2 * np.pi * 9000 * seg
        band2 = noise * np.sin(ph2)
        mix[s0:s1, 0] += 0.055 * band1 + 0.045 * band2
        mix[s0:s1, 1] += 0.052 * band1 + 0.043 * band2

    # 하이햇
    for k in range(int(dur / 0.25)):
        s0 = int(k * 0.25 * SR)
        L = int(0.05 * SR)
        s1 = min(n, s0 + L)
        seg = np.arange(s1 - s0) / SR
        nz = rng.standard_normal(s1 - s0) * np.exp(-seg / 0.010)
        nz = nz - np.convolve(nz, np.ones(20) / 20, mode='same')
        mix[s0:s1, 0] += 0.022 * nz
        mix[s0:s1, 1] += 0.020 * nz

    # 마스터 버스: 살짝 포화 + 페이드
    mix = np.tanh(mix * 1.25) / 1.25
    fade = int(0.4 * SR)
    mix[:fade] *= np.linspace(0, 1, fade)[:, None]
    mix[-int(1.2 * SR):] *= np.linspace(1, 0, int(1.2 * SR))[:, None]

    # DC 오프셋 (검출·제거 테스트용)
    mix += 0.012
    # 피크 정규화
    peak = np.max(np.abs(mix))
    mix = mix / peak * 0.89
    write_wav(os.path.join(OUT, 'suno_demo_48k.wav'), mix)


ref_tone()
demo()
