# The whole update, end to end on Linux: a copy stamped 0.1.5 (an AppImage stand-in) finds 0.1.7 on a stand-in GitHub
# at launch, shows the update window by itself, and Update Now downloads, closes the app and swaps the AppImage.
#   python3 test/update_ui_test.py
import asyncio, json, os, shutil, subprocess, sys, tempfile, threading, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
fails = 0
def ok(c, m):
    global fails
    print(('PASS ' if c else 'FAIL ') + m)
    if not c: fails += 1

tmp = tempfile.mkdtemp(prefix='vrx-updui-')
app = os.path.join(tmp, 'app'); shutil.copytree(os.path.join(HERE, '..', 'app'), app)
json.dump({'version': '0.1.5', 'commit': 'abc1234', 'kind': 'appimage-x86_64'}, open(os.path.join(app, 'build.json'), 'w'))
img = os.path.join(tmp, 'VRX-Editor.AppImage'); open(img, 'wb').write(b'\x7fELF old'); os.chmod(img, 0o755)
NEW = b'\x7fELF new appimage 0.1.7'
ASSET = 'VRX-Editor-0.1.7-x86_64.AppImage'

class GH(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        base = 'http://127.0.0.1:%d' % self.server.server_port
        rel = {'tag_name': 'v0.1.7', 'html_url': 'https://example.invalid/v0.1.7', 'body': '- Write to All and Write to Selected\n- Daylight mode\n\n### Downloads\n- x',
               'assets': [{'name': ASSET, 'browser_download_url': base + '/dl/' + ASSET}]}
        if self.path.endswith('/releases/latest'): body = json.dumps(rel).encode()
        elif '/releases?' in self.path: body = json.dumps([rel, {'tag_name': 'v0.1.6', 'body': '- Firmware tab', 'assets': []}]).encode()
        elif self.path == '/dl/' + ASSET: body = NEW
        else: self.send_response(404); self.end_headers(); return
        self.send_response(200); self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)
gh = ThreadingHTTPServer(('127.0.0.1', 0), GH); threading.Thread(target=gh.serve_forever, daemon=True).start()

async def main():
    sleeper = subprocess.Popen(['sleep', '120'])  # stands in for the app window (Electron)
    pf = os.path.join(tmp, 'port')
    env = dict(os.environ, VRX_UPDATE_API='http://127.0.0.1:%d' % gh.server_port, APPIMAGE=img)
    srv = subprocess.Popen(['node', os.path.join(app, 'server.js'), '--no-open', '--port', '0', '--simulate', '2', '--data', os.path.join(tmp, 'data'),
                            '--port-file', pf, '--log', os.path.join(tmp, 'app.log'), '--exit-with', str(sleeper.pid)], env=env)
    for _ in range(100):
        if os.path.exists(pf) and open(pf).read().strip(): break
        time.sleep(0.1)
    url = 'http://127.0.0.1:%s/' % open(pf).read().strip()
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        pg = await b.new_page(viewport={'width': 1300, 'height': 900}); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(url)
        d = pg.get_by_role('dialog', name='UPDATE AVAILABLE')
        await d.wait_for(timeout=15000)
        ok(True, 'update window opened by itself after the launch check')
        txt = await d.inner_text()
        ok('VRX Editor 0.1.7 is ready. You have 0.1.5.' in txt and 'Daylight mode' in txt and 'Firmware tab' in txt and 'Downloads' not in txt, "versions and What's new shown")
        await pg.screenshot(path=os.path.join(HERE, '..', 'shots', 'update-window.png'))
        await d.get_by_role('button', name='Later').click()
        await asyncio.sleep(0.5)
        ok(await pg.get_by_role('dialog').count() == 0 and await pg.get_by_role('button', name='Update 0.1.7').count() == 1, 'Later closes it; the top bar keeps an "Update 0.1.7" button')
        await pg.reload(); await asyncio.sleep(4)
        ok(await pg.get_by_role('dialog', name='UPDATE AVAILABLE').count() == 0, 'not shown again in the same session')
        await pg.evaluate('window.VRXEditorUI.checkUpdates()')  # File > Check for Updates
        await d.wait_for(timeout=10000); ok(True, 'File › Check for Updates opens it again')
        await d.get_by_role('button', name='UPDATE NOW').click()
        for _ in range(100):
            if sleeper.poll() is not None: break
            await asyncio.sleep(0.1)
        ok(sleeper.poll() is not None, 'the app was closed for the swap')
        for _ in range(100):
            if srv.poll() is not None: break
            await asyncio.sleep(0.1)
        ok(srv.poll() is not None, 'the server stopped too')
        st = ''
        for _ in range(100):
            try: st = open(os.path.join(tmp, 'data', 'update', 'status.txt')).read().strip()
            except Exception: pass
            if st in ('done',) or st.startswith('failed'): break
            await asyncio.sleep(0.1)
        ok(st == 'done' and open(img, 'rb').read() == NEW, 'AppImage replaced with 0.1.7 (helper: %s)' % st)
        ok(not errs, 'no page errors ' + json.dumps(errs))
        await b.close()
    print(('%d FAILED' % fails) if fails else 'update UI test passed')
    sys.exit(1 if fails else 0)
asyncio.run(main())
