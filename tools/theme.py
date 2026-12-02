#!/usr/bin/env python3
"""Daylight mode for VRX Editor's screens.

The screens are written with plain colours (the dark look). This makes each colour switchable: every #rrggbb in an
inline style, a <style> block or the component's script becomes var(--c-rrggbb, #rrggbb), which is still the dark colour
unless the page has data-theme="light", where the LIGHT table below takes over. SVG fill/stroke attributes and
data-props are left alone (CSS variables don't work there).

  python3 tools/theme.py web/New-VRX.dc.html web/TopBar.dc.html web/Firmware.dc.html   (safe to run again)

Run it after editing a screen; build_page.py checks that nothing was missed."""
import re, sys

# dark colour -> daylight colour. Colours not listed stay the same in both modes.
LIGHT = {
    # backgrounds and borders
    '1a1b1d': 'eef0f3', '15161a': 'dfe2e7', '0d0e10': 'c3c8cf', '1b1c1f': 'f7f8fa', '1c1e21': 'dde1e6', '1d1f22': 'ffffff',
    '222326': 'ffffff', '24262a': 'e3e6ea', '26282b': 'ffffff', '2a2c30': 'e9ecef', '33363b': 'd5d9df', '33373d': 'dfe3e8',
    '34373b': 'f1f3f5', '34373c': 'f7f8fa', '3a3d44': 'c9ced5', '45484d': 'c3c8cf', '4a4f57': 'ffffff', '50545a': 'b9bfc7',
    '6b7077': '8a9099',
    # text
    '6f757e': '6b717a', '8d929a': '5b616a', 'b9bdc4': '4a5058', 'c9ccd1': '3a3f46', 'd6d9de': '33373d', 'd9dce0': '2c3036',
    'e2e4e8': '1b1d21', 'eceef1': '16181b', 'ffffff': '111214',
    # accent blue: "Ocean" in daylight mode (Ferris, Dec 1), with white text on it (--vx-on-accent below)
    '00d2ff': '0091c2', '00a9cc': '007fae', '0090b0': '006f99', '102a33': 'dff6fd', 'bff3ff': '035466',
    # red
    'ff5c5c': 'e04848', 'ff4d4d': 'd93030', 'ff5a5a': 'd93a3a', 'ff6b6b': 'd64545', 'ff8a8a': 'b42323', 'ffb3b3': '9e1f1f',
    'ffc4c4': '8f1d1d', 'ffd9d9': '7a1a1a', '3a1414': 'fde8e8', '4a1717': 'f9d6d6', '2a1a1a': 'fdeeee', '6b3434': 'e8a5a5',
    '8a2b2b': 'd97a7a',
    # green
    '3ddc6a': '1f9d4a', '6fdc8f': '17803b', '7ee2a0': '17803b', 'a6f0bd': '136b31', 'd8ffe4': '0f5a29', '3f7a52': '8fcca3',
    '2f8f4e': '2f9e58', '12351f': 'e3f6ea', '1b2a20': 'eaf7ef',
    # amber
    'f5b51c': 'a86f00', 'f5c55c': '8a5d00', 'f5dfa6': '6b4a00', 'ffe7a8': '5c3f00', '8a6a1c': 'd9b25c',
}

HEX = re.compile(r'(?<![\w-])#([0-9a-fA-F]{6})\b')
WRAPPED = re.compile(r'var\(--c-[0-9a-f]{6}, #[0-9a-fA-F]{6}\)')

def wrap(text):
    # leave colours that are already wrapped alone (so this can run again)
    keep = []
    def protect(m):
        keep.append(m.group(0)); return '\x00%d\x00' % (len(keep) - 1)
    text = WRAPPED.sub(protect, text)
    text = HEX.sub(lambda m: 'var(--c-%s, #%s)' % (m.group(1).lower(), m.group(1).lower()), text)
    return re.sub(r'\x00(\d+)\x00', lambda m: keep[int(m.group(1))], text)

def css():
    rules = ''.join('--c-%s:#%s;' % (k, v) for k, v in sorted(LIGHT.items()))
    return ':root[data-theme="light"]{color-scheme:light;--vx-on-accent:#ffffff;' + rules + '}'

THEME_START, THEME_END = '/* daylight mode (tools/theme.py) */', '/* end daylight mode */'

def convert(src):
    out = src
    # 1. inline styles
    out = re.sub(r'style="([^"]*)"', lambda m: 'style="' + wrap(m.group(1)) + '"', out)
    # 2. <style> blocks (the helmet), with the daylight table added once
    def style_block(m):
        body = m.group(2)
        body = re.sub(re.escape(THEME_START) + r'.*?' + re.escape(THEME_END) + r'\n?', '', body, flags=re.S)
        return m.group(1) + wrap(body) + THEME_START + css() + THEME_END + '\n' + m.group(3)
    out = re.sub(r'(<style>\n?)(.*?)(</style>)', style_block, out, count=1, flags=re.S)
    # 3. the component's script (colours chosen in renderVals)
    def script(m):
        return m.group(1) + wrap(m.group(2)) + m.group(3)
    out = re.sub(r'(<script type="text/x-dc" data-dc-script[^>]*>)(.*?)(</script>)', script, out, flags=re.S)
    return out

def unwrapped(src):
    """Colours a screen still uses without a daylight version (for build_page.py's check)."""
    left = []
    for m in re.finditer(r'style="([^"]*)"', src):
        left += [h for h in HEX.findall(WRAPPED.sub('', m.group(1)))]
    sm = re.search(r'<script type="text/x-dc" data-dc-script[^>]*>(.*?)</script>', src, re.S)
    if sm: left += HEX.findall(WRAPPED.sub('', sm.group(1)))
    return sorted(set(h.lower() for h in left))

if __name__ == '__main__':
    for p in sys.argv[1:]:
        s = open(p, encoding='utf-8').read()
        t = convert(s)
        open(p, 'w', encoding='utf-8').write(t)
        print(p, 'colours left plain:', unwrapped(t) or 'none')
