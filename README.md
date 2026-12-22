# D3

Turn a request into a tool you can use again. Compare two images, ask someone to choose one, or keep an editable list for your next trip. D3 opens in its own Electron window on Windows and Linux. Your conversations, files and decisions stay on the host unless you choose to share them.

This is a development preview for small personal workspaces. Pushing a matching [release tag](#desktop-releases) triggers checks and publishes both x64 packages on [Releases](https://github.com/david0178418/D3/releases) after they pass.

## Try a task

On Windows, run `D3-windows-x64.exe`. This portable app extracts its runtime to a temporary directory at launch. On Linux, download `D3-linux-x64.AppImage`, run `chmod +x D3-linux-x64.AppImage` and open it. If FUSE is unavailable, try `./D3-linux-x64.AppImage --appimage-extract-and-run`. No account, CLI or model is needed for the examples.

1. Open **Compare images**. Drag the divider and choose a version. To ask someone else first, use **Share** in the comparison, review the preview and choose **Create link and code**. Send the link and code separately. Their choice and note appear in the task.
2. Open **Organize a list**. Edit the unassigned item with the pencil, pin the list and settle the conversation. Open the pin and choose **Start with this resource without AI**. The new conversation uses your corrected list. **Share → Edit the list** allows another browser to update it live.
3. Try **Chart a budget**. For your own requests, connect a local model as described below. Examples are built in and labeled separately.

Closing the window keeps D3 running in the background. Tasks continue and connected devices can still use the workspace while the computer is awake and reachable. Launch D3 again to return to the same window, or choose **Open D3** from the system tray where available.

To stop D3, choose **Quit D3** in Settings or the tray and confirm. This disconnects devices and interrupts running tasks. Quit before replacing the executable. D3 does not automatically start at login.

## Build from source

Use Linux x86-64 with glibc, [Bun](https://bun.com) 1.4.1 and Node.js 24. From a checkout of this revision, run

```sh
bun install --frozen-lockfile
bun run check
bun test
bun start
```

Run `bun run desktop` to build `dist/D3-linux-x64.AppImage`. Add `--windows` to also build `dist/D3-windows-x64.exe`. The first build downloads Electron and packaging tools. For a browser-only host, run `bun run host`, open the private URL printed to the terminal and stop with Ctrl+C. Never share that URL.

## Desktop releases

1. Set `version` in `package.json` to the next release number and merge the change through a reviewed PR. Use three decimal components from 0 through 65535 without leading zeros, matching Windows version fields.
2. On the verified commit, create an annotated tag identical to that version. For example, for `0.1.0` run `git tag -a 0.1.0 -m "D3 0.1.0"` and `git push origin refs/tags/0.1.0`. A `v` prefix, suffix, or mismatched version fails the build. Branch and PR builds use the manifest version without requiring a tag.
3. Check the GitHub Actions run. Linux builds both x64 packages with executable resource editing enabled. CI checks the running Electron version on each OS and checks the Windows launcher and extracted D3 executable for the product name, version and shell icon. It closes the window, checks background access, relaunches and quits. Only the tested files are published, after verifying the tag still points to the built commit.

For a visual Windows check, inspect the portable file in Explorer, then launch it and check the window and taskbar icons. Close the window and check the D3 tray icon. Reopen D3, then use **Settings → Quit D3**.

## Use a local model

Start [Ollama](https://ollama.com/download) on the same computer and install a local GGUF model that supports structured output. D3 discovers it automatically. Tested with Ollama 0.23.1 and `qwen3-coder:30b`, a large model that needs roughly 19 GB of memory on the tested setup. Other models may vary. The integration requires local-only model selection with the `:local` suffix. It uses the [local Ollama API](https://docs.ollama.com/api/authentication) on 127.0.0.1:11434. There is no API key, subscription or metered model charge. Use a trusted local service. You can disable Ollama cloud features with `OLLAMA_NO_CLOUD=1` on the service.

- Attach two PNG, JPEG or WebP files up to 3.3 MB each and ask for a synchronized comparison. The model knows a pair is available. Only D3 and authorized viewers see the pixels. Shared images include the original file metadata.
- Try “Group my list by aisle. Milk and butter are in Dairy, pears are in Produce. Add coffee too.” Review the assignments. D3 checks proposed groups against short excerpts and saved corrections. Ambiguous notes can still lead to errors.
- Ask for a bar chart, text document or calculation. The model selects a tool and supplies data. D3 validates it and renders it in a restricted frame. Adjustments work without further model calls.

Each request includes the prompt and the selected resource's current text, rows or chart data. Other messages stay out of the request. Review the data and approve once, or remember that scope for the same owner, task and model. Revoke under **Settings → Agent & permissions**. Revocation stops future use of a grant. Use **Stop** to interrupt a running request.

Python calculations are unavailable on Windows. On Linux, Python runs only when the Linux isolation probe succeeds. It requires system Python 3, user namespaces, Bubblewrap with nested namespaces disabled, libffi 8 and libseccomp 2. A fresh temporary filesystem, syscall restrictions and resource limits restrict each run. Printed text becomes a document. Scratch files disappear. If isolation fails, Settings explains why calculations are disabled. Other tools still work.

## Keep or put away work

- Tasks and resources have independent pin, snooze, settle and reopen controls. Search includes hidden and archived work. A snooze only changes visibility.
- New tools are saved as resources by default. Choose **Keep the next reply in this task only** to keep a temporary tool with the conversation. **Keep as resource** gives it an independent lifetime. A live view follows the original. A snapshot keeps one fixed version.
- List edits are versioned. Preview replacements and undo before applying. A stale update is rejected. New generated results leave the input intact.
- Settling archives immediately and indefinitely by default. In Settings, an archive delay and permanent deletion are separate options. Preview dates before applying them. To cancel existing timers too, choose **Restore defaults**, preview and apply to all settled work. Pins, pending decisions, active shares, running tasks and dependencies protect work. Removing protection starts a fresh deletion period.
- Enable detailed activity or add snooze presets separately in Settings. **Export data** downloads a private JSON archive including images, messages and saved versions. There is no import flow yet.

## Connect a phone or guest

The default address is loopback only. To try sharing on one desktop, open a guest link in a separate browser profile. For other devices, use a stable HTTPS origin on an authenticated private network, such as [Tailscale Serve](https://tailscale.com/kb/1312/serve). Keep the host and Ollama off the public internet. The proxy must preserve the incoming Host header and forward to 127.0.0.1:4783. For example, with HTTPS already configured on your private network, run the following in separate terminals, substituting your private hostname.

```sh
tailscale serve http://127.0.0.1:4783
D3_ORIGIN=https://desktop.example.ts.net ./D3-linux-x64.AppImage
```

From the desktop, use **Settings → Owner devices**. Open the five-minute invitation on your own phone, request pairing, compare the displayed numbers and approve on the desktop. This grants full owner access, including model requests and deletion. Revoke devices in Settings. Use the browser's install or Add to Home Screen command where supported. A separate app profile may need its own pairing.

Guests need the private network, a browser, the link and a separate access code. Anyone with both has the stated access until expiry or revocation. Use one invitation per recipient. D3 verifies possession of both secrets. It does not check the recipient’s identity. Review the exact content before sharing. Decisions apply once to the displayed version. Live lists allow viewing or individual edits. Tool copies contain example or empty data. Conversation snapshots include only selected message text. **Settings → Shared links** revokes access. Downloaded copies remain with their recipients.

The desktop must stay awake and connected. Clients poll while open, report lost connections and refresh on reconnect. Check the current version after an interrupted edit. The owner client loads the complete workspace on changes, so many large images or long histories can slow synchronization.

## Storage and current limits

Local data lives under `~/.local/share/d3` in SQLite and a separate attachment directory. Protect the desktop account and disk. Set `D3_HOME` to a dedicated private directory for another workspace or `D3_PORT` to change the loopback port. Run one host per workspace.

This preview supports one owner with paired devices and scoped guests. Desktop and touch-sized Chromium sessions have been exercised on Linux using synthetic data and a local HTTPS proxy. Physical phones, off-network operation and installation on other operating systems remain unverified. There is no hosted relay or background service for a sleeping desktop.
