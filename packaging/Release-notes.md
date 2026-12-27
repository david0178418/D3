D3 keeps your workspace on your computer. This release includes the browser companion, desktop pairing, selective sync and offline work. The desktop bundles the connector for managed remote access.

**Upgrading from 0.4 or earlier** — Finish syncing browser edits or export a private recovery file with the old client before upgrading. Install this release manually on all desktops. Pair devices again and create new invitations. Earlier browser copies and pending edits stay in the old storage.

## Install

- **Windows x64** — Download and run `D3-windows-x64.exe`. The portable launcher has no Windows publisher signature. Windows may warn or block it. Updates require manual installation.
- **Linux x64** — Download `D3-linux-x64.AppImage`, make it executable and launch it. Future signed AppImage updates can install automatically.
- The two `.sig` files are detached update signatures. You only need the application for your platform to run D3.

## Connect another device

1. On your desktop, open **Settings → Managed access**, sign in and confirm the matching code.
2. Turn on **Allow managed remote access**. Cloudflare carries the remote traffic and can read it at the edge.
3. Open the companion on your other device and sign in with the same account. Keep a desktop awake and connected to reach uncached content.

Closing the desktop window keeps D3 running in the tray. Use **Quit D3** in Settings or the tray to stop it.
