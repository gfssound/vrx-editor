// The Mac port scan (ioreg): a VRX behind a USB hub must get its own name and serial, not the hub's.
'use strict';
const { parseIoreg } = require('../app/ports');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

// Shaped like `ioreg -r -c IOUSBHostDevice -l -w0`: the hub's subtree holds the VRX, and -r prints the VRX
// again as its own tree.
const VRX_BEHIND_HUB = `+-o USB2.1 Hub@01100000  <class IOUSBHostDevice, id 0x100000a1b, registered, matched, active, busy 0 (5 ms), retain 30>
  | {
  |   "USB Product Name" = "USB2.1 Hub"
  |   "USB Vendor Name" = "GenesysLogic"
  |   "idVendor" = 1507
  | }
  |
  +-o VRX@01110000  <class IOUSBHostDevice, id 0x100000a2c, registered, matched, active, busy 0 (3 ms), retain 28>
  | | {
  | |   "USB Product Name" = "VRX"
  | |   "USB Vendor Name" = "Zaxcom"
  | |   "USB Serial Number" = "E661A104C384542B"
  | | }
  | |
  | +-o IOUSBHostInterface@0  <class IOUSBHostInterface, id 0x100000a2f, registered, matched, active, busy 0 (0 ms), retain 7>
  | | +-o AppleUSBACMControl  <class AppleUSBACMControl, id 0x100000a33, registered, matched, active, busy 0 (0 ms), retain 6>
  | +-o IOUSBHostInterface@1  <class IOUSBHostInterface, id 0x100000a30, registered, matched, active, busy 0 (0 ms), retain 7>
  |   +-o AppleUSBACMData  <class AppleUSBACMData, id 0x100000a35, registered, matched, active, busy 0 (0 ms), retain 8>
  |     +-o IOModemSerialStreamSync  <class IOModemSerialStreamSync, id 0x100000a37, registered, matched, active, busy 0 (0 ms), retain 5>
  |       +-o IOSerialBSDClient  <class IOSerialBSDClient, id 0x100000a38, registered, matched, active, busy 0 (0 ms), retain 6>
  |           {
  |             "IOTTYDevice" = "usbmodem1101"
  |             "IOCalloutDevice" = "/dev/cu.usbmodem1101"
  |             "IODialinDevice" = "/dev/tty.usbmodem1101"
  |           }
  |
  +-o USB Receiver@01120000  <class IOUSBHostDevice, id 0x100000a40, registered, matched, active, busy 0 (2 ms), retain 20>
    {
      "USB Product Name" = "USB Receiver"
      "USB Vendor Name" = "Logitech"
    }

+-o VRX@01110000  <class IOUSBHostDevice, id 0x100000a2c, registered, matched, active, busy 0 (3 ms), retain 28>
  | {
  |   "USB Product Name" = "VRX"
  |   "USB Vendor Name" = "Zaxcom"
  |   "USB Serial Number" = "E661A104C384542B"
  | }
  |
  +-o IOUSBHostInterface@1  <class IOUSBHostInterface, id 0x100000a30, registered, matched, active, busy 0 (0 ms), retain 7>
    +-o AppleUSBACMData  <class AppleUSBACMData, id 0x100000a35, registered, matched, active, busy 0 (0 ms), retain 8>
      +-o IOModemSerialStreamSync  <class IOModemSerialStreamSync, id 0x100000a37, registered, matched, active, busy 0 (0 ms), retain 5>
        +-o IOSerialBSDClient  <class IOSerialBSDClient, id 0x100000a38, registered, matched, active, busy 0 (0 ms), retain 6>
            {
              "IOCalloutDevice" = "/dev/cu.usbmodem1101"
            }

+-o VRX@00100000  <class IOUSBHostDevice, id 0x100000b10, registered, matched, active, busy 0 (3 ms), retain 28>
  | {
  |   "USB Product Name" = "VRX"
  |   "USB Vendor Name" = "Zaxcom"
  |   "USB Serial Number" = "E661A104C375482D"
  | }
  |
  +-o IOUSBHostInterface@1  <class IOUSBHostInterface, id 0x100000b13, registered, matched, active, busy 0 (0 ms), retain 7>
    +-o AppleUSBACMData  <class AppleUSBACMData, id 0x100000b15, registered, matched, active, busy 0 (0 ms), retain 8>
      +-o IOModemSerialStreamSync  <class IOModemSerialStreamSync, id 0x100000b17, registered, matched, active, busy 0 (0 ms), retain 5>
        +-o IOSerialBSDClient  <class IOSerialBSDClient, id 0x100000b18, registered, matched, active, busy 0 (0 ms), retain 6>
            {
              "IOCalloutDevice" = "/dev/cu.usbmodem101"
            }
`;

const list = parseIoreg(VRX_BEHIND_HUB);
const by = (p) => list.find((d) => d.path === p) || {};
ok(list.length === 2, 'two ports, each once: ' + JSON.stringify(list.map((d) => d.path)));
ok(by('/dev/cu.usbmodem1101').vendor === 'Zaxcom' && by('/dev/cu.usbmodem1101').product === 'VRX', 'VRX behind a hub keeps its own name, not the hub\'s: ' + JSON.stringify(by('/dev/cu.usbmodem1101')));
ok(by('/dev/cu.usbmodem1101').serial === 'E661A104C384542B', 'and its own serial');
ok(by('/dev/cu.usbmodem101').vendor === 'Zaxcom' && by('/dev/cu.usbmodem101').serial === 'E661A104C375482D', 'VRX plugged in directly: ' + JSON.stringify(by('/dev/cu.usbmodem101')));
ok(parseIoreg('').length === 0, 'nothing plugged in');

console.log(fails ? fails + ' FAILED' : 'all Mac port checks pass');
process.exit(fails ? 1 : 0);
