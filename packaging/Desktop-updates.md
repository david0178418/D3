# Desktop operation and updates

## Settings

D3 keeps the host running when you close the window. Launch D3 again or use **Open D3** in the tray. Clear **Keep D3 running in the tray** to get a quit confirmation when closing the window. **Quit D3** disconnects devices and interrupts running tasks.

By default, a desktop with managed access enabled starts in the tray at OS login. **Start silently at login** overrides this independently. Choose **Follow managed access** to return to the default. D3 uses a per-user Windows startup entry or a Linux XDG autostart entry. It runs only after login. Use an absolute path for a custom `D3_CLOUDFLARED`. The entry stores the profile and routing options, never account credentials. If you move a portable application, open its new location once to refresh the entry.

Preferences are local to this installation in `desktop-settings.json` under `D3_HOME`. The portable executable and AppImage support login and update checks. Development and extracted builds can still use tray mode.

## Updating

D3 checks the latest stable release on GitHub one minute after startup and every six hours thereafter. Automatic checks, downloads and installation share one opt-out. **Check for updates** and **Install now** remain available when automatic updates are off. **Postpone 24 hours** delays automatic installation across restarts.

Install the first update-enabled release manually from [D3 releases](https://github.com/david0178418/D3/releases). Linux AppImages can then install verified updates. Windows requires a valid Authenticode publisher signature in addition to the detached update signature. The current Windows launcher has no publisher signature. When a newer version is available, D3 prompts you to download it manually and skips the automatic executable download. Quit D3 before replacing the launcher.

Automatic restart requires a hidden window and five minutes without activity. D3 waits for a recent renderer report, drafts and pending desktop writes to clear, and active requests, AI work and synchronization to finish. It rechecks immediately before stopping. **Install now** skips the tray and delay requirements while still waiting for active work to finish.

The updater requires write access beside the launcher and sufficient space for the download, helper, new executable and previous executable. It stages files under `D3_HOME/desktop-update` and in a private sibling directory beside the launcher. It replaces the portable file at the same path after shutdown and restarts with the same profile and connection settings. Normal startup reopens local stores and reconnects compatible peers. An incompatible peer stays paused until its version is compatible.

An interrupted or unverifiable download leaves the current executable in place. Check again to retry. If the replacement exits before the new host acknowledges startup, the helper restores the previous launcher and tries to reopen it. If startup stalls, the helper keeps the backup in the adjacent `.d3-update-*` directory. Quit all instances before recovering that file manually. A launcher backup does not roll back workspace data.

## Release prerequisites

1. Set the GitHub Actions repository variable `D3_COMPANION_ORIGIN` to the public HTTPS origin without a trailing slash. Deploy and validate the matching Worker, production Clerk instance and tunnel service first. The release checks require the hosted shell, a live Clerk publishable key on `/sign-in`, the root service worker and a successful invitation lookup against the registry.
2. Restrict release tag creation to trusted maintainers. Restrict the `production` environment to trusted release tags. Store the matching multiline PKCS#8 Ed25519 private PEM in its `D3_UPDATE_PRIVATE_KEY` secret and keep a protected backup. Only the SPKI public PEM in `packaging/update-public-key.json` belongs in the repository. Keep development, pull-request builds and dependency installation independent of the private key.
3. Update `packaging/Release-notes.md` for the release. Tag the verified protected `master` commit with the exact manifest version. CI reuses verified packages only for the same commit and companion origin, or builds both packages with the pinned connectors. A separate signing job validates the key, creates both detached signatures and checks them. The publication job verifies the downloaded artifacts again with the public key and checks the tag commit before creating the release. Publish fixes under a new version.
4. Complete [Windows signing and publisher verification](https://github.com/david0178418/D3/issues/4) before enabling automatic Windows installation. Sign and timestamp the Windows application and final portable launcher before generating detached signatures. Both launchers must have valid Authenticode signatures with the same publisher subject. Moving from an unsigned launcher to a signed launcher requires manual installation.

## Detached signatures

Each final asset has a 64-byte Ed25519 signature with `.sig` appended to its exact name. The signed UTF-8 message has six fields joined by LF, with the last field empty so the message ends in one LF.

```text
D3
<bare MAJOR.MINOR.PATCH tag>
<D3-linux-x64.AppImage or D3-windows-x64.exe>
<decimal byte count>
<lowercase SHA-256 hex>
```

D3 fetches metadata from the fixed [GitHub release API](https://docs.github.com/en/rest/releases/assets), verifies the signed platform, version, size and digest before download, then hashes the received bytes and rechecks the staged file before replacement. Key rotation needs a trusted transition build. Never distribute a private signing key or accept a key from release metadata.

Before a rollout, exercise both installed packages with disposable profiles, real OS login, a signed update, a failed launch, a busy desktop, pending edits, an interrupted download and compatible and incompatible peers. Verify the desktop identity, selected workspace and reconnection after restart.
