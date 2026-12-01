# VRX Editor

A desktop app for editing Zaxcom VRX receivers over USB, on Mac, Windows and Linux, without the GuiBridge:
channels (frequency, delay, voting, enable), unit names and every setting Zaxcom's own VRX app offers, for one VRX
or several at once, with Compare and Presets. Same screens as the VRX page of the GuiBridge redesign.

Not made by Zaxcom and contains no Zaxcom code. The USB messages were worked out from what Zaxcom's VRX app sends
(see [docs/usb-protocol.md](docs/usb-protocol.md)). Before trusting it on set, write to one VRX and check the unit itself.

## Download

Get the newest version from the [Releases page](https://github.com/gfssound/vrx-editor/releases/latest):

| Computer | Download | Install |
|---|---|---|
| Mac with Apple Silicon (M1 and later) | `VRX-Editor-<version>-AppleSilicon.dmg` | Open it, drag VRX Editor onto Applications. First time: System Settings › Privacy & Security › Open Anyway. |
| Mac with Intel | `VRX-Editor-<version>-Intel.dmg` | Same as above. |
| Windows 10/11, 64-bit | `VRX-Editor-<version>-Windows.zip` | Unzip the whole folder, double-click `VRX Editor/VRX Editor.exe` (More info › Run anyway the first time). `Install shortcuts.bat` adds Start menu and desktop shortcuts. |
| Linux, x86_64 | `VRX-Editor-<version>-x86_64.AppImage` | `chmod +x` it, run it once with `--setup-usb` (USB permission), then double-click. `--install-menu` adds a menu entry. |

Nothing else needs installing: each download carries what it needs to run.

## Using it

- Quit Zaxcom's VRX app first: only one program can use a VRX's USB port at a time.
- Plug in a VRX and open VRX Editor. Each VRX is read when it appears and every 5 s after that.
- Change what you need, then **WRITE**. Each unit is written, read back and compared; "Last written at…" means every unit confirmed it.
- Try it without a VRX: start it with `--simulate` (Mac: hold Option while opening it).
- If a VRX isn't found by name, `app.log` lists every serial port seen; start it with `--serial /dev/ttyACM0` (Linux), `--serial COM5` (Windows) or `--serial /dev/cu.usbmodem…` (Mac).

| | Presets, settings and `app.log` |
|---|---|
| Mac | `~/Library/Application Support/VRX Editor` (View › Show Log in Finder) |
| Windows | `%APPDATA%\VRX Editor` (VRX Editor › Show Log File) |
| Linux | `~/.config/vrx-editor` |

## Firmware updates

The Firmware tab installs Zaxcom's VRX firmware (`VRX-<version>.uf2`, e.g. `VRX-414.uf2` = 4.14):
choose the file, start the VRX in update mode (hold A/B and * within 3 s of turning it on), then Install.
In update mode a VRX is its RP2040 chip's own boot drive, named `RPI-RP2` (INFO_UF2.TXT `Board-ID: RPI-RP2`);
VRX Editor writes only to such a drive, and only a file that passed its check (all blocks present, RP2040 family).
After the copy the chip restarts by itself; when the VRX is read again its reported version is compared with the file's.
VRX Editor never contains Zaxcom firmware: you download it from Zaxcom.

## Making a release

Every push to `main` is a release: `.github/workflows/release.yml` gives it the next version number (one more than the
newest release, or `app/package.json`'s version if that's higher, so change package.json only for a bigger step like
0.2.0), builds every download on GitHub's own machines, starts each one with simulated units to check it, and publishes
"VRX Editor <version>" only if every platform passed. Release notes come from that version's section of
`RELEASE_NOTES.md`, or else from the first lines of the commit messages since the last release, so write those for users.

## Updates

Installed copies (0.1.5 and newer) update themselves, after Card Pull's updater (`app/update.js`):
- Every build has a stamp, `build.json` (`version`, `commit`, `kind`), written by the build scripts.
- About 3 s after it starts, and from File › Check for Updates, the app asks GitHub for the newest release
  (`api.github.com/repos/gfssound/vrx-editor/releases/latest`, no sign-in). A higher version opens the update window
  (once per session) with What's new: the notes of every release newer than this copy.
- Update Now downloads this computer's file from that release (`…-macOS-AppleSilicon.zip`, `…-macOS-Intel.zip`,
  `…-Windows.zip` or `…-x86_64.AppImage`), starts a small helper that outlives the app, and closes the app. The helper
  waits for it to quit, swaps the files (the old copy is put back if that fails) and opens the new copy. Settings and
  presets are kept outside the app's files.
- It waits while a write or a firmware copy is running. When a copy can't replace itself (a Mac app opened outside
  Applications, a folder it can't write to, a Linux copy that isn't the AppImage) it opens the download page instead.
- Tests: `node test/update_test.js` (a stand-in GitHub and this computer's real helper on a stand-in app; runs on Mac,
  Windows and Linux), `python3 test/update_ui_test.py` (the whole update in a browser, Linux).

## How it's built

```
app/            the editor: server.js (Node 18+), vrx.js (USB protocol), ports.js (finding VRX units), sim.js (simulated units),
                firmware.js (update drives and copying), uf2.js (firmware file check, also used by the page), public/ (the page)
web/            page sources (New-VRX, TopBar, Firmware); python3 tools/build_page.py rebuilds app/public from them
                web/prototype/vrx-sim-link.js: simulated units and drives for the prototype canvas (not in the app)
art/            the app icon's source (vrx-editor-icon.svg); mac/icon-1024.png is rendered from it
mac/            Build VRX Editor.command (makes the .app and .dmg on any Mac) and window.js (the app's own window)
desktop/main.js the window for Windows and the Linux AppImage (Electron)
windows/        files that go next to the app in the Windows zip
tools/          build_windows.sh, build_appimage.sh, release_notes.js, build_page.py
test/           trace_test.js (protocol against captured frames), windows_ports_test.js, smoke.js (a built app with simulated units), fake_vrx_pty.py, ui_test.py
```

- **Server:** `node app/server.js [--port 8095] [--no-open] [--simulate [n]] [--serial …] [--any-usb] [--data dir] [--log file]`, plain Node with no packages on Mac and Linux. API: `/api/state`, `POST /api/write` (writes, waits 1 s, re-reads and compares), `PUT /api/presets`, `/api/log`, `/api/ping`.
- **Finding units:** Mac: the USB device tree (`ioreg`), maker Zaxcom or product VRX. Linux: `/dev/serial/by-id`. Windows: COM ports from the registry, and the product name each USB device reports (PowerShell), when the port list changes.
- **Serial:** Mac and Linux: `stty` raw mode and a small shell helper. Windows: the [serialport](https://serialport.io) package, carried inside the Windows app.
- **Mac app:** `mac/window.js` (JavaScript for Automation, compiled with `osacompile`) starts the server and shows the page in a WebKit window. The builder downloads the official Node.js from nodejs.org, checks it against the published checksums and puts it in the app (`VRX_MAC_ARCH=arm64|x64` for one kind of Mac only).
- **Windows and Linux:** Electron 33 runs the server as plain Node and shows the page in its own window, like Nova Relay.

Tests: `node test/trace_test.js test/traces/trace-1.txt`, `node test/trace_test.js test/traces/trace-2.txt 2`,
`node test/windows_ports_test.js`, `node test/firmware_test.js`, `node test/update_test.js`, `node test/smoke.js --server app` (all run by `.github/workflows/tests.yml` on Linux, Mac and Windows).
