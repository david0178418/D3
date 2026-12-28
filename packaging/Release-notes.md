**0.6.0 is a manual-install preview.** Keep your 0.5.0 installation and data. Finish syncing pending edits with the matching old client before switching. Quit D3 from the tray and save the new download in a separate folder. Run one version at a time.

The packaged preview starts a separate workspace in `~/.local/share/d3-preview-0.6`. If you set `D3_HOME`, unset it or choose a new empty directory. Use a separate browser profile, pair devices again and create new invitations. There is no migration from earlier previews. Keep the original browser profile and private backups. The 0.6.0 companion cannot sync with 0.5.0 desktops.

## What's new

- Find your apps in **Apps** even after deleting the conversation that created them. Star favorites and switch between named views.
- Start a fresh conversation or use **Ask D3** inside an app to ask about it or propose changes.
- Try Grocery Lists and To-do List with example data, customize a template privately or create an independent copy.
- Review changes to an existing app, keep its records and recover earlier layouts. Review conflicting edits after reconnecting.

## Install

- **Windows x64** — Download and run `D3-windows-x64.exe`. The portable launcher has no Windows publisher signature. Windows may warn or block it. Updates require manual installation.
- **Linux x64** — Download `D3-linux-x64.AppImage`, make it executable and launch it. Future signed AppImage updates can install automatically.
- The two `.sig` files are detached update signatures. You only need the application for your platform to run D3.

## Connect another device

1. On your desktop, open **Settings → Managed access**, sign in and confirm the matching code.
2. Turn on **Allow managed remote access**. Cloudflare carries the remote traffic and can read it at the edge.
3. Open the companion on your other device and sign in with the same account. Keep a desktop awake and connected to reach uncached content.

Closing the desktop window keeps D3 running in the tray. Use **Quit D3** in Settings or the tray to stop it.
