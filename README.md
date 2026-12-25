# D3

Turn a request into a tool you can use again. Compare two images, ask someone to choose one, or keep an editable list for your next trip. D3 opens in its own Electron window on Windows and Linux. Your workspace is stored on the desktop and in browsers you pair. You control sharing and requests to online providers.

This is a development preview for small personal workspaces. Pushing a matching [release tag](#desktop-releases) triggers checks and publishes both x64 packages on [Releases](https://github.com/david0178418/D3/releases) after they pass.

## Try a task

On Windows, run `D3-windows-x64.exe`. This portable app extracts its runtime to a temporary directory at launch. On Linux, download `D3-linux-x64.AppImage`, run `chmod +x D3-linux-x64.AppImage` and open it. If FUSE is unavailable, try `./D3-linux-x64.AppImage --appimage-extract-and-run`. No account, CLI or model is needed for the examples.

1. Open **Compare images**. Drag the divider and choose a version. To ask someone else first, use **Share** in the comparison, review the preview and choose **Create link and code**. Send the link and code separately. Their choice and note appear in the task.
2. Open **Organize a list**. Edit the unassigned item with the pencil, pin the list and settle the conversation. Open the pin and choose **Start with this resource without AI**. The new conversation uses your corrected list. **Share → Edit the list** allows another browser to update it live.
3. Try **Chart a budget**. For your own requests, connect a provider as described below. Examples are built in and labeled separately.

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

Run `bun run desktop` to build `dist/D3-linux-x64.AppImage`. Add `--windows` to also build `dist/D3-windows-x64.exe`. Use `--windows-only` for just the Windows executable. The first build downloads Electron and packaging tools. For a browser-only host, run `bun run host`, open the private URL printed to the terminal and stop with Ctrl+C. Never share that URL.

## Desktop releases

1. Set `version` in `package.json` to the next release number and merge the change through a reviewed PR. Use three decimal components from 0 through 65535 without leading zeros, matching Windows version fields.
2. On the verified commit, create an annotated tag identical to that version. For example, for `0.1.0` run `git tag -a 0.1.0 -m "D3 0.1.0"` and `git push origin refs/tags/0.1.0`. A `v` prefix, suffix, or mismatched version fails the build. Branch and PR builds use the manifest version without requiring a tag.
3. Check the GitHub Actions run. A tag reuses both packages from a successful `master` push for the same commit, waiting up to five minutes for an active build. If a verified pair is unavailable, CI builds both x64 packages in parallel on Linux with executable resource editing enabled. CI checks the running Electron version on each OS and checks the Windows launcher and extracted D3 executable for the product name, version and shell icon. It closes the window, checks background access, relaunches and quits. Only the tested files are published, after verifying the tag still points to the built commit.

For a visual Windows check, inspect the portable file in Explorer, then launch it and check the window and taskbar icons. Close the window and check the D3 tray icon. Reopen D3, then use **Settings → Quit D3**.

## Connect a provider

Browser sign-ins use the system browser. If it opens the wrong profile or fails to launch, keep Settings open and copy the private sign-in link into your preferred browser on the same computer. If clipboard access fails, select the link and copy it manually. Never share the link. Cancel and retry to get a fresh one.

Open **Settings → Providers** on the desktop. Ollama stays local. For online use, choose a provider and sign in on the desktop. No manual CLI installation is required.

- **ChatGPT** connects directly to [ChatGPT plan usage](https://developers.openai.com/siwc/token-sharing-open-source). Choose **Continue with ChatGPT**, select the intended account and workspace in your browser, allow plan usage and choose an available model in D3. This path needs no CLI or API key. Eligibility, workspace policy, shared allowances, app limits and permitted credits apply. D3 never switches to API billing or a different model on failure.
- **Codex** uses the installed Codex CLI. If missing, D3 runs OpenAI’s installer for your desktop account, which can update your PATH. Sign in with ChatGPT in your browser, use the device code on another device, or enter an OpenAI API key. Use a current CLI. D3 keeps its own Codex profile separate from your terminal login.
- **Claude** runs [Claude Code](https://code.claude.com/docs/en/setup) on the desktop. Setup uses Anthropic’s native installer if the CLI is missing. Choose **Claude subscription** to use plan limits and any extra usage enabled on your account. **Anthropic Console** (requires API key creation permission) and **Anthropic API key** use separate API billing. Complete browser sign-in on the desktop. D3 checks the CLI’s local authentication method before sending each request. A configured key does not prove that the provider will accept it. If the connection becomes unavailable, sign out and reconnect. D3 does not switch billing methods on failure.
- **Grok Build** uses the bundled [Cursor SDK](https://cursor.com/docs/api/sdk/typescript) with its default model routing. Sign in with a paid plan or supply a Cursor API key with `cli:session` access. Browser sign-in creates a personal key with CLI and agent permissions that normally expires after 90 days. D3 uses local agents with no tools and an empty virtual filesystem. Existing Grok CLI logins do not transfer. Live sign-in and inference await verification.

Choose the provider in the composer. All paired owner devices can use connected accounts. Review each online request, including resource suggestions and side chats, before sending. Your provider’s data policies, account limits and charges apply. Only Ollama supports remembered task approvals.

D3 keeps private provider profiles under `providers` in the workspace directory. These can include API keys, credentials and logs. Protect this directory and its backups. **Sign out** disconnects the profile and interrupts its requests. It does not erase provider-side history or revoke your API keys. Revoke keys in the provider dashboard. If a session expires, sign out and back in.

### ChatGPT connection and privacy

Only pair devices you use yourself. D3 sends OpenAI an opaque desktop identifier during authorization and stores the account label, registration, model choices and encrypted credentials locally. The encryption key stays in the desktop credential store. Linux requires an unlocked Secret Service keyring. Keep each desktop workspace and its provider profiles on one host.

Choosing ChatGPT sends the approved prompt and reviewed context to OpenAI. Check guest replies and records for personal information before sending. D3 supplies the conversation context for each request, requests no tools and uses the streaming Responses API with server-side response storage disabled. This does not override OpenAI’s data policies. Your ChatGPT conversation history is unavailable to D3.

Use **Manage usage** to check plan usage and credit permissions. If the app or plan limit is reached, requests pause across paired devices. After checking the limit, select a model on the desktop to resume. **Refresh models** updates the account’s available choices. **Sign out** attempts to revoke the renewable session and clears local tokens. D3 keeps registration details so you can reconnect to the same workspace. If revocation fails, disconnect D3 in ChatGPT settings. To switch accounts or workspaces, sign out first. Existing Codex profiles stay separate.

### Ollama

Start [Ollama](https://ollama.com/download) on the same computer and install a local GGUF model that supports structured output. D3 discovers it automatically. Tested with Ollama 0.23.1 and `qwen3-coder:30b`, a large model that needs roughly 19 GB of memory on the tested setup. Other models may vary. The integration requires local-only model selection with the `:local` suffix. It uses the [local Ollama API](https://docs.ollama.com/api/authentication) on 127.0.0.1:11434. There is no API key, subscription or metered model charge. Use a trusted local service. You can disable Ollama cloud features with `OLLAMA_NO_CLOUD=1` on the service.

- Attach two PNG, JPEG or WebP files up to 3.3 MB each and ask for a synchronized comparison. The model knows a pair is available. Only D3 and authorized viewers see the pixels. Shared images include the original file metadata.
- Try “Group my list by aisle. Milk and butter are in Dairy, pears are in Produce. Add coffee too.” Review the assignments. D3 checks proposed groups against short excerpts and saved corrections. Ambiguous notes can still lead to errors.
- Ask for a bar chart, text document or calculation. The model selects a tool and supplies data. D3 validates it and renders it in a restricted frame. Adjustments work without further model calls.

### Follow-ups

Continue a task to ask a follow-up. **Ask** sends your prompt, recent messages from that conversation and the selected resource’s current text, rows or chart data to the selected provider. Open **Previous messages** to see the exact text, including D3’s replies and any guest responses. D3 keeps whole messages in order, up to 20,000 characters, and shows how many older messages it leaves out. Image attachments, activity, side chats and other tasks stay private. Starting a new task with the same resource starts a fresh conversation.

Approve once or, with Ollama, remember this scope for the same task and model. If you approved a model before D3 included conversation history, D3 asks again. Revoke under **Settings → Agent & permissions**. Revocation stops future use of a grant. Use **Stop** to interrupt a running request.

Python calculations are unavailable on Windows. On Linux, Python runs only when the Linux isolation probe succeeds. It requires system Python 3, user namespaces, Bubblewrap with nested namespaces disabled, libffi 8 and libseccomp 2. A fresh temporary filesystem, syscall restrictions and resource limits restrict each run. Printed text becomes a document. Scratch files disappear. If isolation fails, Settings explains why calculations are disabled. Other tools still work.

## Ask a side question

A task is a conversation. Open **Side chat** in its header to ask a question while the main conversation stays open. You can also select part of a D3 reply and choose **Ask in side chat**, or enter `/side` or `/btw` followed by a question in the task composer. On small screens, close the panel to return to your task.

1. Choose **Review** to see what will go to the selected provider. A new chat starts with the main conversation’s recent text and the list, chart or document in use at that point. Image pixels, app code, connected datasets, activity and other side chats stay out. **Allow once** applies to this question only.
2. Follow-ups use that same point in the main conversation and the recent exchanges in this side chat. Each history and resource excerpt is limited to 10,000 characters. The preview indicates omissions. Choose **New** to start from the latest state.
3. Replies are text only. **Add to main draft** appends an answer for you to edit before sending. Each conversation has its own **Stop** control. Ollama may queue requests on a busy computer.

Close the panel to leave a chat running. Return through **Side chat** or search for a question or answer. Chats are saved with their task on the desktop and available to paired owner devices. They are included in private exports and excluded from guest links. Stop or finish running chats before settling or deleting the task. **Settle** puts the whole conversation away. **Reopen** lets you continue. Deleting the task also deletes its side chats.

## Build a local application

Choose **Build app** in the composer. Try “Make an editable to-do list. Start with Call Sam and Water plants. Add a new task from a text box and button. Give each task a checkbox that toggles completion and a Delete button.” Use **Review request** to inspect the prompt, model and inputs. Building or revising inside a task includes the same recent conversation text as **Ask**. Details can appear in the generated code or records. **Allow once** starts generation with the selected provider. **Stop** cancels a running request. Generation can take several minutes on CPU.

**Let the model choose built-in skills** allows one extra call to the same provider with the prompt and short skill descriptions. The model can pick none, one or both of the to-do list and dashboard skills. D3 includes matching guidance and, when space permits, a starter example for new lists. Skills ship with D3 and grant no resource access. Uncheck this option to use a single generation call. Resource suggestions remain a separate choice.

D3 shows one entry in **Resources**. Its views share the same records. **Manage records** lets you edit without running a model. Open the default view and choose **Record history** to see saved values and earlier versions. To change the interface, use **Revise app**. Review the proposed version with saving disabled and inspect its code before applying it. **Code versions** can restore an earlier presentation with the current data and current permissions. Revisions keep the same field names and types. To change the data design, build a new application.

Generated programs can make mistakes. D3 checks structure, syntax, field types and permissions. Try a new program with sample data before giving it write access to important records. A failed view can be closed, reopened or revised. Use D3 desktop or a recent Chromium browser with the `Connection-Allowlist` policy available. Preserve that response header through any proxy. If the isolation check fails, D3 disables generated views and keeps built-in tools available.

### Personal views and record requests

Open a saved list, chart, document or generated application. Choose **New view**, describe a layout and review the request. For example, ask for a board grouped by category that includes completed tasks. Your selected provider receives the current records and fields, including any rows hidden by the default view. New views have no access to other connected resources. D3 saves the view in your workspace. Use the view picker to switch layouts, **Make preferred** to choose which opens first and **Revise view** to change one layout. Revisions keep the original data structure.

In **Resources**, choose **Ask records** beside an entry without opening a view. **Query** cannot save edits. **Edit** proposes specific updates, additions or removals. Review the inputs and choose **Allow once**, then check the selected records before applying. Cancel before approval to send nothing. Unapplied proposals expire after 15 minutes or when the host restarts. Once saved, retries use those exact changes and never repeat the model request.

### Share one resource

1. Use the [private network setup](#connect-a-phone-or-guest). Open the resource, choose **Share resource**, enter a recipient and choose **View** or **Edit**. Send each recipient a separate link and code through separate channels.
2. Review the default view's code and **all** records before sharing. The invitation includes filtered records, future edits and future versions of the default view. Other resources, histories, credentials and conversations stay private. Check for details copied into code. Only share with trusted people who may save copies or use external providers.
3. A guest opens the link in a supported Chromium browser and enters the code. Guests use only the predefined view, without model access. To use a separate D3 workspace, open **Resources → Open shared resource** on the recipient's desktop and enter the link and code. Only use invitations from trusted hosts. The desktop stores the invitation privately to reconnect.
4. Either access level allows personal views and queries in the recipient's D3 with that workspace's own provider approvals. **Edit** also allows changes to the original records. Neither level permits changing fields, replacing the owner's layout or issuing invitations. A view that uses unshared inputs can be incomplete.
5. The recipient desktop keeps a working copy and saves pending edits locally across restarts. The owner must be reachable for updates. D3 rechecks access before delivery. It merges independent fields. For conflicting fields, compare the values and choose **Keep latest** or **Apply my change**. A deleted record stays deleted. If the owner declines an edit, review it before retrying or discarding it.
6. In **Settings → Shared links**, **Change to View** blocks queued writes and retains the readable copy. **Revoke** ends access. When the owner confirms revocation, expiry or deletion, the recipient's D3 removes the copy, its pending edits and its personal views. Connection failures preserve the copy. Conversations and separate outputs remain. D3 cannot recall exports, outside copies or information already sent to providers.

### Use saved resources together

1. Create a household list and a budget chart from the examples. In **Build app**, ask for a dashboard with a budget total and editable shopping checklist.
2. Open **Add saved resources**. Choose resources yourself or ask the selected provider to suggest matches. The optional search sends the prompt and the checked catalog entries only, including titles, types and field descriptions. Selecting a suggestion requires a separate review before the model receives records or the application gets live access.
3. Choose **Read and edit** for the list and **Read only** for the budget. Expand the inputs in **Review request**. The model sees the displayed current values. For comparisons, it sees the field description without the image pixels. A live image grant lets the program itself read the pair. **Model only** gives generation context without a live binding. The model can incorporate provided content into the output.
4. After generation, change a shopping item. Open the original list to see the same edit. To include another generated application, select it and separately grant its data and any other needed inputs. D3 displays it in its own panel and checks permissions through every enclosing view. An omitted input stays unavailable.
5. **Connected resources → Disconnect** removes the live binding. The original remains available and code restoration does not restore the grant. Already delivered data can remain in code, messages or saved records. Deletion previews identify dependent work. Disconnect dependencies or remove dependent work before deleting the source.

### Share a generated application

1. Use the [private network setup](#connect-a-phone-or-guest) and keep the desktop online. Open the default application view and choose **Share application**. Enter a private recipient label and an expiry. Create a separate invitation for each person.
2. All resources start private, including the application's own records (`self`). Choose **View records** or **View and edit records** for each dataset. **Share view** sends an embedded application's current code. Select its data separately. Every enclosing view must also allow access. Missing sources are listed in the preview and can prevent a program from running.
3. Inspect **Review code** and the records in the guest preview. Code may itself contain information from the original prompt or data. Editing allows the application to add, change and delete original records. Guests can also submit those permitted operations directly. No invitation grants owner access, reuse or resharing permissions.
4. Choose **Create link and code**. Send the link and code separately. On another device, open the link in a supported Chromium browser and enter the code. Repeat with a different invitation in a separate browser profile to compare access. Editing one authorized record updates the other open views without a model call.
5. Revoke an invitation in **Settings → Shared links**. Expiry, revocation or changing a shared code version ends access, including on reconnect. Create a new invitation after reviewing revised code. Previously delivered data and code can remain with the recipient.

### Application API

The host loads an HTML body fragment, CSS and vanilla JavaScript in an isolated frame. Bind event handlers in JavaScript after the markup has loaded. Network access, external navigation, popups, host credentials, cross-view messaging and replacing the document with `document.open` or `document.write` are unavailable.

The lowercase `d3` API uses `"self"` for the application's own records and aliases such as `"source1"` for approved live data. Names are shown under **Connected resources**. A row has a stable `id`, a numeric `version` and a `values` object. Storage paths, access codes and transport details stay outside the API.

| Call | Result |
| --- | --- |
| `d3.read(name)` | Returns a copy of the current array of rows. |
| `d3.subscribe(name, rows => render(rows))` | Delivers the current rows immediately and after changes. Returns a function to unsubscribe. Closing or replacing the view ends its subscriptions. |
| `await d3.insert(name, values)` | Creates a record with all required fields. |
| `await d3.update(name, row.id, row.version, patch)` | Changes only the supplied fields on that record. |
| `await d3.remove(name, row.id, row.version)` | Deletes a record at the specified version. |

Writes return promises. Catch errors and show them to the user. On conflict, show the updated row and let the user decide whether to reapply the edit. The host tracks a write identity across a dropped response. Retrying a committed request has one effect. A new call from application code represents a new operation. Keep draft controls outside lists redrawn by subscriptions.

Each application can bind up to 12 inputs. Fresh datasets have 1–32 required string, number or boolean fields and support up to 500 current records. A generated write is refused when the resource history and projected records together exceed 16 million serialized characters. Built-in lists expose `label`, `group` and `done`. Charts expose `label` and `value`. Documents have one `text` record. Comparisons expose two read-only `image` records. Snapshots are read-only. Updates to built-in resources retain their existing history and validation rules.

## Keep or put away work

- Tasks and resources have independent pin, snooze, settle and reopen controls. Search includes hidden and archived work. A snooze only changes visibility.
- In **Ask**, new tools are saved as resources by default. Choose **Keep the next reply in this task only** to keep a temporary tool with the conversation. **Keep as resource** gives it an independent lifetime. A live view follows the original. A snapshot keeps one fixed version.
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

Browser guests need a reachable desktop. Keep the proxy timeout above 10 seconds for live view updates. Owner browsers also need a connection for model requests, sharing, permanent workspace deletion and changes to desktop settings. D3 never sends an offline prompt on reconnect. If a reply was interrupted, **Previous model request** checks its status with the desktop after reconnecting. Check the linked task before starting a new request. Provider sign-in, device administration, accepting incoming resources, confirmed recovery and shutdown remain on the desktop.

### Working offline as an owner

Open D3 while connected and check **Settings → Offline copy** in the browser profile you intend to use. The secure origin needs service workers, IndexedDB and Web Locks. Keep that profile private. The browser stores conversations, histories, images and application data locally. A separate installed profile may need its own setup. A device that stays disconnected cannot receive revocation immediately.

Reopen the same address to search, open past versions, organize tasks and edit saved work. Generated apps require the same browser isolation support as online. Keep D3 open while the browser and desktop are both connected to deliver pending edits. Use **Retry connection** after an interruption. For received resources, a second delivery from the desktop to the resource owner may still be pending.

Independent fields can merge. For a conflict, compare the original, proposed and current values. **Keep latest** drops contested fields. **Apply mine** checks the row version you reviewed. An unavailable record or changed binding can require a fresh edit. If a record schema changes, review and correct the rejected values before applying them. When the desktop cannot verify whether an operation already ran, check its history before making a fresh edit.

You can prepare permanent deletions, side-chat deletions and retention changes offline. These reminders stay in this browser profile. On reconnect, review the current target and confirm each action or discard the reminder. Reconnecting alone never applies them.

### Private recovery files

**Download private recovery file** saves confirmed owner data, inline attachments and eligible pending edits. Store it privately. Received resources, their edits and local review reminders are excluded. If browser storage is cleared, reconnect and pair again. The desktop alone cannot recover unsent edits.

Use **Review recovery file** to inspect a trusted file. Resolve current pending edits first.

- In the original workspace, restore pending edits with their original operation IDs so a lost acknowledgement cannot duplicate an insert.
- On the desktop, **Recover confirmed copies** adds separate items with new IDs and preserves links between recovered items. Current history remains intact. A different workspace must be empty and can import confirmed items only. The desktop accepts recovery requests up to 128 MB and imports each snapshot once.
- Optionally replace activity preferences, snooze presets and future retention settings. Recovery leaves sharing, device access, model permissions and existing deletion timers out of the imported copies.

An ordinary JSON export remains a separate readable archive.

## Storage and current limits

Local data lives under `~/.local/share/d3` in SQLite and a separate attachment directory. Protect the desktop account and disk. Set `D3_HOME` to a dedicated private directory for another workspace or `D3_PORT` to change the loopback port. Run one host per workspace.

The browser stores pending edits separately so editing offline does not rewrite every attachment. Refreshing the confirmed copy still needs space for the full snapshot. The desktop retains operation receipts and checkpoints for safe retries, so the database grows with use.

Run `bun run test:offline` with Playwright Chromium installed or set `D3_CHROMIUM` to a Chromium executable. The suites use temporary workspaces and exercise recovery, conflicting edits and generated applications across connection failures.

Each workspace has one owner and can connect to other workspaces through resource invitations. Desktop and touch-sized Chromium sessions have been exercised on Linux using synthetic data and a local HTTPS proxy. Physical phones, off-network operation and installation on other operating systems remain unverified. There is no hosted relay or background service for a sleeping desktop.

## License

D3's source code and documentation are available under the [MIT License](LICENSE).
The D3 name, trademarks, logos, application icons, branding and trade dress are
reserved separately. See [D3 branding](TRADEMARKS.md).
