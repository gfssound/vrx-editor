# VRX Editor release notes

Each version's section is put on its GitHub release page by `.github/workflows/release.yml`, and the app's update window shows it (up to the Downloads part). A version without a section gets the first lines of its commit messages instead.

## 0.1.12
- **Firmware installs one VRX at a time.** Install (or INSTALL ON ALL) puts every other VRX in the queue, and each starts when the one before it finishes. Copying several at once through one hub could stall, and a VRX in update mode runs on USB power, so a stalled one can't be unplugged without leaving it unable to start.
- **No more "Install on each VRX as it appears".** Nothing installs until you click Install.
- **If a copy stops partway**, the message now says to leave that VRX plugged in (unplugging it loses the power it's running on) and install on it again when it shows up a minute later.
- **The Firmware tab remembers the firmware you chose.** It's kept on your computer and is still there after switching tabs, quitting and reopening, or updating the app, until you choose a different one (it says "kept from last time"). Only a file that passed its check is kept.

## 0.1.11
- **Fixed: installing on five or more VRXs at once could freeze the firmware install.** A VRX drive that stops responding mid-copy tied up the few background workers the app uses for files, so every other copy, and the search for new VRXs in update mode, waited forever. Now at most **three copies run at a time** (six at once through one hub ran at a third of the speed and three hung); the rest show **Queued** and start as others finish. Each copy runs on its own, a copy that makes no progress for 30 s is stopped and reported ("This VRX stopped taking data…" with what to do), the others carry on, and quitting the app stops any copy still running.
- **Firmware tab, several VRXs in update mode:** they're shown as compact tiles side by side, each with a big Install button, so they all fit on screen. A new **INSTALL ON ALL** button installs on every VRX that's ready in one click. With one VRX the card is as before.

## 0.1.10
- **"Install on each VRX as it appears" keeps going.** On a Mac, a VRX in update mode often mounts at a name an earlier one used (RPI-RP2, RPI-RP2 1…), and those were being skipped as already done. Each VRX in update mode now counts as new, however its drive is named.
- **Presets can be renamed.** In Presets, pick one and change its name in the box under the list, then Rename. Its settings stay as they are.
- **Writing is much faster with several VRXs.** Write to All and Write to Selected now send to every unit at the same time instead of one after another, and read each one back as soon as it confirms (six units: about half a second, before about 7 s).
- **A VRX that stops answering no longer holds everything up.** Seen with six units on one hub: one VRX went silent until it was unplugged, and every write waited about 15 s on it. Now VRX Editor reopens its connection once (which brings it back if it can), and if it stays silent it's marked "Not answering: unplug it and plug it back in" and writes skip it straight away, naming it in the result.
- Firmware tab: after the copy, it now says the VRX is restarting with the new firmware and comes back by itself (checked with real VRXs through a USB hub). Turning a VRX off and on is only needed if it isn't back within a minute.

## 0.1.9
- **Mac: a VRX plugged in through a USB hub is recognised straight away.** Before, its port was sometimes taken for the hub's (e.g. "GenesysLogic USB2.1 Hub") and the VRX only showed up a scan or more later.
- Firmware tab: a VRX in update mode is shown as **VRX in Update Mode**.
- **Compare compares against the editor.** Any unit setting that isn't what's in the editor is highlighted, each unit's name says how many differ (or "matches editor"), and Only Differences shows those rows. Works with one unit connected too.

## 0.1.8
- **Mac: one File menu.** The menu bar is now File · Edit · View · Window, each once. The Mac app's leftover empty menus (a second File and View, Format, Help, and Settings…) are gone. File has About, Check for Updates and Close Window (⌘W).
- Every release now also checks the menu bar itself: no menu twice, and every item where it belongs.

## 0.1.7
- **Choose Zaxcom's firmware download as it is.** On the Firmware tab, Choose firmware… takes the .zip straight from Zaxcom (VRX-414.zip): VRX Editor takes the .uf2 and the release notes out of it, leaves the rest, checks the zip isn't damaged, and shows what's new. A bare .uf2 still works too.
- **Mac: the chosen file is used.** In 0.1.6 the Open window appeared, but the file you picked was ignored. Fixed, and checked on every release by choosing files in the real Open window.

## 0.1.6
- **Mac: "Choose .uf2 file…" opens the file window again.** In the Mac app it did nothing; Windows and Linux weren't affected.
- **Mac: File › Check for Updates and View › Daylight Mode no longer close the app.**
- **Mac: View › Reload (⌘R) works.** It did nothing before. And if the window's page ever stops (a WebKit crash), it now loads again by itself instead of going blank.
- Every release is now checked by opening each download's real window (Mac Apple Silicon, Mac Intel, Windows, Linux) and going through every tab, button, pop-up, menu item and pathway (writes, presets, names, firmware install, updates) with simulated units, before it's published.

## 0.1.5
- **Updates by itself.** From this version on, VRX Editor checks GitHub when it starts and offers each new version, with what's new. Update Now downloads it, closes, swaps itself and opens again; your presets and settings stay. Also File › Check for Updates. (0.1.4 and older need this one download by hand.)
- **Write to All, or Write to Selected:** Write to Selected opens a list of the connected units to tick; the others keep their own settings.
- **Daylight mode:** the sun button in the top bar, or View › Daylight Mode.
- **File › About VRX Editor** (the "not made by Zaxcom" line moved there from the top bar).
- **New: Firmware tab.** Install VRX firmware from Zaxcom (the .uf2 file) on one VRX or several:
  1. Choose the .uf2 file. VRX Editor checks it straight away: every block present and undamaged, made for the VRX's chip (Raspberry Pi RP2040), and the version from its name (VRX-414.uf2 = 4.14). Pick Zaxcom's VRX_Release_Notes.txt with it to see what's new in that version.
  2. Start the VRX in update mode: turn it on holding A/B and * within 3 seconds. Your computer shows it as a drive called RPI-RP2 (the chip's own name; it can't be changed).
  3. Install. VRX Editor copies the file to that drive only, with progress. The drive disappears by itself when it's done (ignore any "not ejected properly" warning).
  4. When the VRX is back, VRX Editor reads it and shows "Updated: 4.12 → 4.14", or says the update didn't take.
  "Install on each VRX as it appears" does a whole box of VRXs one after another. On a Mac, the first install asks to let VRX Editor use removable volumes: allow it.
- **New app icon:** three receivers in a row.
- Every VRX's firmware version is shown on the Firmware tab.

## 0.1.3
- First release on GitHub, with ready-made downloads for Mac (Apple Silicon and Intel), Windows and Linux.
- **New: Windows version** (Windows 10/11, 64-bit): its own window, nothing to install. VRX units are found by the name they report over USB; app.log lists every COM port seen, and `--serial COM5` picks one by hand.
- **Linux AppImage** now has its own window (like Nova Relay's), so it no longer needs Chrome or Chromium installed. `--setup-usb` and `--install-menu` as before (`--add-to-menu` still works).
- **Mac:** the app carries the official Node.js for its kind of Mac, so nothing else is needed. The red note in the header now says when a VRX port can't be used (no permission, or in use by another app).

## 0.1.2
- Linux version (tar.gz and AppImage). Port problems shown in the header.

## 0.1.1
- Every setting and option Zaxcom's VRX app offers.

## 0.1.0
- First Mac version.
