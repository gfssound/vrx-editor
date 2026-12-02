# The Firmware tab in a real browser against the real server: two simulated VRX units and a stand-in RPI-RP2 drive.
# Picks a .uf2 (and release notes), checks what the page shows, installs, and checks the file landed on the drive.
#   python3 test/firmware_ui_test.py [path/to/real.uf2 [path/to/VRX_Release_Notes.txt]]
import asyncio, json, os, struct, subprocess, sys, tempfile, time, urllib.request
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
fails = 0
def ok(c, m):
    global fails
    print(('PASS ' if c else 'FAIL ') + m)
    if not c: fails += 1

def make_uf2(blocks, family=0xe48bff56):
    out = bytearray()
    for i in range(blocks):
        b = bytearray(512)
        struct.pack_into('<8I', b, 0, 0x0A324655, 0x9E5D5157, 0x2000, 0x10000000 + i * 256, 256, i, blocks, family)
        for k in range(32, 288): b[k] = (i * 31 + k * 7) & 255
        struct.pack_into('<I', b, 508, 0x0AB16F30)
        out += b
    return bytes(out)

async def main():
    tmp = tempfile.mkdtemp(prefix='vrx-fwui-')
    drive = os.path.join(tmp, 'RPI-RP2'); os.mkdir(drive)
    open(os.path.join(drive, 'INFO_UF2.TXT'), 'w').write('UF2 Bootloader v3.0\nModel: Raspberry Pi RP2\nBoard-ID: RPI-RP2\n')
    if len(sys.argv) > 1:
        fw = sys.argv[1]
        notes = sys.argv[2] if len(sys.argv) > 2 else None
    else:
        fw = os.path.join(tmp, 'VRX-414.uf2'); open(fw, 'wb').write(make_uf2(800))
        notes = os.path.join(tmp, 'VRX_Release_Notes.txt')
        open(notes, 'w').write('-- VRX Release Notes --\n\n4.14 Dec 1 2026\n\tFixed audio stopping after about 6 hours of continuous use\n\n4.12 Nov 23 2026\n\tLower power\n')
    bad = os.path.join(tmp, 'VRX-415.uf2'); open(bad, 'wb').write(make_uf2(800)[:300 * 512])
    env = dict(os.environ, VRX_UF2_DIRS=drive)
    pf = os.path.join(tmp, 'port')
    srv = subprocess.Popen(['node', os.path.join(HERE, '..', 'app', 'server.js'), '--no-open', '--port', '0', '--simulate', '2',
                            '--data', tmp, '--port-file', pf, '--log', os.path.join(tmp, 'app.log')], env=env)
    try:
        for _ in range(100):
            if os.path.exists(pf) and open(pf).read().strip(): break
            time.sleep(0.1)
        url = 'http://127.0.0.1:%s/' % open(pf).read().strip()
        async with async_playwright() as p:
            b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
            pg = await b.new_page(viewport={'width': 1300, 'height': 1000})
            errors = []
            pg.on('pageerror', lambda e: errors.append(str(e)))
            await pg.goto(url)
            await pg.get_by_role('tab', name='FIRMWARE').click()
            await pg.get_by_role('heading', name='FIRMWARE FILE').wait_for()
            ok(await pg.get_by_text('PROTOTYPE SAMPLES').count() == 0, 'no prototype samples in the app')
            await pg.get_by_text('VRX in update mode').first.wait_for(timeout=5000)
            ok(await pg.get_by_text('Drive RPI-RP2').count() >= 1 or await pg.get_by_text('RPI-RP2').count() >= 1, 'stand-in drive shown')
            ok(await pg.get_by_text('Choose a firmware file in step 1 first.').count() >= 1, 'install waits for a file')
            # A broken file first
            await pg.locator('input[type=file]').set_input_files(bad)
            await pg.get_by_text('it looks like an incomplete download', exact=False).first.wait_for(timeout=5000)
            ok(True, 'incomplete download refused on the page')
            files = [fw] + ([notes] if notes else [])
            await pg.locator('input[type=file]').set_input_files(files)
            await pg.get_by_text('Checked: all', exact=False).first.wait_for(timeout=10000)
            ok(await pg.get_by_text('4.14', exact=True).count() >= 1, 'version 4.14 read from the file name')
            if notes:
                ok(await pg.get_by_text("WHAT'S NEW").count() >= 1 and await pg.get_by_text('Fixed audio stopping', exact=False).count() >= 1, 'release notes entry shown')
            await pg.screenshot(path=os.path.join(HERE, '..', 'shots', 'firmware-ready.png'), full_page=True) if os.path.isdir(os.path.join(HERE, '..', 'shots')) else None
            await pg.get_by_role('button', name='INSTALL 4.14').click()
            await pg.get_by_text('Copied. The VRX is restarting with the new firmware.').first.wait_for(timeout=60000)
            ok(True, 'install finished; waiting for the VRX shown')
            landed = open(os.path.join(drive, os.path.basename(fw)), 'rb').read() == open(fw, 'rb').read()
            ok(landed, 'file on the drive matches byte for byte')
            st = json.load(urllib.request.urlopen(url + 'api/state'))
            ok(st['fw']['waiting'] == 1 and not st['fw']['drives'], 'server: waiting for 1 VRX, drive no longer offered')
            if os.path.isdir(os.path.join(HERE, '..', 'shots')):
                await pg.screenshot(path=os.path.join(HERE, '..', 'shots', 'firmware-copied.png'), full_page=True)
            ok(not errors, 'no page errors ' + json.dumps(errors))
            await b.close()
    finally:
        srv.terminate()
    print(('%d FAILED' % fails) if fails else 'firmware UI test passed')
    sys.exit(1 if fails else 0)

asyncio.run(main())
