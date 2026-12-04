# Runs test/ui_walk.js in Chrome against the plain server (two simulated units, a stand-in RPI-RP2 drive).
#   python3 test/ui_walk_browser.py [path/to/google-chrome]
import asyncio, os, struct, subprocess, sys, tempfile, time
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
CHROME = sys.argv[1] if len(sys.argv) > 1 else '/usr/bin/google-chrome'

def make_uf2(path, blocks=800):
    out = bytearray()
    for i in range(blocks):
        b = bytearray(512)
        struct.pack_into('<8I', b, 0, 0x0A324655, 0x9E5D5157, 0x2000, 0x10000000 + i * 256, 256, i, blocks, 0xe48bff56)
        for k in range(32, 288): b[k] = (i * 31 + k * 7) & 255
        struct.pack_into('<I', b, 508, 0x0AB16F30)
        out += b
    open(path, 'wb').write(out)

async def main():
    tmp = tempfile.mkdtemp()
    fw = os.path.join(tmp, 'VRX-414.uf2'); make_uf2(fw)
    drive = os.path.join(tmp, 'drives', 'RPI-RP2'); os.makedirs(drive)
    zipf = os.path.join(tmp, 'zip', 'VRX-414.zip'); os.makedirs(os.path.dirname(zipf))
    subprocess.check_call(['node', '-e', '''const fs=require("fs"); const notes="----------------- Version history ------------------\\n\\n4.14 Dec 1 2026\\n\\tWalk test entry for 4.14\\n";
fs.writeFileSync(process.argv[1], require(process.argv[3]).make([{name:"VRX-414\\\\VRX-414.elf",bytes:Buffer.alloc(1000,7)},{name:"VRX-414\\\\VRX-414.uf2",bytes:fs.readFileSync(process.argv[2])},{name:"VRX-414\\\\VRX_Release_Notes.txt",bytes:Buffer.from(notes)}]));''',
        zipf, fw, os.path.join(HERE, '..', 'app', 'fwzip.js')])
    open(os.path.join(drive, 'INFO_UF2.TXT'), 'w').write('UF2 Bootloader v3.0\nModel: Raspberry Pi RP2\nBoard-ID: RPI-RP2\n')
    drive2 = os.path.join(tmp, 'drives', 'RPI-RP2 1'); os.makedirs(drive2)
    open(os.path.join(drive2, 'INFO_UF2.TXT'), 'w').write('UF2 Bootloader v3.0\nModel: Raspberry Pi RP2\nBoard-ID: RPI-RP2\n')
    pf = os.path.join(tmp, 'port')
    env = dict(os.environ, VRX_UF2_DIRS=drive + os.pathsep + drive2)
    srv = subprocess.Popen(['node', os.path.join(HERE, '..', 'app', 'server.js'), '--no-open', '--port', '0', '--simulate', '2',
                            '--data', tmp, '--port-file', pf, '--log', os.path.join(tmp, 'app.log')], env=env)
    code = 1
    try:
        for _ in range(100):
            if os.path.exists(pf) and open(pf).read().strip(): break
            time.sleep(0.1)
        url = 'http://127.0.0.1:%s/' % open(pf).read().strip()
        async with async_playwright() as p:
            b = await p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
            pg = await b.new_page(viewport={'width': 1300, 'height': 900})
            picks = [zipf, fw]
            async def pick(): await pg.locator('input[type=file]').set_input_files(picks.pop(0) if len(picks) > 1 else picks[0])
            await pg.expose_function('__vrxPick', pick)
            await pg.add_init_script(path=os.path.join(HERE, 'ui_walk.js'))
            await pg.goto(url)
            text = await pg.evaluate('window.__vrxWalk({ pickVia: "exposed" })')
            print(text)
            code = 0 if 'WALK DONE: 0 failed' in text else 1
            await b.close()
    finally:
        srv.terminate()
        if code: print(open(os.path.join(tmp, 'app.log')).read()[-2000:])
    sys.exit(code)

asyncio.run(main())
