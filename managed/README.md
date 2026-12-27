# D3 companion operations

The desktop works without this service. Build without `D3_COMPANION_ORIGIN` for local use. These instructions cover the D3 operator's deployment. Each environment needs its own Worker name, Durable Object, HTTPS domain, tunnel DNS zone, Clerk instance and secrets.

## Stage locally

Run from the repository root with the project Bun version and Wrangler 4.177.0 on PATH.

```sh
bun install --frozen-lockfile
bun run check
bunx tsc --noEmit --project managed/tsconfig.json
bun test tests/managed.test.ts
bun run build
wrangler deploy --config managed/wrangler.jsonc --dry-run --outdir build/companion-worker
wrangler dev --local --config managed/wrangler.jsonc --port 8787
```

Open `http://localhost:8787/`, `/pair` and `/invite`. The development origin is exact. Change `COMPANION_ORIGIN` for another address. Check the root service worker controls the reloaded tab and opens the cached shell offline. Verify `/isolated.html` retains its sandbox CSP and `Connection-Allowlist`, and `/frame.html` has a sandbox without same-origin permission. Trigger the cleanup job locally at `/cdn-cgi/local/scheduled`. The checked-in configuration has zero capacity and no credentials. Use a separate HTTPS staging environment for provider tests.

## Configure an authorized environment

