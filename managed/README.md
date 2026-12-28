# D3 companion operations

The desktop works without this service. Build without `D3_COMPANION_ORIGIN` for local use. Each environment has its own Worker, Durable Object, Pages project, HTTPS origin, Clerk instance and configuration. Tunnel DNS must be in a Cloudflare zone with wildcard TLS. The companion can use external DNS.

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

## Deploy D3 through Pages

The D3 companion uses a [Pages custom subdomain](https://developers.cloudflare.com/pages/configuration/custom-domains/) with a DNS-only CNAME. D3 uses Cloudflare DNS for `davidgranado.com`, including the single-label `d3-<uuid>.davidgranado.com` tunnels. Other deployments can keep the companion’s DNS at an external provider. A [service binding](https://developers.cloudflare.com/pages/functions/bindings/#service-bindings) forwards the original request to the private Worker. Only that Worker serves the application, sets isolation headers, accepts coordination requests and runs cleanup. The Worker rejects other origins, including Pages preview URLs.

| Environment | Companion | Pages project | Worker |
| --- | --- | --- | --- |
| staging | `d3-staging.davidgranado.com` | `d3-davidgranado-staging` | `d3-companion-staging` |
| preview | `d3-preview.davidgranado.com` | `d3-davidgranado-preview` | `d3-companion-preview` |
| production | `d3.davidgranado.com` | `d3-davidgranado` | `d3-companion-production` |

1. In Clerk, use the D3 development instance for staging and a live Clerk instance configured for the intended preview or production origin. Enable email verification codes for both sign-up and sign-in. Configure each social provider only with credentials authorized for that environment. Set the application origin and `/sign-in` path. In production add the exact Clerk verification records at the DNS provider, wait for TLS, and [restrict allowed subdomains](https://clerk.com/docs/guides/dashboard/dns-domains/subdomain-allowlist) to the D3 site. Never add tunnel hosts to that list. The Worker verifies sessions against the public issuer keys. It does not need a Clerk secret key.
2. Authenticate Wrangler with a deployment token scoped to the account's Workers Scripts and Pages. Cloudflare requires an account-level `workers.dev` subdomain for version uploads. Keep both Worker routes and preview URLs disabled. In the operator environment set `CLOUDFLARE_ACCOUNT_ID`, `CF_ZONE_ID`, `TUNNEL_ZONE`, `CAPACITY`, `MONTH_TO_DATE_USD` and the instance's `CLERK_PUBLISHABLE_KEY`. The tunnel zone and ID belong to the account that owns the tunnels. Use a separate runtime token with Cloudflare Tunnel Edit and DNS Edit on that zone. Keep both tokens out of the desktop, Pages and public configuration.
3. On first deployment, prepare a private JSON file outside the checkout containing `CF_API_TOKEN` (runtime), a unique random `OPERATOR_TOKEN`, and optionally an authorized HTTPS `ALERT_URL`. Without a webhook, generated configurations emit aggregate threshold events to Workers Logs with invocation logging disabled and query strings redacted. Search for `D3 capacity alert`. Log delivery is best effort. Cloudflare can drop events after the free ingestion limit, and only failed webhook deliveries are retried. Point `WORKER_SECRETS` at this file. Use separate files for staging and production. Wrangler binds these as encrypted secrets. Omit `--secrets-file` on subsequent deployments that retain the current secrets.
4. Run the local checks above, then deploy staging first. After staging, use `stage=preview` and `project=d3-davidgranado-preview` for 0.6.0. Use separate coordination storage, secrets and an approved tunnel allocation. Keep the production Worker and Pages binding on 0.5.0. Only stable releases target production. Each deployment updates assets and the coordination API together. Pages only needs redeployment when its forwarding code or binding changes.

```sh
stage=staging
project=d3-davidgranado-staging
bun managed/configure.ts "$stage"
wrangler deploy --config "managed/$stage.local.jsonc" --dry-run --outdir build/companion-worker
wrangler deploy --config "managed/$stage.local.jsonc" --secrets-file "$WORKER_SECRETS"
wrangler pages project create "$project" --production-branch master --force  # first deployment only
(cd "build/pages/$stage" && wrangler pages deploy --project-name "$project" --branch master)
```

5. With Wrangler 4.177.0, `--force` on the initial project creation keeps agent-driven deployments on Pages. Without it, creating a project from the repository root can publish the wrong directory as a standalone Worker. Attach the matching custom domain in Pages first. At the authoritative DNS provider add the matching `d3-staging`, `d3-preview` or `d3` CNAME to the actual Pages project hostname. For 0.6.0 add only the preview record after staging and leave the production `d3` record unchanged. Do not change the apex, mail records or nameservers. Wait for an active domain and valid TLS before testing. Keep the direct Worker route and development subdomain disabled.
6. Verify the hosted shell, service worker, registration and an actual remote desktop before tagging. A healthy connector only confirms the connection to Cloudflare. Check the tunnel hostname for trusted TLS and open a workspace through the companion. When a zone is new, [Universal SSL](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/enable-universal-ssl/) can take up to 24 hours to issue the wildcard certificate. `D3_COMPANION_ORIGIN=https://d3-preview.davidgranado.com node --experimental-strip-types packaging/check-companion.ts` checks that preview serves the application and a production Clerk key and can look up an invitation. The probe also requires the hosted version marker to match package.json. Deploying a new format at the same origin pauses older desktops. Before switching, finish pending edits with matching clients and record the previous Worker version for rollback. Never clear old browser profiles or open old stores with a fresh-format build. This probe alone cannot demonstrate a working login or tunnel.

Check [Worker limits](https://developers.cloudflare.com/workers/platform/limits/) and [Durable Object quotas](https://developers.cloudflare.com/durable-objects/platform/pricing/) across the entire account. Start with a small allocation. An online desktop checks in about every 45 seconds. Background replication on a managed desktop runs every 30 seconds. A signed-in browser polls about every five seconds when visible and every 30 seconds while hidden. Managed provider lists refresh when opened or brought to the foreground and every two minutes while visible. Each managed workspace request still requires authorization. Daily request and row quotas may limit availability well before the tunnel count does.

## Configure a Worker directly on a Cloudflare zone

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

After deployment approval, run the dry-run command above with the environment config, then `wrangler deploy --config managed/stage.local.jsonc`. Record the Worker version ID and the prior known-good version. Verify all enabled Clerk routes, desktop confirmation, direct and off-network connections, device rejection, account isolation, sign-out, invitation failover and safe offline recovery. Confirm the minute cron runs, the configured webhook or Workers Logs receives a test threshold series and operators can query `POST /operations` using a bearer token. Perform live testing in staging before a separate production approval.

The operations response includes current allocation count, capacity, usage percentage, saturation, recently connected tunnels, cumulative coordination requests and errors, and the configured cost figure. Alert once on crossing each threshold. At 5% verify adoption and monitoring, at 70% review headroom, at 85% prepare approved capacity, and at 95% escalate. Recovery below a level rearms it. The outbox retries failed deliveries each minute. Deduplicate by event ID. At capacity, existing allocations remain active and new desktops keep registering and retrying. D3 never purchases capacity. Reconcile failed cleanups and unrelated tunnels against provider inventory before changing the configured pool.

A desktop checks readiness and reports routes about every 45 seconds. Disconnected leases count toward capacity. Cleanup starts after two hours without a connected heartbeat or one hour for a never-connected lease. Cleanup isolates the old lease before deleting its DNS record and tunnel. Reconnection can allocate a different endpoint. A failed cleanup retains its reservation for retries. Do not repoint invitation URLs, copy connector tokens, or remove a live lease during an update.

For a [rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/), check the previous Worker understands the current Durable Object schema and cached companion protocols. Use `wrangler rollback VERSION_ID --config managed/stage.local.jsonc` when compatible. If storage migrations prevent a rollback, redeploy the known-good shell and compatible Worker against the existing namespace. Keep assets and Worker together. Retest an already-open tab, an offline restart and a new browser. The service worker stages an integrity-checked shell and waits for old clients to close. Never clear browser storage to force an update while edits may be pending.

## Trust and storage

Cloudflare terminates HTTPS and carries workspace traffic over its encrypted tunnel to the desktop's loopback service. The provider can read traffic. D3 makes no application-level end-to-end encryption claim. The coordination Worker serves the static companion and handles account, authorization and route lookups. Data requests go directly to a desktop endpoint. Its SQLite Durable Object retains account mappings, device registration, authorization metadata, workspace and invitation identifiers, routing, lease and aggregate operational state. Invitation codes, files, conversations, model credentials and offline changes stay out of coordination. Browser caches stay scoped to the origin and browser profile. Limit access to the desktop's private data directory and the hosted origin. A compromised endpoint or host can expose its data.

When managed services are unreachable, use a previously paired direct route or the local desktop. Cached work stays on the device. Retry managed authorization when the service returns. Verify actual Chrome and Safari behavior for cross-origin LAN access. Do not weaken TLS or generated-app isolation to work around browser rules.
