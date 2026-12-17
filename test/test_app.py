#!/usr/bin/env python3
"""Suno Mastering Studio — 전체 동작 검증 (Playwright)"""
import sys, os, json, time, functools, threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
PORT = int(os.environ.get('PORT', '8765'))
BASE = f'http://127.0.0.1:{PORT}/index.html'
OUT = os.path.join(HERE, 'out')
os.makedirs(OUT, exist_ok=True)

errors = []
checks = []


def check(name, ok, detail=''):
    checks.append((name, ok, detail))
    print(('  OK  ' if ok else ' FAIL ') + name + (f'  ({detail})' if detail else ''))


def serve():
    h = functools.partial(SimpleHTTPRequestHandler, directory=ROOT)
    s = ThreadingHTTPServer(('127.0.0.1', PORT), h)
    threading.Thread(target=s.serve_forever, daemon=True).start()


def ui(p):
    return p.evaluate("""() => ({
      lufsO: document.getElementById('m-lufs-o').textContent,
      lufsM: document.getElementById('m-lufs-m').textContent,
      tpM: document.getElementById('m-tp-m').textContent,
      spO: document.getElementById('m-sp-o').textContent,
      lraM: document.getElementById('m-lra-m').textContent,
      dcO: document.getElementById('m-dc-o').textContent,
      dcM: document.getElementById('m-dc-m').textContent,
      foot: document.getElementById('metricsFoot').textContent,
      tags: document.getElementById('fileTags').textContent,
      exportNote: document.getElementById('exportNote').textContent,
      badge: document.getElementById('targetBadge').textContent,
      tCur: document.getElementById('tCur').textContent,
      tTot: document.getElementById('tTot').textContent,
      exportDisabled: document.getElementById('exportBtn').disabled,
      playDisabled: document.getElementById('playBtn').disabled,
      statusHidden: document.getElementById('renderStatus').hidden
    })""")


def num(s):
    try:
        return float(s.replace('−', '-').replace('+', ''))
    except Exception:
        return None


def wait_render(p, timeout=240000):
    """디바운스 → 렌더 시작 → 렌더 종료까지 기다린다."""
    p.wait_for_timeout(600)
    try:
        p.wait_for_function("document.getElementById('renderStatus').hidden === false", timeout=10000)
    except Exception:
        pass
    p.wait_for_function("document.getElementById('renderStatus').hidden === true", timeout=timeout)


