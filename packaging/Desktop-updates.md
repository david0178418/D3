# Desktop operation and updates

## Settings

D3 keeps the host running when you close the window. Launch D3 again or use **Open D3** in the tray. Clear **Keep D3 running in the tray** to get a quit confirmation when closing the window. **Quit D3** disconnects devices and interrupts running tasks.

By default, a desktop with managed access enabled starts in the tray at OS login. **Start silently at login** overrides this independently. Choose **Follow managed access** to return to the default. D3 uses a per-user Windows startup entry or a Linux XDG autostart entry. It runs only after login. Use an absolute path for a custom `D3_CLOUDFLARED`. The entry stores the profile and routing options, never account credentials. If you move a portable application, open its new location once to refresh the entry.

Preferences are local to this installation in `desktop-settings.json` under `D3_HOME`. The portable executable and AppImage support login and update installation. Development and extracted builds can still use tray mode.

## Updating

D3 checks the latest stable release on GitHub one minute after startup and every six hours thereafter. Automatic checks, downloads and installation share one opt-out. **Check for updates** and **Install now** remain available when automatic updates are off. **Postpone 24 hours** delays automatic installation across restarts.

Automatic restart requires a hidden window and five minutes without activity. D3 waits for a recent renderer report, drafts and pending desktop writes to clear, and active requests, AI work and synchronization to finish. It rechecks immediately before stopping. **Install now** skips the tray and delay requirements while still waiting for active work to finish.

The updater requires write access beside the launcher and sufficient space for the download, helper, new executable and previous executable. It stages files under `D3_HOME/desktop-update` and in a private sibling directory beside the launcher. It replaces the portable file at the same path after shutdown and restarts with the same profile and connection settings. Normal startup reopens local stores and reconnects compatible peers. An incompatible peer stays paused until its version is compatible.

An interrupted or unverifiable download leaves the current executable in place. Check again to retry. If the replacement exits before the new host acknowledges startup, the helper restores the previous launcher and tries to reopen it. If startup stalls, the helper keeps the backup in the adjacent `.d3-update-*` directory. Quit all instances before recovering that file manually. A launcher backup does not roll back workspace data.

## Release prerequisites

This preview has no pinned release key. It can check for newer versions but cannot install unsigned packages. Keep development and pull-request builds independent of private signing material.

1. Before enabling updates, embed the trusted Ed25519 public key in SPKI PEM format in the `ed25519` field of `packaging/update-public-key.json`. Distribute this first trusted build manually. Only a public key belongs in the repository.
2. Complete [Windows signing and publisher verification](https://github.com/david0178418/D3/issues/4) before producing Windows updates. Sign and timestamp the Windows application and final portable launcher. The updater requires valid Authenticode signatures on the installed and candidate launchers with the same publisher subject. Moving from an unsigned launcher to a signed launcher requires manual installation.
3. In a trusted release environment, produce a detached 64-byte Ed25519 signature for each final asset. Append `.sig` to the exact asset name and publish both sidecars alongside the binaries. The signed UTF-8 message has six fields joined by LF, with the last field empty so the message ends in one LF.

```text
D3
<bare MAJOR.MINOR.PATCH tag>
<D3-linux-x64.AppImage or D3-windows-x64.exe>
<decimal byte count>
<lowercase SHA-256 hex>
```

D3 fetches metadata from the fixed [GitHub release API](https://docs.github.com/en/rest/releases/assets), verifies the signed platform, version, size and digest before download, then hashes the received bytes and rechecks the staged file before replacement. Key rotation needs a trusted transition build. Never distribute a private signing key or accept a key from release metadata.

Before a rollout, exercise both installed packages with disposable profiles, real OS login, a signed update, a failed launch, a busy desktop, pending edits, an interrupted download and compatible and incompatible peers. Verify the desktop identity, selected workspace and reconnection after restart.