1. Copy `managed/wrangler.jsonc` to `managed/stage.local.jsonc`. Set a unique Worker name. Add a custom domain entry such as `"routes": [{"pattern":"companion.example.org","custom_domain":true}]`, using the D3-controlled domain assigned to this environment. Set `COMPANION_ORIGIN` to the matching HTTPS origin without trailing slash. Keep [Worker-first routing](https://developers.cloudflare.com/workers/static-assets/binding/) and exact HTML file handling. Deploy the full static shell from `dist/companion`. Keep public URLs, Clerk configuration and tunnel domains separate. Exclude tunnel hosts from Worker routes, HTML rewrites, additional scripts and caching.
2. In the environment's Clerk application, enable Google, Microsoft, Apple and email verification codes for sign-in and sign-up. Configure provider callbacks, allowed origins and redirects for this deployment, including `/sign-in`. Set `CLERK_ISSUER` to its exact HTTPS Frontend API origin and `CLERK_PUBLISHABLE_KEY` to its public key. The dedicated sign-in page uses [Clerk's JavaScript SDK and UI](https://clerk.com/docs/js-frontend/getting-started/quickstart). The Worker [verifies signatures and token claims](https://clerk.com/docs/guides/sessions/manual-jwt-verification) against this issuer and origin. Provider accounts for AI are separate.
3. Set `CF_ACCOUNT_ID`, `CF_ZONE_ID`, and `TUNNEL_ZONE` for the controlled DNS zone. D3 allocates a fresh single-label hostname under the zone for each lease. Confirm TLS covers it. Set `CAPACITY` to the approved D3 pool after reserving headroom for other tunnels, DNS records, API rate limits and provider quotas. Use a dedicated pool and account for all disconnected or pre-existing allocations. Keep this number within the approved allowance. Set `MONTH_TO_DATE_USD` to the latest operator-supplied cost from billing and refresh it with each reporting interval. The service does not read invoices.
4. Set Worker secrets through the deployment secret manager or `wrangler secret put NAME --config managed/stage.local.jsonc`. Use `CF_API_TOKEN` scoped to [tunnel management and DNS editing](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel-api/) for this account and zone, `OPERATOR_TOKEN` for private capacity queries and `ALERT_URL` for an HTTPS webhook accepting aggregate JSON. Do not put secret values in source, local config, CLI history or logs. Disable request body, header and sensitive URL logging at the edge. Enable rate limits for public sign-in and discovery.
5. Set `D3_COMPANION_ORIGIN` to this same HTTPS origin during desktop packaging to embed the default. A runtime value overrides it, and an empty runtime value disables managed access. Optionally set the existing `D3_ORIGIN` to a trusted HTTPS direct route for LAN use. Install [cloudflared](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/) in PATH, select an absolute `D3_CLOUDFLARED` executable or bundle the connector below. Allow outbound tunnel connectivity on port 7844. No login service or inbound router rule is needed.

The desktop registers after a five-minute browser confirmation using a one-time challenge. Confirm the matching code only on a desktop you started. A browser session lasts seven days and a desktop session lasts thirty days. Renew expired sessions using the same account. Revoke individual devices in Settings. Sign-out stops managed connections and retains the desktop's registration. Unregister while signed in to release its slot. On a shared computer, keep different owners in separate OS profiles and separate D3 data directories. Unregistering does not erase local workspaces.

## Connector builds

Use the pinned [cloudflared release](https://github.com/cloudflare/cloudflared/releases/tag/2026.12.2). The optional preparation commands verify SHA-256 before writing to the ignored build directory. The packager includes the corresponding [Apache license](https://github.com/cloudflare/cloudflared/blob/2026.12.2/LICENSE) alongside the supplied binary.

```sh
D3_CLOUDFLARED_LINUX="$(bun managed/prepare-connector.ts linux)"
D3_CLOUDFLARED_WINDOWS="$(bun managed/prepare-connector.ts windows)"
export D3_CLOUDFLARED_LINUX D3_CLOUDFLARED_WINDOWS
bun run desktop --windows
```

Verify both packaged binaries and notices, OS signing, connector startup, sleep recovery and exit before rollout. Check provider terms for the intended distribution, including [service restrictions](https://www.cloudflare.com/terms-update/), [Tunnels for Platforms](https://developers.cloudflare.com/tunnel/features/tunnels-for-platforms/) and [account limits](https://developers.cloudflare.com/cloudflare-one/account-limits/). Confirm the actual contract, zone record limits and quotas with the operator. Provider defaults are insufficient authorization to spend or resell access.

## Deploy, monitor and recover

After deployment approval, run the dry-run command above with the environment config, then `wrangler deploy --config managed/stage.local.jsonc`. Record the Worker version ID and the prior known-good version. Verify all four Clerk routes, desktop confirmation, direct and off-network connections, device rejection, account isolation, sign-out, invitation failover and safe offline recovery. Confirm the minute cron runs, the webhook receives a test threshold series and operators can query `POST /operations` using a bearer token. Perform live testing in staging before a separate production approval.

The operations response includes current allocation count, capacity, usage percentage, saturation, recently connected tunnels, cumulative coordination requests and errors, and the configured cost figure. Alert once on crossing each threshold. At 5% verify adoption and monitoring, at 70% review headroom, at 85% prepare approved capacity, and at 95% escalate. Recovery below a level rearms it. The outbox retries failed deliveries each minute. Deduplicate by event ID. At capacity, existing allocations remain active and new desktops keep registering and retrying. D3 never purchases capacity. Reconcile failed cleanups and unrelated tunnels against provider inventory before changing the configured pool.

A desktop checks readiness and reports routes about every 45 seconds. Disconnected leases count toward capacity. Cleanup starts after two hours without a connected heartbeat or one hour for a never-connected lease. Cleanup isolates the old lease before deleting its DNS record and tunnel. Reconnection can allocate a different endpoint. A failed cleanup retains its reservation for retries. Do not repoint invitation URLs, copy connector tokens, or remove a live lease during an update.

For a [rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/), check the previous Worker understands the current Durable Object schema and cached companion protocols. Use `wrangler rollback VERSION_ID --config managed/stage.local.jsonc` when compatible. If storage migrations prevent a rollback, redeploy the known-good shell and compatible Worker against the existing namespace. Keep assets and Worker together. Retest an already-open tab, an offline restart and a new browser. The service worker stages an integrity-checked shell and waits for old clients to close. Never clear browser storage to force an update while edits may be pending.

## Trust and storage

Cloudflare terminates HTTPS and carries workspace traffic over its encrypted tunnel to the desktop's loopback service. The provider can read traffic. D3 makes no application-level end-to-end encryption claim. The coordination Worker serves the static companion and handles account, authorization and route lookups. Data requests go directly to a desktop endpoint. Its SQLite Durable Object retains account mappings, device registration, authorization metadata, workspace and invitation identifiers, routing, lease and aggregate operational state. Invitation codes, files, conversations, model credentials and offline changes stay out of coordination. Browser caches stay scoped to the origin and browser profile. Limit access to the desktop's private data directory and the hosted origin. A compromised endpoint or host can expose its data.

When managed services are unreachable, use a previously paired direct route or the local desktop. Cached work stays on the device. Retry managed authorization when the service returns. Verify actual Chrome and Safari behavior for cross-origin LAN access. Do not weaken TLS or generated-app isolation to work around browser rules.
