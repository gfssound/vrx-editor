// Prints the release notes for one version: its section of RELEASE_NOTES.md, or else the commit messages since the
// last release (one per line, from a file), then how to install each download. The app's update window shows the
// part before "### Downloads", so that part is written for users.
//   node tools/release_notes.js 0.1.5 [changes.txt]
'use strict';
const fs = require('fs'), path = require('path');
const v = process.argv[2] || require('../app/package.json').version;
const md = fs.readFileSync(path.join(__dirname, '..', 'RELEASE_NOTES.md'), 'utf8');
const m = md.split(/^## /m).find((s) => s.startsWith(v + '\n') || s.startsWith(v + ' '));
let notes = m ? m.slice(m.indexOf('\n') + 1).trim() : '';
if (!notes && process.argv[3]) {
  const changes = fs.readFileSync(process.argv[3], 'utf8').split('\n').map((l) => l.trim())
    .filter((l) => l && !/^(Merge |Release |Co-Authored-By)/i.test(l));
  notes = changes.length ? changes.map((l) => '- ' + l).join('\n') : '- Small fixes.';
}
console.log(`${notes}

### Downloads
Already have VRX Editor 0.1.5 or newer? It offers this update by itself (or use File › Check for Updates). Otherwise:
- **Mac:** Apple menu › About This Mac says Apple M… → \`VRX-Editor-${v}-AppleSilicon.dmg\`, or Intel → \`VRX-Editor-${v}-Intel.dmg\`. Open it and drag VRX Editor onto Applications. The first time, macOS says it can't check the app: System Settings › Privacy & Security › **Open Anyway**. (The \`-macOS-…zip\` files are what installed copies download to update themselves.)
- **Windows 10/11 (64-bit):** \`VRX-Editor-${v}-Windows.zip\`. Unzip the whole folder, open "VRX Editor" and double-click **VRX Editor.exe**. If Windows says it protected your PC: More info › Run anyway. "Install shortcuts.bat" adds Start menu and desktop shortcuts.
- **Linux (x86_64):** \`VRX-Editor-${v}-x86_64.AppImage\`. Make it executable (\`chmod +x\`), then once run \`./VRX-Editor-${v}-x86_64.AppImage --setup-usb\` so you can use a VRX's USB port, and double-click it. \`--install-menu\` adds it to the applications menu.

Quit Zaxcom's VRX app first: only one program can use a VRX's USB port at a time. Try any version without a VRX by starting it with \`--simulate\` (on a Mac, hold Option while opening it).

Not made by Zaxcom and contains no Zaxcom code. Before trusting it on set, write to one VRX and check the unit itself.`);
