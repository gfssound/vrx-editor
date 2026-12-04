# "Install on each VRX as it appears" with a reused drive path (Dec 4 2026: on a Mac, a later VRX in update mode
# mounted at /Volumes/RPI-RP2 1, a path an earlier VRX had used, and was not installed).
# A stand-in drive is installed once; 15 s later it shows up again at the same path, as the next VRX would,
# and must be installed again without a click.
#   python3 test/auto_install_test.py [path/to/google-chrome]
import asyncio, os, struct, subprocess, sys, tempfile, time
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
CHROME = sys.argv[1] if len(sys.argv) > 1 else '/usr/bin/google-chrome'
fails = 0
def ok(c, m):
    global fails
    print(('PASS ' if c else 'FAIL ') + m)
    if not c: fails += 1

def make_uf2(path, blocks=800):
    out = bytearray()
    for i in range(blocks):
        b = bytearray(512)
        struct.pack_into('<8I', b, 0, 0x0A324655, 0x9E5D5157, 0x2000, 0x10000000 + i * 256, 256, i, blocks, 0xe48bff56)
        struct.pack_into('<I', b, 508, 0x0AB16F30)
        out += b
    open(path, 'wb').write(out)

async def main():
    tmp = tempfile.mkdtemp()
    fw = os.path.join(tmp, 'VRX-414.uf2'); make_uf2(fw)
    drive = os.path.join(tmp, 'RPI-RP2 1'); os.makedirs(drive)
    open(os.path.join(drive, 'INFO_UF2.TXT'), 'w').write('UF2 Bootloader v3.0\nModel: Raspberry Pi RP2\nBoard-ID: RPI-RP2\n')
    pf, logf = os.path.join(tmp, 'port'), os.path.join(tmp, 'app.log')
    srv = subprocess.Popen(['node', os.path.join(HERE, '..', 'app', 'server.js'), '--no-open', '--port', '0', '--simulate', '2',
                            '--data', tmp, '--port-file', pf, '--log', logf], env=dict(os.environ, VRX_UF2_DIRS=drive))
    try:
        for _ in range(100):
            if os.path.exists(pf) and open(pf).read().strip(): break
            time.sleep(0.1)
        async with async_playwright() as p:
            b = await p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
            pg = await b.new_page(viewport={'width': 1300, 'height': 900})
            await pg.goto('http://127.0.0.1:%s/' % open(pf).read().strip())
            await pg.get_by_role('tab', name='FIRMWARE').click()
            await pg.locator('input[type=file]').set_input_files(fw)
            await pg.get_by_text('Checked: all').first.wait_for(timeout=10000)
            await pg.get_by_label('Install on each VRX as it appears').check()
            copies = lambda: open(logf).read().count('firmware: copy done')
            t0 = time.time()
            while time.time() - t0 < 20 and copies() < 1: await asyncio.sleep(0.5)
            ok(copies() >= 1, 'first VRX at "RPI-RP2 1" installed by itself')
            os.remove(os.path.join(drive, 'VRX-414.uf2'))  # the chip takes the file; the next VRX's drive is empty
            while time.time() - t0 < 60 and copies() < 2: await asyncio.sleep(0.5)
            ok(copies() >= 2, 'next VRX at the same path "RPI-RP2 1" installed by itself too (%d s)' % (time.time() - t0))
            await b.close()
    finally:
        srv.terminate()
    print('auto-install test ' + ('passed' if not fails else 'FAILED'))
    sys.exit(1 if fails else 0)

asyncio.run(main())
