# D3

Turn a request into an app you can use again. Record observations, track spending or build a tool of your own. Give the same records different views and share the ones you choose. D3 opens in its own Electron window on Windows and Linux. Your workspace is stored on the desktop and in browsers you pair. You control sharing and requests to online providers.

D3 is a preview for small personal workspaces. Start with the desktop. Find packaged builds and their companion link in [GitHub releases](https://github.com/david0178418/D3/releases), or [build from source](#build-from-source). Local use and private network pairing work without a D3 account.

**This pre-release uses a new workspace format.** The 0.7.0 desktop package defaults to `~/.local/share/d3-preview-0.7`. Source builds and explicit overrides keep their existing paths. Use a fresh, private `D3_HOME` for those and a separate browser profile for the companion. Quit the previous version before launching the preview. There is no migration from earlier previews. Finish syncing older edits with the matching old client and keep the original data directory and private exports. Use this build on all participating desktops and browsers, pair again and issue new invitations.

## Try an example

With a packaged build, run `D3-windows-x64.exe` on Windows. This portable app extracts its runtime to a temporary directory at launch. On Linux, run `chmod +x D3-linux-x64.AppImage` and open it. If FUSE is unavailable, try `./D3-linux-x64.AppImage --appimage-extract-and-run`. No account, CLI or model is needed for the examples.

1. On a fresh **Home**, choose **Observing Log**. Add a sighting, then choose **Use this app**. Review which entries to keep. Find your saved log under **Apps**.
2. Try **Grocery Lists** or **To-do List**. Each trial has its own example entries. You can leave a trial without saving an app.
3. Use the **Dashboard** template to arrange other views together. In the saved app, choose **Add to dashboard** and select the log. Drag the grip to rearrange a card or a corner to resize it.

### Find and organize apps

On a phone, **Home**, **Apps** and **Conversations** are at the bottom of the screen. Inside an app, tap **D3** beside its title to ask a question, share it, manage it or go elsewhere. On desktop, navigation stays in the sidebar. **Ask D3**, **Share** and **More** sit beside the app.

Start with **Apps → New app → Describe what you want** to open the finished app as soon as it’s ready. When you start in a conversation, you can use the result there and open it in **Apps**. D3 keeps each completed app, including apps saved from templates, independently of the conversation. A preview, failed build or unaccepted proposal adds nothing to Apps.

- Star an app for quick access in **Favorites**. **Recent** follows the apps you open or work in. Stars and recent use belong to you in that workspace. They’re independent of offline pins, conversation pins and Home.
- **All apps** lists apps alphabetically. Search for an app or one of its views. From **More** on desktop or **D3** on a phone, choose **Rename or change icon**, **Make a copy** or **Snooze** where available. Snoozing hides the app from Favorites and Recent until it returns. Find it under All apps or **Library → Snoozed**.
- Use **Search all work** for a broader search, including conversations. On a phone outside an app, tap **D3** to open the sidebar with workspace selection, Library and Settings.

### Choose Home

Home offers starter templates, recent apps and a place to type a request until you select a saved view. You can put several views together using the Dashboard template. **Change app or view** changes a card and **Remove** leaves the app in Apps. **Make a copy** creates an independent dashboard with live connections to the same sources.

Open an app, select a view beside the title if there’s more than one, then choose **More → Set as Home** on desktop or **D3 → Set as Home** on a phone. Each card and Home remember their own view even if you later change which one opens first from Apps. If Home becomes unavailable, open Apps to choose a replacement.

Home is specific to each device and workspace. A newly paired browser starts with the desktop’s choice. Set a list as Home on your phone and keep the dashboard on your computer. Changes to the list or dashboard itself follow the workspace.

### Workspaces and desktop settings

In desktop **Settings**, enter a name and choose **Create workspace** to start a separate library, or **Rename here** to change the local name. A switcher appears when more than one workspace is available. Each device remembers its selection. All workspaces on a desktop belong to the same owner and share that desktop’s provider connections.

By default, closing the window keeps D3 running while the computer is awake. Launch D3 again or choose **Open D3** in the tray. In **Settings → Desktop**, turn off **Keep D3 running in the tray** to get a quit prompt on close. **Quit D3** interrupts running requests and disconnects devices. Quit before manually replacing the executable.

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

1. Set `prerelease` to `true` for manual previews or `false` for stable updates. Set `version` in `package.json` to the next release number and merge the change through a reviewed PR. Use three decimal components from 0 through 65535 without leading zeros, matching Windows version fields.
2. Build and deploy the matching companion from the verified commit following [companion operations](managed/README.md). For a prerelease verify staging and the separate preview origin before tagging. Leave the stable companion running for existing clients. On that commit, create an annotated tag identical to that version. Use a new version even if an earlier GitHub release was deleted. For example, for `0.5.0` run `git tag -a 0.5.0 -m "D3 0.5.0"` and `git push origin refs/tags/0.5.0`. A `v` prefix, suffix, or mismatched version fails the build. Branch and PR builds use the manifest version without requiring a tag.
3. Check the GitHub Actions run. A tag reuses both packages from a successful `master` push for the same commit and companion origin, waiting up to five minutes for an active build. Otherwise CI builds both x64 packages with verified tunnel connectors. CI checks the running Electron version on each OS and checks the Windows launcher and extracted D3 executable for the product name, version and shell icon. It closes the window, checks background access, relaunches and quits. The signing job checks the matching companion, then signs the tested files. Publication verifies the signatures and tag commit.

For a visual Windows check, inspect the portable file in Explorer, then launch it and check the window and taskbar icons. Close the window and check the D3 tray icon. Reopen D3, then use **Settings → Quit D3**.

## Connect a provider

Browser sign-ins use the system browser. If it opens the wrong profile or fails to launch, keep Settings open and copy the private sign-in link into your preferred browser on the same computer. If clipboard access fails, select the link and copy it manually. Never share the link. Cancel and retry to get a fresh one.

When you need AI, choose **ChatGPT**, **Claude**, or **Grok** below your draft on the desktop. You can also open **Settings → Providers**. **Advanced** includes local Ollama models and the separate Codex connection. D3 keeps your draft and attached files in the open workspace. Signing in never sends the request.

D3 starts with medium effort and a balanced model. Use **Model** and **Effort** below your draft or in provider settings to change them. The choice applies to that connection across the desktop’s workspaces and paired devices until you change it or sign out. Some models manage their own effort.

- **ChatGPT** connects directly to [ChatGPT plan usage](https://developers.openai.com/siwc/token-sharing-open-source). Choose **Continue with ChatGPT**, select the intended account and workspace in your browser, and allow plan usage. D3 prefers [GPT-6.2 Sol](https://developers.openai.com/api/docs/models) when it appears in your [account’s model list](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference). This path needs no CLI or API key. Eligibility, workspace policy, shared allowances, app limits and permitted credits apply. D3 never switches to API billing or a different model on failure.
- **Claude** runs [Claude Code](https://code.claude.com/docs/en/setup) on the desktop. D3 starts with [Sonnet 5.6](https://code.claude.com/docs/en/model-config). Use Claude Code 2.1.354 or later. Setup uses Anthropic’s native installer if the CLI is missing. Choose **Claude subscription** to use plan limits and any extra usage enabled on your account. **Anthropic Console** (requires API key creation permission) and **Anthropic API key** use separate API billing. Complete browser sign-in on the desktop. D3 checks the CLI’s local authentication method before sending each request. A configured key does not prove that the provider will accept it. If the connection becomes unavailable, sign out and reconnect. D3 does not switch billing methods on failure.
- **Grok Build** uses the bundled [Cursor SDK](https://cursor.com/docs/api/sdk/typescript) and starts with [Grok 4.7](https://cursor.com/blog/grok-4-7) at standard speed. Choose **Grok Build Auto** to let the service route requests. Sign in with a paid plan or supply a Cursor API key with `cli:session` access. Browser sign-in creates a personal key with CLI and agent permissions that normally expires after 90 days. D3 uses local agents with no tools and an empty virtual filesystem. Existing Grok CLI logins do not transfer. Live sign-in and inference await verification.
- **Codex** under **Advanced** uses the installed Codex CLI and starts with GPT-6.2 Sol. If missing, D3 runs OpenAI’s installer for your desktop account, which can update your PATH. Sign in with ChatGPT in your browser, use the device code on another device, or enter an OpenAI API key. Use a current CLI. D3 keeps its own Codex profile separate from your terminal login.

Choose the host and provider in the composer. Paired owners can use a model on the connected desktop or a directly reachable [synchronized desktop](#sync-your-desktops) with the same workspace. Review the destination and context before sending, including suggestions for existing items and side chats. The selected computer runs the request with its own provider connection. If it disconnects or its session changes, review the choice again. D3 does not silently switch hosts or models. Your provider’s data policies, account limits and charges apply.

D3 keeps private provider profiles under `providers` in the desktop data directory. These can include API keys, credentials and logs. Profiles stay on that computer. Protect this directory and its backups. **Sign out** disconnects the profile and interrupts its requests. It does not erase provider-side history or revoke your API keys. Revoke keys in the provider dashboard. If a session expires, sign out and back in.

### ChatGPT connection and privacy

Only pair devices you use yourself. D3 sends OpenAI an opaque desktop identifier during authorization and stores the account label, registration, model choices and encrypted credentials locally. The encryption key stays in the desktop credential store. Linux requires an unlocked Secret Service keyring. Connect ChatGPT separately on each execution host.

Sending a message with ChatGPT sends your prompt and included context to OpenAI. Check guest replies and records for personal information before sending. D3 supplies the conversation context for each request, requests no tools and uses the streaming Responses API with server-side response storage disabled. This does not override OpenAI’s data policies. Your ChatGPT conversation history is unavailable to D3.

Use **Manage usage** to check plan usage and credit permissions. If the app or plan limit is reached, requests pause across paired devices. After checking the limit, select a model on the desktop to resume. **Refresh models** updates the account’s available choices. **Sign out** attempts to revoke the renewable session and clears local tokens. D3 keeps registration details so you can reconnect to the same workspace. If revocation fails, disconnect D3 in ChatGPT settings. To switch accounts or workspaces, sign out first. Existing Codex profiles stay separate.

### Ollama

Start [Ollama](https://ollama.com/download) on the same computer and install a local GGUF model that supports structured output. D3 discovers it automatically. Select it under **Advanced** below your draft or from the provider menu if you already have a connection. Tested with Ollama 0.23.1 and `qwen3-coder:30b`, a large model that needs roughly 19 GB of memory on the tested setup. Other models may vary. The integration requires local-only model selection with the `:local` suffix. It uses the [local Ollama API](https://docs.ollama.com/api/authentication) on 127.0.0.1:11434. There is no API key, subscription or metered model charge. Use a trusted local service. You can disable Ollama cloud features with `OLLAMA_NO_CLOUD=1` on the service.

### Attach files

Choose **Attach** in a conversation to select up to 12 files totaling 7 MB. **Save uploads to Apps without AI** stores files of any type without a provider request. Each file has its own records and view. A workspace guest can see saved files. Choose **Saved file** to reuse one in another request.

For AI, attach one or more PNG, JPEG or WebP images, or up to 16 KB total of UTF-8 text and JSON. Image requests require an Ollama model reporting vision support or a connected ChatGPT model advertising image input. Other connections accept text only. Provider context limits also apply. Review the thumbnails, names and destination before choosing **Send request**. The provider receives the full selected files, including embedded metadata, and D3 saves uploads to Apps. Files are excluded from future requests unless you select them again.

Try asking what a screenshot shows. To build an app with the files, describe how it should use them. Review the proposed app separately. Each selected file starts as a read-only input that you can remove. The app can read its live inputs at runtime. Generation receives the reviewed metadata and descriptions, without a second copy of the file contents.

### Start or continue a conversation

**New conversation** starts without an app attached, even when an app is Home. **Ask D3** inside an app starts a fresh request about the selected view. Opening the panel sends nothing. You can close it and return to an unsent draft. D3 creates a conversation when you submit the first request.

Use **Include an app** to add context. Check the names and views, adjust **Include entries** or choose **Remove** before sending. For ordinary messages, **Send** goes directly to the selected provider. With apps or files attached, **Review request** shows what will go to the provider, including any hidden entries. Choose **Send request** to continue. Switching provider or desktop during a conversation also opens review. **Ctrl+Enter** (**Cmd+Enter** on Mac) follows the same send or review path. **Stop** interrupts a running request.

To continue, open **Conversations** or choose **Conversation history** in any app the discussion involved. The same conversation can appear in several app histories. This gives no extra access to an app or its messages. Check the current app context and **Previous messages** before you reply. D3 includes whole recent messages in order, up to 20,000 characters, and shows how many it omits. This can include D3’s replies and guest responses. Earlier file attachments, activity, side chats and other conversations are excluded.

One request can include several changes. For example, ask to add milk to Groceries and create a view grouped by aisle. Check each proposed action and its target. For an app or view, use **Adjust request or destination** to correct the prompt or choose where the result belongs. You can approve or decline parts separately. Reviewing a question does not authorize changes to your records.

Python calculations are unavailable on Windows. On Linux, Python runs only when the Linux isolation probe succeeds. It requires system Python 3, user namespaces, Bubblewrap with nested namespaces disabled, libffi 8 and libseccomp 2. A fresh temporary filesystem, syscall restrictions and resource limits restrict each run. Printed text appears in the conversation. Python has no direct access to attachments. Scratch files disappear. If isolation fails, Settings explains why calculations are disabled. Other tools still work.

## Ask a side question

Open **Side chat** in a conversation’s header to ask a question while the main conversation stays open. You can also select part of a D3 reply and choose **Ask in side chat**, or enter `/side` or `/btw` followed by a question in the conversation. On small screens, close the panel to return to the conversation.

1. Check **Main conversation text** and choose **Send**. A new side chat starts with the main conversation’s recent text. File contents, app code, connected datasets, activity and other side chats stay out. D3 asks for review when you switch destinations or start with guest messages.
2. Follow-ups use that same point in the main conversation and the recent exchanges in this side chat. Each history is limited to 10,000 characters. The preview indicates omissions. Choose **New** to start from the latest state.
3. Replies are text only. **Add to main draft** appends an answer for you to edit before sending. Each conversation has its own **Stop** control. Ollama may queue requests on a busy computer.

Close the panel to leave a chat running. Return through **Side chat** or search for a question or answer. Chats are saved with their conversation on the desktop and available to paired owner devices. They are included in private exports and excluded from guest links. Stop or finish running chats before archiving or deleting the conversation. **Reopen** lets you continue. Deleting the conversation also deletes its side chats.

## Build a local application

Describe the app in a new conversation or from **Apps → New app**. Try “Make an editable to-do list. Start with Call Sam and Water plants. Add a new task from a text box and button. Give each task a checkbox that toggles completion and a Delete button.” D3 can answer directly or propose one or more actions. Choose **Adjust request or destination** to edit an app request. Use **Advanced options** to choose additional inputs.

When a message asks for one independent app, D3 can build it immediately on the same desktop with the selected provider. Automatic creation is limited to private workspaces without attached apps, files or guest messages. Multiple actions, other desktops and older clients can still ask you to choose **Build app**. If you ask for a revision, check the code and data being sent before choosing **Generate proposal**. You can inspect the result before applying it.

The conversation shows the current step and elapsed time. With ChatGPT on the connected desktop, you can also see commentary when available, incoming answer text and progress as the layout, styles and behavior arrive. Partial output is temporary. Open **Activity** for details or choose **Stop** to cancel.

Automatic builds use built-in guidance and starter templates only. To include workspace templates, apps or views, enable **Advanced → App generation → Review design guidance before building** in a new conversation. Open **Design guidance → What the model sees** in the build review to inspect the matched descriptions. For discovery, D3 can make one extra call to the same provider with your request, built-in guides and sanitized descriptions of structure and interactions. This call may incur charges. Design discovery excludes code, records and conversation history and grants no access to the source. For a complete match, D3 can use the template locally with its setup and views, leaving out the example entries. You can uncheck individual matches or turn off **Let the model choose optional design guidance**. Asking to start from scratch also turns off that guidance. When a separate generation request is needed, it includes the context you approved.

Open the finished app in **Apps**. Its views use the same records. Calculators and reports can have no records of their own. Open **More → Manage app** on desktop or **D3 → Manage app** on a phone. Under **Data**, use **Manage records** where available to edit without a model. Under **History**, **Record history** shows earlier values.

To change an app you own, use **Ask D3** in the app or continue its conversation. Try “Add quantities and hide prices” or “Keep my shopping lists by week.” Review the assumptions and try the preview with saving disabled. For larger datasets the provider sees up to eight examples from each of the app’s own collections. D3 applies the proposed rules locally to every entry. Defaults apply to new entries. An unknown old price stays unknown. Choose **Revise request** to correct the proposal or **Discard proposal** to leave the app alone.

Applying a revision keeps the same app, Home and compatible views. Hiding a field keeps its values in the records. People with access to those records or a view using them may still see those values. Check the sharing notice before applying. To work independently, ask for a separate app with a one-time import. Existing invitations stay with the original. Check any new live connections and remember that workspace guests can see the new app.

Under **Manage app → History → App history**, preview a previous view without contacting a provider. Restore it with today’s records when it still fits. When an earlier record snapshot is available you can also save it as a separate app, leaving later edits in the original. A recovered copy starts without live connections or invitations.

Generated programs can make mistakes. D3 checks structure, syntax, field types and permissions. Try a new program with sample data before giving it write access to important records. A failed view can be closed, reopened or revised. Use D3 desktop or a recent Chromium browser with the `Connection-Allowlist` policy available. Preserve that response header through any proxy. If the isolation check fails, D3 disables app views, including template examples.

### Views and questions about your work

Choose **Manage app → Views → Create another view**. For example, add a task board grouped by category. Review the current fields and records, including hidden rows, and any extra inputs. **Open this view first** changes which view opens from Apps.

**Delete view** removes that view and its code history. Cards using it become unavailable until you select another view. To delete the default view, choose its replacement first. This ends invitations to the old view and reusable links for the app. Single-recipient access to the whole app or workspace continues. **Delete app** removes all its views and owned records. Independent sources remain.

For a focused question about an app’s records, open **Manage app → Data → Ask about this app**. **Ask a question** cannot save edits. **Suggest changes** proposes specific updates, additions or removals. Choose **Review records**, then **Send question** or **Suggest changes**. Check proposed changes before applying. Cancel before approval to send nothing. Unapplied proposals in this tool expire after 15 minutes or when the host restarts. Retries use the same changes without repeating the model request.

### Try or create a template

Go to **Apps → New app → Browse templates**. Try **Grocery Lists**, **To-do List** or a workspace template with example entries. Trying a template is private and needs no model. An unchanged built-in starter can go directly to the selected provider. For personal drafts, review the code, fields, entries and previous messages before choosing **Revise draft**.

Check which entries and reusable setup will carry over. **Use this app** creates an independent app. Example entries stay behind unless you choose to keep changes to them or they are required by an entry you keep. Check the workspace audience before creating the app.

To make your own, open an app and choose **Manage app → Create template**. Review the design, code, defaults, setup and example entries for personal information or live connections before choosing **Save template**. A saved template appears under **Workspace templates**. Use **Edit template** to change it for future use or **Share** to invite someone to the template. Changing or deleting a template leaves existing apps alone.

### Invite a guest

Choose **Share** in an app or beside a conversation result. Choose what the recipient should be able to do. Viewing and editing use a single-recipient invitation when supported. **Give someone their own copy** shares a template with example or empty data. Opening the sharing options alone sends nothing.

Check the connection notice. A link to this computer’s local address only works here. To share across devices, use a [private address or configured companion](#connect-a-phone-or-guest). For broader access, choose **Advanced options** or **Settings → Guest invitations**. Set the recipient label, access and optional expiry. Without an expiry, a single-recipient invitation continues until revoked or the item is deleted. Choose the narrowest scope that fits.

| Scope | What the guest receives |
| --- | --- |
| **Just this view** | The interface, its code and the inputs it uses. Edit allows writes through the view’s permitted operations. The guest gets no independent access to the underlying items. |
| **All data and related views** | All current records, including hidden rows, future changes and views whose required inputs the guest can access. Guests can save a personal view on their device. |
| **Just this template** | The saved template design, example data and future updates. Editors can change the template for future uses. |
| **Entire workspace** | Current and future apps, records, permitted views and saved templates owned here. Editors can create and change content. Optionally include read-only main conversation text. Side chats and private template drafts stay private. |

A whole-workspace guest can see a newly created app immediately, even if the conversation that produced it is private. Review the audience shown before creation and on the result. An invitation to one app, view or template leaves other apps private.

Overlapping invitations give the guest the strongest active permission for each item. A view inherited through its inputs requires access to all of them and takes the most restrictive permission. Review code, bound data and images before sharing. Guests cannot use the owner's AI accounts, administer devices or issue invitations.

Choose **Create invitation** and send the link and one-time code separately. The code is shown once. The recipient label does not verify identity. The first person with both can accept in a browser. Anonymous guests need a fresh invitation for each browser profile or device. Signing in to the hosted companion can associate existing guest access in that profile with the D3 account and make it available on other signed-in devices.

Check **Pending** or **Accepted** in **Guest invitations**. Choose **Make read-only** or **Revoke** there. Review other grants that may still allow access. Disconnected devices learn of revocation when they reconnect. D3 cannot recall outside copies, exports or information already sent to providers.

### Reusable links

Choose **Share → Advanced options → Reusable link**. For a conversation, **Options → Share messages** creates a snapshot of selected conversation text. Anyone holding a reusable link and code can open it while valid and the originating desktop is reachable. Revoke these links under **Settings → Reusable links**. Use the desktop's [private network address](#connect-a-phone-or-guest) for these links.

### Share an item with another D3 desktop

For browser access, use a [single-recipient invitation](#invite-a-guest). To let someone import an item into their own D3 desktop, use a reusable link.

1. Open the app, choose **Share → Advanced options → D3 import link**, enter a recipient and choose **View** or **Edit**. Send each recipient a separate link and code through separate channels.
2. Review the default view's code and **all** records before sharing. The invitation includes filtered records, future edits and future versions of the default view. Other items, histories, credentials and conversations stay private. Check for details copied into code. Only share with trusted people who may save copies or use external providers.
3. A guest opens the link in a supported Chromium browser and enters the code. Guests use only the predefined view, without model access. To use a separate D3 workspace, open **Apps → Open shared item** on the recipient's desktop and enter the link and code. Choose **Add to Apps**. Only use invitations from trusted hosts. The desktop stores the invitation privately to reconnect.
4. Either access level allows personal views and queries in the recipient's D3 with that workspace's own provider approvals. **Edit** also allows changes to the original records. Neither level permits changing fields, replacing the owner's view or issuing invitations. A view that uses unshared inputs can be incomplete.
5. The recipient desktop keeps a working copy and saves pending edits locally across restarts. The owner must be reachable for updates. D3 rechecks access before delivery. It merges independent fields. For conflicting fields, compare the values and choose **Keep latest** or **Apply my change**. A deleted record stays deleted. If the owner declines an edit, review it before retrying or discarding it.
6. In **Settings → Reusable links**, **Change to View** blocks queued writes and retains the readable copy. **Revoke** ends access. When the owner confirms revocation, expiry or deletion, the recipient's D3 removes the copy, its pending edits and its personal views. Connection failures preserve the copy. Conversations and separate outputs remain.

### Use items together

1. Choose **Adjust request or destination** on a proposed app. Under **Destination**, choose **Add a view · Expenses** for a comparison alongside Income, or **Create an independent app** for a separate Financial Overview. Open **Advanced options** for inputs. Choose inputs yourself or ask the provider to suggest matches. Suggestions use only the prompt and checked catalog descriptions. You choose the owner and review access before building.
2. **Use data** makes records available to the view. Choose **Read only** or **Read and edit** for each source. The provider receives the reviewed values. For a file, a live data grant also lets the app read the file contents at runtime. **AI only** supplies generation context without live access.
3. **Embed view** places an independent interactive view inside another. A financial overview can calculate a balance from two read-only inputs and embed a spending chart alongside it. The chart receives its own permissions. Embedding alone gives the report no access to its records. Changes appear without another model call.
4. Use **Advanced options** to connect more sources. Review additions before applying. **Manage app → Connections → Disconnect** removes a binding. Restoring older code cannot restore a revoked grant. Previously delivered data can remain in code, messages or saved records.
5. Sharing a dashboard shares its view. Each placed source requires its own access. With reusable links, a browser guest can choose **Open source invitation** and enter the separate link and code from the same desktop. In a second D3 workspace, accept each D3 import link in **Apps**. A read-only source stays read-only even on an editable dashboard. A missing, revoked or deleted source leaves its space intact. A new invitation to the same view restores it. Connection errors keep the card in place for retry.

### Share a generated application

For a single recipient, [invite a guest](#invite-a-guest) to the individual view. To choose dataset permissions separately for a reusable link, follow these steps.

1. Use the [private network setup](#connect-a-phone-or-guest) and keep the desktop online. Open the default application view and choose **Share → Advanced options → Reusable link**. Enter a private recipient label and an expiry. Create a separate invitation for each person.
2. All inputs start private, including the application's own records (`self`). Choose **View records** or **View and edit records** for each dataset. For older applications with stacked views, **Share view** sends the child’s current code. Select its data separately. Every enclosing view must also allow access. Explicit inline embeds use independent invitations. Missing sources are listed in the preview and can prevent a program from running.
3. Inspect **Review code** and the records in the guest preview. Code may itself contain information from the original prompt or data. Editing allows the application to add, change and delete original records. Guests can also submit those permitted operations directly. No invitation grants owner access, reuse or resharing permissions.
4. Choose **Create link and code**. Send the link and code separately. On another device, open the link in a supported Chromium browser and enter the code. Repeat with a different invitation in a separate browser profile to compare access. Editing one authorized record updates the other open views without a model call.
5. Revoke an invitation in **Settings → Reusable links**. Expiry, revocation or changing a shared code version ends access, including on reconnect. Create a new invitation after reviewing revised code. Previously delivered data and code can remain with the recipient.

### Application API

The host loads an HTML body fragment, CSS and vanilla JavaScript in an isolated frame. Bind event handlers in JavaScript after the markup has loaded. Network access, external navigation, popups, host credentials, cross-view messaging and replacing the document with `document.open` or `document.write` are unavailable.

The lowercase `d3` API uses `"self"` for the resource’s primary records when present and aliases such as `"source1"` for approved live data. Names are shown under **Manage app → Connections**. A row has a stable `id`, a numeric `version` and a `values` object. A file row additionally has a host-managed `file` object with a `name` and a data URL in `url`. Read it from `d3.read` or `d3.subscribe` using the same dataset grant. Record edits can change declared values only. Storage paths, access codes and transport details stay outside the API.

An app can own up to 12 additional named collections. Its views use the same calls with each collection name, for example `d3.read("weeks")`. A string field with `references: "weeks"` stores the ID of a row in that collection. Subscribe to both collections, update the reference to move an entry, and move or remove related entries before removing their parent.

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

Store a selection in ordinary string fields named `resourceId` and `viewId` in the same row. The referenced app exists independently of the selection. The supplied dashboard uses these fields with its own order, dimensions and collapsed state. The host limits inline views to 32 per frame, 64 across a tree and six levels including the root. Circular references stop at the affected view.

Each view can bind up to 12 inputs. Each collection has 1–32 string, number or boolean fields. Missing optional values are absent from `values`. Preserve the distinction between a missing value and zero, false or empty text. The limit of 500 current records is shared across the app’s collections. A generated write is refused when the resource history and projected records together exceed 16 million serialized characters.

## Keep or put away work

- **Conversations** opens on **Active**. Find earlier work under **Settled**, **Snoozed** and **Archived** or use search. Unread replies are marked. Pin an active conversation for quick access.
- D3 can settle a conversation when the model indicates the whole request is complete. Clarifications, failures and unfinished changes stay active. You can finish a discussion with **Options → Settle**. Stop running work and apply or decline pending changes first. The last reply stays on screen. Reading leaves a conversation settled. Reply to continue the same conversation or choose **Reopen**.
- Settled conversations stay in history indefinitely by default. **Options → Archive** archives immediately. In **Settings → Archive & deletion**, automatic archiving and permanent deletion after archiving are separate, optional timers. Preview dates before applying them. To cancel existing timers too, choose **Restore defaults**, preview and apply to all settled work. Pins, pending reviews, active shares, running requests and dependencies can prevent automatic deletion. When protection ends, the deletion period starts again.
- **Options → Delete conversation** permanently removes messages and side chats. Manual or automatic conversation cleanup leaves apps, records, views, dashboard cards and Home intact. Delete an app separately after checking the effects on its records, links and other apps.
- Record edits are versioned. Review proposed changes before applying. A stale update is rejected.
- Enable detailed activity or add snooze presets separately in Settings. **Export data** downloads a private JSON archive including saved files, messages, saved versions and templates. Use a private recovery file for recovery.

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

[D3 desktop releases](https://github.com/david0178418/D3/releases) from 0.5.0 include the web companion address for their release channel and Cloudflare connector. Start on your desktop. The companion needs a connected desktop to open a workspace for the first time. Source builds default to local use. Operators can follow [D3 companion operations](managed/README.md) for HTTPS, Clerk, `D3_COMPANION_ORIGIN` and capacity limits.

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

Reopen the same address to search the index, organize conversations and edit saved copies. You can try a starter template, save an independent app and edit its records offline. App views require the same browser isolation support as online. Keep D3 open while the browser and a desktop are connected to deliver pending edits. Use **Retry connection** after an interruption. A desktop that is still catching up may need to synchronize before it can accept edits. For shared items, a second delivery from the desktop to the owner may still be pending.

Model requests, sharing and desktop settings need a connection. D3 never sends an offline prompt on reconnect. For an interrupted reply, use **Previous model request** to check its status before trying again. Provider sign-in, device administration, importing shared items, restoring confirmed copies and shutdown remain on the desktop.

Independent fields can merge. For a conflict, compare the original, proposed and current values. **Keep latest** drops contested fields. **Apply mine** checks the row version you reviewed. Compatible edits can follow a renamed field. If an offline entry now needs a destination such as a shopping trip, choose where it belongs. An unavailable record or changed binding can require a fresh edit. When the desktop cannot verify whether an operation already ran, check its history before making a fresh edit.

You can prepare permanent deletions, side-chat deletions and retention changes offline. These reminders stay in this browser profile. On reconnect, review the current target and confirm each action or discard the reminder. Reconnecting alone never applies them.

### Working offline as a guest

Accept a single-recipient invitation while connected. Open an item and choose **Keep offline**. The browser keeps your current selection, pins, required inputs, unsent work and up to 20 other recent items. Check **Offline storage** before disconnecting. Reopen that invitation in the same profile to work offline. Reusable browser links require a connection.

Allowed edits wait for delivery and access checks. A connection failure or a desktop still catching up preserves the queue. Review rejected edits before discarding them. Read-only access blocks writes. Expiry or confirmed loss of all access to an item removes its cached content, personal views and pending edits. Signing out of the hosted companion clears that account’s local copies. Cancel if prompted to discard edits you still need.

### Private recovery files

In **Settings → Offline copy**, **Download private recovery file** saves confirmed owner data present on this device, inline attachments and eligible pending edits. A selective browser copy can omit entire items. Use the desktop for a complete owner copy. Store it privately. Received items, their edits, guest caches and local review reminders are excluded. If browser storage is cleared, reconnect and pair again. The desktop alone cannot recover unsent edits.

Use **Review recovery file** to inspect a trusted file. Resolve current pending edits first.

- In the original workspace, restore pending edits with their original operation IDs so a lost acknowledgement cannot duplicate an insert.
- On the desktop, **Recover confirmed copies** adds separate items with new IDs and preserves links between recovered items. Current history remains intact. A different workspace must be empty and can import confirmed items only. The desktop accepts recovery requests up to 128 MB and imports each snapshot once.
- Optionally replace activity preferences, snooze presets and future retention settings. Recovery leaves sharing, device access, model permissions and existing deletion timers out of the imported copies.

An ordinary JSON export remains a separate readable archive.

## Storage and current limits

Back up `~/.local/share/d3-preview-0.7` for the packaged 0.7.0 preview. The stable desktop and source builds default to `~/.local/share/d3`. An explicit `D3_HOME` takes precedence for all builds. Set `D3_HOME` to a dedicated private directory for a separate installation and `D3_PORT` to change the loopback port. Run one host per data directory. Protect the desktop account, disk and backups.

- `desktop.sqlite` identifies the installation and tracks its workspace catalog and pairings. `desktop-settings.json`, `managed.json` and `providers/` contain local preferences or private connection data.
- The original workspace stays in place under `workspace.sqlite`, `files/` and `workspaces/`. Additional workspaces use separate directories under `replicas/`. Desktop databases retain receipts and checkpoints for safe retries and grow with use.
- Browser copies are specific to the origin, browser profile, account and workspace. Direct and hosted addresses use separate storage. Keep older browser profiles intact for use with the matching client.

Clients and desktops negotiate protocol, data format and features separately from release numbers. This preview uses protocol version 4 and data format 6. Incompatible connections pause. Older built-in results are unsupported. Keep workspaces containing them with the matching older build. Use matching clients with a new workspace. Keep browser storage intact while edits are pending.

Run `bun run test:offline` with Playwright Chromium installed or set `D3_CHROMIUM` to a Chromium executable. The suites use temporary workspaces and exercise recovery, conflicting edits and generated applications across connection failures.

Live managed sign-in and off-network tunnels require an authorized staging environment. Physical phone installation, OS login behavior and signed desktop upgrades still need verification before rollout.

## License

D3's source code and documentation are available under the [MIT License](LICENSE).
The D3 name, trademarks, logos, application icons, branding and trade dress are
reserved separately. See [D3 branding](TRADEMARKS.md).
