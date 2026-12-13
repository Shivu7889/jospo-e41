# Jospo Background Scanner Bridge

Use this lightweight local agent so your barcode / QR scanning machine keeps working **even when**:
- You switch to another browser tab,
- You switch to another desktop / app (Tally, Excel, WhatsApp, etc.), or
- You close the Dispatch browser tab and reopen it later (missed scans stay saved on disk in `~/.jospo-scanner-queue.json` and auto-load as soon as Dispatch opens).

## Setup (One-Time)
1. **Put your scanner gun in USB Virtual COM / Bluetooth SPP Serial mode** (scan the `USB-COM` / `SPP` setup barcode in your scanner's manual — instead of USB HID Keyboard mode).
2. **Start the Background Agent** (requires Node.js installed on the computer):
   - **Mac:** Double-click `Start-Jospo-Scanner-Mac.command` (or run `node scanner-bridge/jospo-scanner-bridge.mjs`).
   - **Windows:** Double-click `Start-Jospo-Scanner-Windows.bat`.
3. Open **New Dispatch → Scan Box** on the website — it connects automatically (`🟢 Desktop Bridge Active`), lets you pick the COM / USB port once, and keeps receiving every scan in the background!
