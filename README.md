# D3

Turn a request into a tool you can use again. Compare two images, ask someone to choose one, or keep an editable list for your next trip. D3 opens in its own Electron window on Windows and Linux. Your workspace is stored on the desktop and in browsers you pair. You control sharing and requests to online providers.

D3 is a preview for small personal workspaces. Start with the desktop. Find packaged builds and their companion link in [GitHub releases](https://github.com/david0178418/D3/releases), or [build from source](#build-from-source). Local use and private network pairing work without a D3 account.

**Coming from 0.4 or earlier?** Before upgrading, sync any pending browser edits or export a private recovery file with the old client. Install the new desktop on each computer, pair browsers again and replace old invitations. The new client leaves earlier browser data in place without importing it.

## Try a task

With a packaged build, run `D3-windows-x64.exe` on Windows. This portable app extracts its runtime to a temporary directory at launch. On Linux, run `chmod +x D3-linux-x64.AppImage` and open it. If FUSE is unavailable, try `./D3-linux-x64.AppImage --appimage-extract-and-run`. No account, CLI or model is needed for the examples.

1. From **Home** or **New task**, open **Organize a list**. Edit the unassigned item with the pencil. Choose **Save to Resources** to keep the list independently of its conversation.
2. Try **Chart a budget**. Return to **Home** and choose **Add resource** twice. Select your saved list and the chart from its conversation. Adding the chart saves it. Check a task, drag the grip to rearrange the views and drag a corner to resize one.
3. Try **Compare images**. Drag the divider and choose a version. To ask someone else first, choose **Save to Resources**, then **Share → Other reusable links → Request a decision**. Review the preview and choose **Create link and code**. Send the link and code separately. Their choice and note appear in the task.

### Choose Home

D3 starts with a dashboard. **Change view** selects a different view in the same space. **Remove** keeps the source in Resources. **Open resource → Make a copy** gives you another dashboard with its own layout. Upgrading an older workspace brings existing resource pins into the starter dashboard and retains saved resources, including ones with old deletion timers.

Open any resource, choose a view and select **Set as Home**. D3 saves a conversation result when you choose it. Returning to the dashboard from **Resources** restores its layout with current data. Each selection follows revisions of that view, independently of which view opens first from the library. If Home is unavailable, you can still open **Conversations** or **Resources** and choose a different Home.

Home is specific to each device and workspace. A newly paired browser starts with the desktop's choice. Set a list as Home on your phone and keep the dashboard on your computer. Changes to the list or dashboard itself follow the workspace.

### Workspaces and desktop settings

In desktop **Settings**, enter a name and choose **Create workspace** to start a separate library, or **Rename here** to change the local name. A switcher appears when more than one workspace is available. Each device remembers its selection. All workspaces on a desktop belong to the same owner and share that desktop’s provider connections.

By default, closing the window keeps D3 running while the computer is awake. Launch D3 again or choose **Open D3** in the tray. In **Settings → Desktop**, turn off **Keep D3 running in the tray** to get a quit prompt on close. **Quit D3** interrupts running tasks and disconnects devices. Quit before manually replacing the executable.

Packaged builds start silently at login by default when managed access is enabled. Override **Start silently at login** or choose **Follow managed access** to restore the default. This runs after OS login. If you move the executable, launch it once from its new location.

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

**Settings → Desktop** controls automatic checks, downloads and installation for packaged builds. Install the first release with a verification key manually. Linux AppImages can install subsequent signed updates. Automatic restarts wait for five idle minutes in the tray and for drafts, writes, AI requests and synchronization to finish. The current Windows launcher lacks an Authenticode publisher signature. Windows may warn or block it and updates require manual installation. See [Desktop operation and updates](packaging/Desktop-updates.md) for signature checks and recovery.

1. Set `version` in `package.json` to the next release number and merge the change through a reviewed PR. Use three decimal components from 0 through 65535 without leading zeros, matching Windows version fields.
2. On the verified commit, create an annotated tag identical to that version. Use a new version even if an earlier GitHub release was deleted. For example, for `0.5.0` run `git tag -a 0.5.0 -m "D3 0.5.0"` and `git push origin refs/tags/0.5.0`. A `v` prefix, suffix, or mismatched version fails the build. Branch and PR builds use the manifest version without requiring a tag.
3. Check the GitHub Actions run. A tag reuses both packages from a successful `master` push for the same commit and companion origin, waiting up to five minutes for an active build. Otherwise CI builds both x64 packages with verified tunnel connectors. CI checks the running Electron version on each OS and checks the Windows launcher and extracted D3 executable for the product name, version and shell icon. It closes the window, checks background access, relaunches and quits. The signing job checks the production companion, then signs the tested files. Publication verifies the signatures and tag commit.

For a visual Windows check, inspect the portable file in Explorer, then launch it and check the window and taskbar icons. Close the window and check the D3 tray icon. Reopen D3, then use **Settings → Quit D3**.

## Connect a provider

Browser sign-ins use the system browser. If it opens the wrong profile or fails to launch, keep Settings open and copy the private sign-in link into your preferred browser on the same computer. If clipboard access fails, select the link and copy it manually. Never share the link. Cancel and retry to get a fresh one.

Open **Settings → Providers** on the desktop. Ollama stays local. For online use, choose a provider and sign in on the desktop. No manual CLI installation is required.

- **ChatGPT** connects directly to [ChatGPT plan usage](https://developers.openai.com/siwc/token-sharing-open-source). Choose **Continue with ChatGPT**, select the intended account and workspace in your browser, allow plan usage and choose an available model in D3. This path needs no CLI or API key. Eligibility, workspace policy, shared allowances, app limits and permitted credits apply. D3 never switches to API billing or a different model on failure.
- **Codex** uses the installed Codex CLI. If missing, D3 runs OpenAI’s installer for your desktop account, which can update your PATH. Sign in with ChatGPT in your browser, use the device code on another device, or enter an OpenAI API key. Use a current CLI. D3 keeps its own Codex profile separate from your terminal login.
- **Claude** runs [Claude Code](https://code.claude.com/docs/en/setup) on the desktop. Setup uses Anthropic’s native installer if the CLI is missing. Choose **Claude subscription** to use plan limits and any extra usage enabled on your account. **Anthropic Console** (requires API key creation permission) and **Anthropic API key** use separate API billing. Complete browser sign-in on the desktop. D3 checks the CLI’s local authentication method before sending each request. A configured key does not prove that the provider will accept it. If the connection becomes unavailable, sign out and reconnect. D3 does not switch billing methods on failure.
- **Grok Build** uses the bundled [Cursor SDK](https://cursor.com/docs/api/sdk/typescript) with its default model routing. Sign in with a paid plan or supply a Cursor API key with `cli:session` access. Browser sign-in creates a personal key with CLI and agent permissions that normally expires after 90 days. D3 uses local agents with no tools and an empty virtual filesystem. Existing Grok CLI logins do not transfer. Live sign-in and inference await verification.

Choose the host and provider in the composer. Paired owners can use a model on the connected desktop or a directly reachable [synchronized desktop](#sync-your-desktops) with the same workspace. Review the destination and context before sending, including resource suggestions and side chats. The selected computer runs the request with its own provider connection. If it disconnects or its session changes, review the choice again. D3 does not silently switch hosts or models. Your provider’s data policies, account limits and charges apply. Only Ollama supports remembered task approvals.

D3 keeps private provider profiles under `providers` in the desktop data directory. These can include API keys, credentials and logs. Profiles stay on that computer. Protect this directory and its backups. **Sign out** disconnects the profile and interrupts its requests. It does not erase provider-side history or revoke your API keys. Revoke keys in the provider dashboard. If a session expires, sign out and back in.

### ChatGPT connection and privacy

Only pair devices you use yourself. D3 sends OpenAI an opaque desktop identifier during authorization and stores the account label, registration, model choices and encrypted credentials locally. The encryption key stays in the desktop credential store. Linux requires an unlocked Secret Service keyring. Connect ChatGPT separately on each execution host.

Choosing ChatGPT sends the approved prompt and reviewed context to OpenAI. Check guest replies and records for personal information before sending. D3 supplies the conversation context for each request, requests no tools and uses the streaming Responses API with server-side response storage disabled. This does not override OpenAI’s data policies. Your ChatGPT conversation history is unavailable to D3.

Use **Manage usage** to check plan usage and credit permissions. If the app or plan limit is reached, requests pause across paired devices. After checking the limit, select a model on the desktop to resume. **Refresh models** updates the account’s available choices. **Sign out** attempts to revoke the renewable session and clears local tokens. D3 keeps registration details so you can reconnect to the same workspace. If revocation fails, disconnect D3 in ChatGPT settings. To switch accounts or workspaces, sign out first. Existing Codex profiles stay separate.

### Ollama

Start [Ollama](https://ollama.com/download) on the same computer and install a local GGUF model that supports structured output. D3 discovers it automatically. Tested with Ollama 0.23.1 and `qwen3-coder:30b`, a large model that needs roughly 19 GB of memory on the tested setup. Other models may vary. The integration requires local-only model selection with the `:local` suffix. It uses the [local Ollama API](https://docs.ollama.com/api/authentication) on 127.0.0.1:11434. There is no API key, subscription or metered model charge. Use a trusted local service. You can disable Ollama cloud features with `OLLAMA_NO_CLOUD=1` on the service.

- Attach two PNG, JPEG or WebP files up to 3.3 MB each and ask for a synchronized comparison. The model knows a pair is available. Only D3 and authorized viewers see the pixels. Shared images include the original file metadata.
- Try “Group my list by aisle. Milk and butter are in Dairy, pears are in Produce. Add coffee too.” Review the assignments. D3 checks proposed groups against short excerpts and saved corrections. Ambiguous notes can still lead to errors.
- Ask for a bar chart, text document or calculation. The model selects a tool and supplies data. D3 validates it and renders it in a restricted frame. Adjustments work without further model calls.

### Follow-ups

Continue a task to ask a follow-up. **Send** sends your prompt, recent messages from that conversation and the selected resource’s current text, rows or chart data to the selected provider. Open **Previous messages** to see the exact text, including D3’s replies and any guest responses. D3 keeps whole messages in order, up to 20,000 characters, and shows how many older messages it leaves out. Image attachments, activity, side chats and other tasks stay private. Starting a new task with the same resource starts a fresh conversation.

Approve once or, with Ollama, remember this scope for the same task, host and model. If you approved a model before D3 included conversation history, D3 asks again. Revoke under **Settings → Agent & permissions**. Revocation stops future use of a grant. Use **Stop** to interrupt a running request.

Python calculations are unavailable on Windows. On Linux, Python runs only when the Linux isolation probe succeeds. It requires system Python 3, user namespaces, Bubblewrap with nested namespaces disabled, libffi 8 and libseccomp 2. A fresh temporary filesystem, syscall restrictions and resource limits restrict each run. Printed text becomes a document. Scratch files disappear. If isolation fails, Settings explains why calculations are disabled. Other tools still work.

## Ask a side question

A task is a conversation. Open **Side chat** in its header to ask a question while the main conversation stays open. You can also select part of a D3 reply and choose **Ask in side chat**, or enter `/side` or `/btw` followed by a question in the task composer. On small screens, close the panel to return to your task.

1. Choose **Review** to see what will go to the selected provider. A new chat starts with the main conversation’s recent text and the list, chart or document in use at that point. Image pixels, app code, connected datasets, activity and other side chats stay out. **Allow once** applies to this question only.
2. Follow-ups use that same point in the main conversation and the recent exchanges in this side chat. Each history and resource excerpt is limited to 10,000 characters. The preview indicates omissions. Choose **New** to start from the latest state.
3. Replies are text only. **Add to main draft** appends an answer for you to edit before sending. Each conversation has its own **Stop** control. Ollama may queue requests on a busy computer.

Close the panel to leave a chat running. Return through **Side chat** or search for a question or answer. Chats are saved with their task on the desktop and available to paired owner devices. They are included in private exports and excluded from guest links. Stop or finish running chats before settling or deleting the task. **Settle** puts the whole conversation away. **Reopen** lets you continue. Deleting the task also deletes its side chats.

## Build a local application

Describe the app in the same composer you use for questions. The model can answer with a built-in tool or suggest creating or revising an app. A suggestion alone never generates code or grants access to records. Try “Make an editable to-do list. Start with Call Sam and Water plants. Add a new task from a text box and button. Give each task a checkbox that toggles completion and a Delete button.” Choose **Prepare app** or **Prepare revision** to edit the request and select inputs, or keep chatting. Use **Review request** to inspect the prompt, model and inputs. Building or revising inside a task includes the same recent conversation text as a conversation request. Details can appear in the generated code or records. **Allow once** starts generation with the selected provider. **Stop** cancels a running request. Generation can take several minutes on CPU.

**Let the model choose built-in skills** allows one extra call to the same provider with the prompt and short skill descriptions. The model can pick none, one or both of the to-do list and dashboard skills. D3 includes matching guidance and, when space permits, a starter example for new lists. Skills ship with D3 and grant no resource access. Uncheck this option to use a single generation call. Resource suggestions remain a separate choice.

Choose **Save to Resources** to keep a new app. Each saved resource appears once in **Resources**. All its views share any records it owns. Calculators and reports that only use other resources can have no records of their own. **Manage records** lets you edit without running a model. Open the default view and choose **Record history** to see saved values and earlier versions. To change the interface, describe the change from the open app or its conversation. Review the proposed version with saving disabled and inspect its code before applying it. **Code versions** can restore an earlier presentation with the current data and current permissions. Revisions keep the same field names and types. To change the data design, build a new application.

Generated programs can make mistakes. D3 checks structure, syntax, field types and permissions. Try a new program with sample data before giving it write access to important records. A failed view can be closed, reopened or revised. Use D3 desktop or a recent Chromium browser with the `Connection-Allowlist` policy available. Preserve that response header through any proxy. If the isolation check fails, D3 disables generated views and keeps built-in tools available.

### Personal views and record requests

Open a resource and choose **New view**. For example, add a task board grouped by category. Review the current records and fields, including rows hidden by the default view, and choose any extra inputs specifically for this view. **Make preferred** chooses which layout opens first from the library. **Revise view** updates one layout and keeps its data structure.

**Delete view** removes that view and its code history. Its existing placements show **Resource unavailable** until you select another view. To delete the default view, first choose another view of the resource as its replacement. This ends invitations to the old view and reusable links for the resource. Single-recipient resource and workspace access continues. Deleting the whole resource removes its views and owned records. Independent sources remain.

In **Resources**, choose **Ask records** beside an entry without opening a view. **Query** cannot save edits. **Edit** proposes specific updates, additions or removals. Review the inputs and choose **Allow once**, then check the selected records before applying. Cancel before approval to send nothing. Unapplied proposals expire after 15 minutes or when the host restarts. Once saved, retries use those exact changes and never repeat the model request.

### Invite a guest

Connect through a [private address or configured companion](#connect-a-phone-or-guest). In **Settings → Guest invitations**, choose **View** or **Edit**, enter a private label and optionally set an expiry. Without an expiry, access continues until revoked or the item is deleted. Choose the narrowest scope that fits.

| Scope | What the guest receives |
| --- | --- |
| **Individual view** | The interface, its code and the inputs it uses. Edit allows writes through the view’s permitted operations. The guest gets no independent access to the underlying resources. |
| **Resource** | All current records, including hidden rows, future changes and views whose required inputs the guest can access. Guests can save a personal view on their device. |
| **Workspace** | Current and future saved resources and views owned here. Editors can create and change content. Optionally include read-only main conversation messages and attached images. Side chats stay private. |

Overlapping invitations give the guest the strongest active permission for each item. A view inherited through its inputs requires access to all of them and takes the most restrictive permission. Review code, bound data and images before sharing. Guests cannot use the owner's AI accounts, administer devices or issue invitations.

Choose **Create invitation** and send the link and one-time code separately. The code is shown once. The recipient label does not verify identity. The first person with both can accept in a browser. Anonymous guests need a fresh invitation for each browser profile or device. Signing in to the hosted companion can associate existing guest access in that profile with the D3 account and make it available on other signed-in devices.

Check **Pending** or **Accepted** in **Guest invitations**. Choose **Make read-only** or **Revoke** there. Review other grants that may still allow access. Disconnected devices learn of revocation when they reconnect. D3 cannot recall outside copies, exports or information already sent to providers.

### Reusable links

For a decision, live list, tool copy or generated application, choose **Other reusable links** in the sharing dialog. **Share messages** creates a snapshot of selected conversation text. Anyone holding a reusable link and code can open it while valid and the originating desktop is reachable. A decision can be submitted once for the displayed version. Revoke these links under **Settings → Reusable links**. Use the desktop's [private network address](#connect-a-phone-or-guest) for these links.

### Share one resource

For browser access, use a [single-recipient invitation](#invite-a-guest). To let someone import the resource into their own D3 desktop, use a reusable link.

1. Open the resource, choose **Share resource → Reusable link for D3 import**, enter a recipient and choose **View** or **Edit**. Send each recipient a separate link and code through separate channels.
2. Review the default view's code and **all** records before sharing. The invitation includes filtered records, future edits and future versions of the default view. Other resources, histories, credentials and conversations stay private. Check for details copied into code. Only share with trusted people who may save copies or use external providers.
3. A guest opens the link in a supported Chromium browser and enters the code. Guests use only the predefined view, without model access. To use a separate D3 workspace, open **Resources → Open shared resource** on the recipient's desktop and enter the link and code. Only use invitations from trusted hosts. The desktop stores the invitation privately to reconnect.
4. Either access level allows personal views and queries in the recipient's D3 with that workspace's own provider approvals. **Edit** also allows changes to the original records. Neither level permits changing fields, replacing the owner's layout or issuing invitations. A view that uses unshared inputs can be incomplete.
5. The recipient desktop keeps a working copy and saves pending edits locally across restarts. The owner must be reachable for updates. D3 rechecks access before delivery. It merges independent fields. For conflicting fields, compare the values and choose **Keep latest** or **Apply my change**. A deleted record stays deleted. If the owner declines an edit, review it before retrying or discarding it.
6. In **Settings → Reusable links**, **Change to View** blocks queued writes and retains the readable copy. **Revoke** ends access. When the owner confirms revocation, expiry or deletion, the recipient's D3 removes the copy, its pending edits and its personal views. Connection failures preserve the copy. Conversations and separate outputs remain.

### Use resources together

1. After **Prepare app**, use **Create** to choose **New view of Expenses** for a comparison alongside Income, or **New resource** for a separate Financial Overview. Under **Add resources or conversation results**, choose inputs yourself or ask the provider to suggest matches. Suggestions use only the prompt and checked catalog descriptions. You choose the owner and review access before building.
2. **Use data** makes records available to the view. Choose **Read only** or **Read and edit** for each source. The provider receives the reviewed values. For comparisons it sees field descriptions without image pixels. A live image grant lets the program read the pair. **Model only** supplies generation context without live access.
3. **Embed view** places an independent interactive view inside another. A financial overview can calculate a balance from two read-only inputs and embed a spending chart alongside it. The chart receives its own permissions. Embedding alone gives the report no access to its records. Changes appear without another model call.
4. Use **Add inputs to this revision** to connect more sources. Review additions before applying. **Connected resources → Disconnect** removes a binding. Restoring older code cannot restore a revoked grant. Previously delivered data can remain in code, messages or saved records.
5. Sharing a dashboard shares its layout. Each placed source requires its own access. With reusable links, a browser guest can choose **Open source invitation** and enter the separate link and code from the same desktop. In a second D3 workspace, accept each resource invitation in **Resources**. A read-only source stays read-only even on an editable dashboard. A missing, revoked or deleted source leaves its space intact. A new invitation to the same view restores it. Connection errors keep the layout for retry.

### Share a generated application

For a single recipient, [invite a guest](#invite-a-guest) to the individual view. To choose dataset permissions separately for a reusable link, follow these steps.

1. Use the [private network setup](#connect-a-phone-or-guest) and keep the desktop online. Open the default application view and choose **Share view → Other reusable links**. Enter a private recipient label and an expiry. Create a separate invitation for each person.
2. All resources start private, including the application's own records (`self`). Choose **View records** or **View and edit records** for each dataset. For older applications with stacked views, **Share view** sends the child’s current code. Select its data separately. Every enclosing view must also allow access. Explicit inline embeds use independent invitations. Missing sources are listed in the preview and can prevent a program from running.
3. Inspect **Review code** and the records in the guest preview. Code may itself contain information from the original prompt or data. Editing allows the application to add, change and delete original records. Guests can also submit those permitted operations directly. No invitation grants owner access, reuse or resharing permissions.
4. Choose **Create link and code**. Send the link and code separately. On another device, open the link in a supported Chromium browser and enter the code. Repeat with a different invitation in a separate browser profile to compare access. Editing one authorized record updates the other open views without a model call.
5. Revoke an invitation in **Settings → Reusable links**. Expiry, revocation or changing a shared code version ends access, including on reconnect. Create a new invitation after reviewing revised code. Previously delivered data and code can remain with the recipient.

### Application API

The host loads an HTML body fragment, CSS and vanilla JavaScript in an isolated frame. Bind event handlers in JavaScript after the markup has loaded. Network access, external navigation, popups, host credentials, cross-view messaging and replacing the document with `document.open` or `document.write` are unavailable.

The lowercase `d3` API uses `"self"` for the resource’s own records when present and aliases such as `"source1"` for approved live data. Names are shown under **Connected resources**. A row has a stable `id`, a numeric `version` and a `values` object. Storage paths, access codes and transport details stay outside the API.

| Call | Result |
| --- | --- |
| `d3.writable(name)` | Checks whether this viewer can edit the named input. |
| `await d3.pickResource()` | From a user gesture, opens D3’s picker. Returns only `{resourceId, viewId}` or `null` on cancellation. |
| `d3.embed(element, selection)` | Places a separately isolated view in a sized element. Pass a picker result or a view alias. Returns a function to detach it. |
| `d3.read(name)` | Returns a copy of the current array of rows. |
| `d3.subscribe(name, rows => render(rows))` | Delivers the current rows immediately and after changes. Returns a function to unsubscribe. Closing or replacing the view ends its subscriptions. |
| `await d3.insert(name, values)` | Creates a record with all required fields. |
| `await d3.update(name, row.id, row.version, patch)` | Changes only the supplied fields on that record. |
| `await d3.remove(name, row.id, row.version)` | Deletes a record at the specified version. |

Writes return promises. Catch errors and show them to the user. On conflict, show the updated row and let the user decide whether to reapply the edit. The host tracks a write identity across a dropped response. Retrying a committed request has one effect. A new call from application code represents a new operation. Keep draft controls outside lists redrawn by subscriptions.

Store a selection in ordinary string fields named `resourceId` and `viewId` in the same row. A saved resource keeps the referenced result when you save it or add a reference later. The supplied dashboard uses these fields with its own order, dimensions and collapsed state. The host limits inline views to 32 per frame, 64 across a tree and six levels including the root. Circular references stop at the affected view.

Each view can bind up to 12 inputs. Fresh datasets have 1–32 required string, number or boolean fields and support up to 500 current records. A generated write is refused when the resource history and projected records together exceed 16 million serialized characters. Built-in lists expose `label`, `group` and `done`. Charts expose `label` and `value`. Documents have one `text` record. Comparisons expose two read-only `image` records. Snapshots are read-only. Updates to built-in resources retain their existing history and validation rules.

## Keep or put away work

- New results stay with the conversation by default. **Save to Resources**, **Set as Home** and references from saved resources give them an independent lifetime. Removing a reference leaves the source saved.
- Deleting a conversation removes only its unsaved results. Saved resources remain until manually deleted. You can snooze a resource or conversation and search hidden and archived work. Conversations also support pinning, settling and reopening.

- List edits are versioned. Preview replacements and undo before applying. A stale update is rejected. New generated results leave the input intact.
- Settling a conversation archives it immediately and indefinitely by default. In Settings, an archive delay and permanent deletion are separate options. Preview dates before applying them. To cancel existing timers too, choose **Restore defaults**, preview and apply to all settled work. Pins, pending decisions, active shares, running tasks and dependencies protect work. Removing protection starts a fresh deletion period.
- Enable detailed activity or add snooze presets separately in Settings. **Export data** downloads a private JSON archive including images, messages and saved versions. Use a private recovery file for recovery.

## Connect a phone or guest

### Pair without an account

The default address is loopback only. To try sharing on one desktop, open a guest link in a separate browser profile. For other devices, use a stable HTTPS origin on an authenticated private network, such as [Tailscale Serve](https://tailscale.com/kb/1312/serve). Keep the host and Ollama off the public internet. The proxy must preserve the incoming Host header and forward to 127.0.0.1:4783. For example, with HTTPS already configured on your private network, run the following in separate terminals, substituting your private hostname.

```sh
tailscale serve http://127.0.0.1:4783
D3_ORIGIN=https://desktop.example.ts.net ./D3-linux-x64.AppImage
```

From the desktop, use **Settings → Owner devices**. Open the five-minute invitation on your own phone, request pairing, compare the displayed numbers and approve on the desktop. Pair only your own devices. This gives owner access across the desktop’s workspaces, including model requests and deletion. Revoke devices in Settings. For someone else, [invite a guest](#invite-a-guest).

On iPhone or iPad, use **Share → Add to Home Screen** in Safari. On Android, use **Add to Home screen → Install** in Chrome. Open the installed app once while connected. It may use a separate profile and need its own pairing or guest invitation. A tab also works. Keep the proxy timeout above 10 seconds for live updates.

### Managed access

[D3 desktop releases](https://github.com/david0178418/D3/releases) from 0.5.0 include the [web companion](https://d3.davidgranado.com/) address and Cloudflare connector. Start on your desktop. The companion needs a connected desktop to open a workspace for the first time. Source builds default to local use. Operators can follow [D3 companion operations](managed/README.md) for HTTPS, Clerk, `D3_COMPANION_ORIGIN` and capacity limits.

On a configured desktop, open **Settings → Managed access**, sign in to D3 and confirm the matching code in your browser. An account can register up to three desktops. Use **Allow managed remote access** to control connections and **Approve each new device on a registered desktop** to require review. Signing out stops managed connections and keeps local workspaces and the registration. **Unregister desktop** frees the slot. Direct pairings remain separate.

Open the address shown in **Settings → Managed access** on your phone and sign in with the same account. Use one of the methods shown on the sign-in page. If approval is on, match the web companion identifier on your desktop and approve it. D3 tries a private route when available and can use a managed tunnel or another reachable desktop with the workspace. Guest invitations work without an account. If the service is down, use a previously paired direct address, a local desktop or cached work.

Clerk handles sign-in. The coordination service stores account, device, workspace and invitation identifiers, authorizations and routing metadata. Desktops and browser copies hold the workspace content. Cloudflare terminates HTTPS and can read data passing through its tunnels. There is no application-level end-to-end encryption. To open uncached content, at least one desktop with that workspace must be awake and reachable.

### Sync your desktops

1. For private networking, give both computers reachable HTTPS addresses. In **Settings → Pair another desktop**, create a five-minute link on one computer and request pairing on the other. Approve only a matching number. Alternatively, register both desktops under the same D3 account in a configured deployment.
2. In **Settings → Desktop synchronization**, choose **Review and sync**. **Sync separately** keeps the libraries independent. Merging adds a copy of a local workspace’s contents and permissions to the selected workspace. The original stays separate. Review invitations first because existing workspace guests can gain access to the combined contents.
3. Each participating desktop keeps a complete local copy and can work offline. Changes move between connected desktops. Review conflicting versions in **Desktop synchronization** and choose which to keep. Other changes continue to sync.
4. Choose **Stop syncing** to remove a local copy after another desktop confirms the changes, or keep a detached copy with a new identity and no outgoing invitations. Keep at least one workspace on the desktop. Revoking a pairing cannot erase data already copied to another computer.

### Working offline as an owner

Open D3 while connected in the browser profile you intend to use. The secure origin needs service workers, IndexedDB and Web Locks. Keep that profile private. The browser saves an index, Home, items you **Pin for offline use**, their required views and inputs, pending work and up to 20 other recently opened items. **Settings → Storage on this device** shows estimated usage and lets you clear recent items. Reconnect to finish incomplete downloads or open an item marked **On desktop**. Browser storage limits and eviction can still cause data loss.

Reopen the same address to search the index, organize tasks and edit saved copies. Generated apps require the same browser isolation support as online. Keep D3 open while the browser and a desktop are connected to deliver pending edits. Use **Retry connection** after an interruption. A desktop that is still catching up may need to synchronize before it can accept edits. For received resources, a second delivery from the desktop to the resource owner may still be pending.

Model requests, sharing and desktop settings need a connection. D3 never sends an offline prompt on reconnect. For an interrupted reply, use **Previous model request** to check its status before trying again. Provider sign-in, device administration, importing reusable resource links, restoring confirmed copies and shutdown remain on the desktop.

Independent fields can merge. For a conflict, compare the original, proposed and current values. **Keep latest** drops contested fields. **Apply mine** checks the row version you reviewed. An unavailable record or changed binding can require a fresh edit. If a record schema changes, review and correct the rejected values before applying them. When the desktop cannot verify whether an operation already ran, check its history before making a fresh edit.

You can prepare permanent deletions, side-chat deletions and retention changes offline. These reminders stay in this browser profile. On reconnect, review the current target and confirm each action or discard the reminder. Reconnecting alone never applies them.

### Working offline as a guest

Accept a single-recipient invitation while connected. Open an item and choose **Keep offline**. The browser keeps your current selection, pins, required inputs, unsent work and up to 20 other recent items. Check **Offline storage** before disconnecting. Reopen that invitation in the same profile to work offline. Reusable browser links require a connection.

Allowed edits wait for delivery and access checks. A connection failure or a desktop still catching up preserves the queue. Review rejected edits before discarding them. Read-only access blocks writes. Expiry or confirmed loss of all access to an item removes its cached content, personal views and pending edits. Signing out of the hosted companion clears that account’s local copies. Cancel if prompted to discard edits you still need.

### Private recovery files

In **Settings → Offline copy**, **Download private recovery file** saves confirmed owner data present on this device, inline attachments and eligible pending edits. A selective browser copy can omit entire resources. Use the desktop for a complete owner copy. Store it privately. Received resources, their edits, guest caches and local review reminders are excluded. If browser storage is cleared, reconnect and pair again. The desktop alone cannot recover unsent edits.

Use **Review recovery file** to inspect a trusted file. Resolve current pending edits first.

- In the original workspace, restore pending edits with their original operation IDs so a lost acknowledgement cannot duplicate an insert.
- On the desktop, **Recover confirmed copies** adds separate items with new IDs and preserves links between recovered items. Current history remains intact. A different workspace must be empty or have only its untouched starter dashboard and can import confirmed items only. The desktop accepts recovery requests up to 128 MB and imports each snapshot once.
- Optionally replace activity preferences, snooze presets and future retention settings. Recovery leaves sharing, device access, model permissions and existing deletion timers out of the imported copies.

An ordinary JSON export remains a separate readable archive.

## Storage and current limits

The desktop data directory defaults to `~/.local/share/d3`. Set `D3_HOME` to a dedicated private directory for a separate installation and `D3_PORT` to change the loopback port. Run one host per data directory. Protect the desktop account, disk and backups.

- `desktop.sqlite` identifies the installation and tracks its workspace catalog and pairings. `desktop-settings.json`, `managed.json` and `providers/` contain local preferences or private connection data.
- The original workspace stays in place under `workspace.sqlite`, `files/` and `workspaces/`. Additional workspaces use separate directories under `replicas/`. Desktop databases retain receipts and checkpoints for safe retries and grow with use.
- Browser copies are specific to the origin, browser profile, account and workspace. Direct and hosted addresses use separate storage. Phase 3 starts with fresh D3 storage in each browser profile. It leaves older snapshots and pending work in place without importing them. Finish syncing or save a private recovery file with the old client before upgrading, then pair again.

Clients and desktops negotiate protocol, data format and features separately from release numbers. This preview supports protocol and data version 3. Incompatible connections pause. Update the affected devices, close older companion tabs and reopen D3. Keep browser storage intact while edits are pending.

Run `bun run test:offline` with Playwright Chromium installed or set `D3_CHROMIUM` to a Chromium executable. The suites use temporary workspaces and exercise recovery, conflicting edits and generated applications across connection failures.

Live managed sign-in and off-network tunnels require an authorized staging environment. Physical phone installation, OS login behavior and signed desktop upgrades still need verification before rollout.

## License

D3's source code and documentation are available under the [MIT License](LICENSE).
The D3 name, trademarks, logos, application icons, branding and trade dress are
reserved separately. See [D3 branding](TRADEMARKS.md).