def main():
    serve()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
        ctx = browser.new_context(viewport={'width': 1440, 'height': 1000}, accept_downloads=True)
        page = ctx.new_page()
        page.on('console', lambda m: errors.append(f'[{m.type}] {m.text}') if m.type == 'error' else None)
        page.on('pageerror', lambda e: errors.append(f'pageerror: {e}'))

        page.goto(BASE, wait_until='networkidle')
        check('페이지 로드', page.title().startswith('Suno Mastering Studio'), page.title())

        # ---------- 1. 계측 모듈 정확도 ----------
        r = page.evaluate("""async () => {
          const m = await import('/js/loudness.js');
          const sr = 48000, n = sr*5;
          const sine = (amp,f) => { const a=new Float32Array(n); for(let i=0;i<n;i++) a[i]=amp*Math.sin(2*Math.PI*f*i/sr); return a; };
          const a = m.analyze([sine(0.1,997), sine(0.1,997)], sr);
          const b = m.analyze([sine(0.1,60), sine(0.1,60)], sr);
          return {tone:a.lufs, toneTp:a.truePeak, low:b.lufs, lra:a.lra};
        }""")
        check('997Hz −20dBFS = −20.0 LUFS', abs(r['tone'] + 20.0) < 0.1, f"{r['tone']:.3f}")
        check('트루피크 = −20.0 dBTP', abs(r['toneTp'] + 20.0) < 0.2, f"{r['toneTp']:.3f}")
        check('60Hz는 K-weighting으로 더 낮게', r['low'] < r['tone'] - 2.5, f"{r['low']:.2f} LUFS")

        # ---------- 2. 파일 업로드 · 분석 ----------
        page.set_input_files('#fileInput', os.path.join(HERE, 'suno_demo_48k.wav'))
        page.wait_for_function("document.getElementById('m-lufs-m').textContent !== '—'", timeout=240000)
        page.wait_for_timeout(1200)
        u = ui(page)
        print('  [load]', json.dumps(u, ensure_ascii=False))
        check('원본 LUFS ≈ −12.8', abs((num(u['lufsO']) or 0) + 12.8) < 0.25, u['lufsO'])
        check('원본 48kHz 유지', '48.0 kHz' in u['tags'], u['tags'])
        check('DC 오프셋 탐지·제거 배지', 'DC 제거됨' in u['tags'], u['tags'])
        check('마스터 −14.0 LUFS 도달', abs((num(u['lufsM']) or 0) + 14.0) <= 0.1, u['lufsM'])
        check('마스터 트루피크 ≤ −1.0 dBTP', (num(u['tpM']) or 0) <= -0.95, u['tpM'])
        check('내보내기 버튼 활성', not u['exportDisabled'])
        page.screenshot(path=os.path.join(OUT, '01-loaded.png'), full_page=True)

        # ---------- 3. 프리셋 ----------
        for pid, tgt in [('sunofix', -14.0), ('stock', -16.0), ('cd', -11.5)]:
            t0 = time.time()
            page.click(f".preset[data-id='{pid}']")
            wait_render(page)
            page.wait_for_timeout(600)
            v = ui(page)
            dt = time.time() - t0
            check(f'프리셋 {pid} → {tgt} LUFS', abs((num(v['lufsM']) or 0) - tgt) <= 0.15,
                  f"{v['lufsM']} / TP {v['tpM']} / {dt:.1f}s")
            check(f'프리셋 {pid} 트루피크 상한 준수', (num(v['tpM']) or 0) <= -0.45, v['tpM'])

        page.click(".preset[data-id='streaming']")
        wait_render(page)
        page.wait_for_timeout(500)

        # ---------- 4. 조작 (슬라이더 · 초기화) ----------
        before = ui(page)['lufsM']
        page.eval_on_selector('#rg_targetLufs', "el => { el.value = -13.5; el.dispatchEvent(new Event('input', {bubbles:true})); }")
        wait_render(page)
        page.wait_for_timeout(600)
        after = ui(page)
        check('타겟 슬라이더 반영 (−13.5 LUFS)', abs((num(after['lufsM']) or 0) + 13.5) <= 0.15,
              f"{before} → {after['lufsM']}")
        check('배지 갱신', '−13.5' in after['badge'], after['badge'])

        # 도달하기 어려운 타겟은 숨기지 않고 그대로 알린다
        page.eval_on_selector('#rg_targetLufs', "el => { el.value = -9; el.dispatchEvent(new Event('input', {bubbles:true})); }")
        wait_render(page)
        page.wait_for_timeout(600)
        hard = ui(page)
        check('과도한 타겟은 실제 도달값과 차이를 표시', '타겟 대비' in hard['foot'] or '도달' in hard['foot'], hard['foot'])
        check('그래도 트루피크 상한은 지킴', (num(hard['tpM']) or 0) <= -0.95, hard['tpM'])

        page.click('#resetChain')
        wait_render(page)
        page.wait_for_timeout(900)
        res = ui(page)
        check('체인 초기화 → −14.0 LUFS', abs((num(res['lufsM']) or 0) + 14.0) <= 0.1, res['lufsM'])

        # ---------- 5. 재생 · A/B · 탐색 ----------
        page.click('#playBtn')
        page.wait_for_timeout(1600)
        t_play = ui(page)['tCur']
        page.click(".ab-btn[data-ab='original']")
        page.wait_for_timeout(1300)
        t_ab = ui(page)['tCur']
        page.click(".ab-btn[data-ab='master']")
        page.wait_for_timeout(500)
        page.click('#playBtn')
        check('재생 진행', t_play != '0:00', t_play)
        check('A/B 전환 후에도 위치 유지', t_ab != '0:00', t_ab)

        box = page.locator('#wave').bounding_box()
        page.mouse.click(box['x'] + box['width'] * 0.5, box['y'] + box['height'] * 0.5)
        page.wait_for_timeout(300)
        check('파형 클릭 탐색', ui(page)['tCur'] in ('0:17', '0:18', '0:19'), ui(page)['tCur'])

        page.check('#levelMatch')
        page.uncheck('#levelMatch')
        page.check('#levelMatch')

        # ---------- 6. 내보내기 ----------
        page.select_option('#sampleRate', '48000')
        page.select_option('#bitDepth', '24')
        wait_render(page)
        page.wait_for_timeout(700)
        with page.expect_download(timeout=240000) as dl:
            page.click('#exportBtn')
        d = dl.value
        f24 = os.path.join(OUT, 'export_48k24b.wav')
        d.save_as(f24)
        check('24-bit 48k 다운로드', d.suggested_filename.endswith('_mastered_48k24b.wav'),
              f'{d.suggested_filename} {os.path.getsize(f24) / 1e6:.1f}MB')

        page.select_option('#sampleRate', '44100')
        page.select_option('#bitDepth', '16')
        wait_render(page)
        page.wait_for_timeout(700)
        with page.expect_download(timeout=240000) as dl2:
            page.click('#exportBtn')
        d2 = dl2.value
        f16 = os.path.join(OUT, 'export_44k16b.wav')
        d2.save_as(f16)
        check('16-bit 44.1k 다운로드', d2.suggested_filename.endswith('_mastered_44k16b.wav'),
              f'{d2.suggested_filename} {os.path.getsize(f16) / 1e6:.1f}MB')

        page.screenshot(path=os.path.join(OUT, '02-final-desktop.png'), full_page=True)

        # ---------- 7. 모바일 화면 ----------
        page.set_viewport_size({'width': 412, 'height': 915})
        page.wait_for_timeout(800)
        page.screenshot(path=os.path.join(OUT, '03-mobile.png'), full_page=True)
        page.set_viewport_size({'width': 1440, 'height': 1000})

        # ---------- 8. 긴 파일 (3분) 성능 ----------
        t0 = time.time()
        page.set_input_files('#fileInput', os.path.join(HERE, 'suno_demo_long_48k.wav'))
        page.wait_for_function("document.getElementById('m-lufs-m').textContent !== '—' "
                               "&& document.getElementById('tTot').textContent === '3:00'", timeout=600000)
        page.wait_for_timeout(1500)
        dt = time.time() - t0
        v = ui(page)
        check('3분 파일 처리 완료', abs((num(v['lufsM']) or 0) + 14.0) <= 0.15,
              f"{dt:.1f}s / {v['lufsM']} LUFS / TP {v['tpM']}")
        page.screenshot(path=os.path.join(OUT, '04-long.png'), full_page=False)

        # ---------- 9. 다른 포맷 (MP3 · 모노 · FLAC) ----------
        for fn, want in [('suno_demo_44k.mp3', '44.1 kHz'), ('suno_demo_mono.wav', '모노'), ('suno_demo.flac', '48.0 kHz')]:
            page.set_input_files('#fileInput', os.path.join(HERE, fn))
            page.wait_for_function(f"document.getElementById('fileName').textContent === '{fn}'", timeout=60000)
            page.wait_for_function("document.getElementById('m-lufs-m').textContent !== '—'", timeout=300000)
            page.wait_for_timeout(1300)
            v = ui(page)
            ok = want in v['tags'] and abs((num(v['lufsM']) or 0) + 14.0) <= 0.2 and (num(v['tpM']) or 0) <= -0.95
            check(f'포맷 {fn}', ok, f"{v['tags']} → {v['lufsM']} LUFS / TP {v['tpM']}")

        with page.expect_download(timeout=240000) as dl3:
            page.click('#exportBtn')
        d3 = dl3.value
        d3.save_as(os.path.join(OUT, 'export_flac_src.wav'))
        check('FLAC 소스에서도 WAV 내보내기', os.path.getsize(os.path.join(OUT, 'export_flac_src.wav')) > 1000000,
              d3.suggested_filename)

        page.close()
        browser.close()

    print('\n== 콘솔 오류:', errors if errors else '없음')
    bad = [c for c in checks if not c[1]]
    print(f'== 검증 {len(checks)}개 중 실패 {len(bad)}개')
    for n, ok, d in bad:
        print('   FAIL:', n, d)
    return 0 if not bad and not errors else 1


if __name__ == '__main__':
    sys.exit(main())
