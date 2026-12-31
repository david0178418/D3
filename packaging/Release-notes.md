**0.7.0 is a manual-install preview.** It uses a new workspace format. There is no migration from the published 0.6.0 preview or 0.5.0. Keep your existing installation, browser profile, data and private backups. Quit D3 from the tray before switching versions.

The packaged preview starts a separate workspace in `~/.local/share/d3-preview-0.7`. If you set `D3_HOME`, unset it or choose a fresh private directory. The preview companion now requires protocol 4 and data format 6. Use a separate browser profile if you used the earlier format. Keep any unsynced edits in the original profile. Pair devices again and issue new invitations for the new workspace.

## What's new

- Ask for an independent app in a private workspace and D3 can build it in one conversation turn. Review private inputs and proposed edits before applying changes.
- Follow live ChatGPT replies, commentary when available, app generation stages and elapsed time. Stop a request while it runs.
- Start a conversation from the simplified composer. Find model settings and optional design review under **Advanced**.
- Save uploads as reusable apps without sending them to AI. Try starter views and reuse saved files in later requests.
- See a clear version mismatch message when a desktop and companion cannot sync. D3 also handles complete ChatGPT streams that arrive without a content type.

## Install

- **Windows x64** — Download and run `D3-windows-x64.exe`. The portable launcher has no Windows publisher signature. Windows may warn or block it. Updates require manual installation.
- **Linux x64** — Download `D3-linux-x64.AppImage`, make it executable and launch it. Future signed AppImage updates can install automatically.
- The two `.sig` files are detached update signatures. You only need the application for your platform to run D3.

## Connect another device

1. On your desktop, open **Settings → Managed access**, sign in and confirm the matching code.
2. Turn on **Allow managed remote access**. Cloudflare carries the remote traffic and can read it at the edge.
3. Open the companion on your other device and sign in with the same account. Keep a desktop awake and connected to reach uncached content.

Closing the desktop window keeps D3 running in the tray. Use **Quit D3** in Settings or the tray to stop it.
