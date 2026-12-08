# Development

## Status and prerequisites

The [snapshot slice](terminal-snapshot-slice.md) extends the multiple-terminal workspace with server-owned managed terminal emulation and WebSocket v3. **Refresh, logout, login expiry, and lost connections leave the shell running. End terminates it and its ordinary jobs.** Page load restores all existing shells as named tabs; transient network failures reconnect automatically with backoff. Signing in again restores supported screen state and recent history. Backend restart still ends all sessions.

Use the .NET 11 SDK `11.0.100` (pinned in `global.json` with roll-forward disabled), the [Aspire CLI](https://get.aspire.dev) 17 (`aspire` on `PATH`), Node.js 24 and npm. NativeAOT on Linux additionally requires clang and zlib development packages. PTY tests require a C compiler and glibc development headers for the native ABI conformance probe. The validated runtime target is Ubuntu 24.04 Linux x64/glibc with Bash and C.UTF-8; musl and ARM64 are not supported. Use Caddy with its local CA trusted by your browser for local HTTPS. Keep Secure cookies enabled for normal development through the HTTPS proxy.

| Project | Responsibility |
|---|---|
| source/ShellDeck | ASP.NET Core host, authentication, Linux PTY and terminal transport |
| source/ShellDeck.Client | React/TypeScript SPA, Vite, Tailwind, Vitest |
| source/ShellDeck.AppHost | Aspire development orchestration |
| source/ShellDeck.ServiceDefaults | Health checks, discovery, resilience, telemetry |
| tests/ShellDeck.UnitTests | Credential/token/configuration, native PTY, and replay-buffer tests |
| vendor/Devolutions.Terminal.Core | Pinned managed VT parser, buffers, engine and restoration extensions |
| tests/ShellDeck.IntegrationTests | HTTP/WebSocket security, multi-session lifecycle, and concurrency tests |

PTY interop and terminal transport are internal boundaries in the host project. The PTY owns its shell and targeted child cleanup independently of HTTP; the session manager reserves capacity until cleanup is confirmed.

For optional native image paste and drop, install Xvfb and xclip and enable `ShellDeck:Terminal:NativeImageClipboard`. See [native image clipboard](native-image-clipboard.md) for deployment requirements and validation.

## Configure the single user

From the repository root:

```sh
dotnet build source/ShellDeck/ShellDeck.csproj
dotnet run --project source/ShellDeck --no-build -- hash-password
```

The hash command reads exactly one password line from stdin and writes the hash. It does not start the web host. Use a protected pipe/file or turn off terminal echo while entering the password; do not put the password in command-line arguments or shell history. Store only the resulting hash in protected configuration. For local development:

```sh
dotnet user-secrets set 'ShellDeck:Auth:Username' 'owner' --project source/ShellDeck
dotnet user-secrets set 'ShellDeck:Auth:PasswordHash' '<generated-hash>' --project source/ShellDeck
```

Single quotes protect the dollar separators. User secrets are a development convenience, not encrypted production storage. Never commit a hash, password or key. Missing/malformed credentials fail startup in every environment.

The default external origin is `https://localhost:8443`. To change it, set `ShellDeck:Auth:ExternalOrigin` and adjust `AllowedHosts` and the proxy together. Environment-variable equivalents use double underscores, for example `ShellDeck__Auth__PasswordHash`.

`ShellDeck:Auth:SecureCookies` defaults to `true` and controls both authentication and CSRF cookie Secure flags, independently of the backend request scheme. HTTPS termination and external HTTP rejection or redirection belong entirely to the reverse proxy; ShellDeck does not require or process forwarded scheme headers. Kestrel accepts only HTTP loopback listeners, including configured `Kestrel:Endpoints`.

An explicit HTTP override can set `ShellDeck__Auth__SecureCookies=false` and `ShellDeck__Auth__ExternalOrigin=http://localhost:5173`. The terminal client then uses WS instead of WSS. This override retains authentication, exact Origin checks, and CSRF validation; production and normal development require the HTTPS reverse proxy. Secure mode uses `__Host-ShellDeck` and `__Host-ShellDeck-Csrf`; the override uses `ShellDeck` and `ShellDeck-Csrf`. Switching modes requires a fresh login.

## Run locally

Install the client dependencies once:

```sh
cd source/ShellDeck.Client
npm ci
cd ../..
```

Start the host and client in separate terminals:

```sh
dotnet run --project source/ShellDeck
```

```sh
cd source/ShellDeck.Client
npm run dev
```

Then start the TLS proxy from the repository root:

```sh
caddy run --config deploy/Caddyfile.dev
```

Trust Caddy's local CA and open `https://localhost:8443`. The proxy fronts Vite at 127.0.0.1:5173; Vite forwards /api to the backend at 127.0.0.1:5128, using plain HTTP on the private backend hop. The client uses same-origin fetch and browser-managed cookies. The default AllowedHosts permits localhost and 127.0.0.1 only.

Alternatively, run `aspire run --apphost source/ShellDeck.AppHost` for Aspire-managed host/client processes and keep the same Caddy proxy. The client gets its backend URL from Aspire service discovery. Aspire's dashboard URL is separate from the secure application URL. Do not use the HTTP Vite URL to test login.

## Validate

```sh
dotnet build ShellDeck.slnx
dotnet test --project tests/ShellDeck.UnitTests
dotnet test --project tests/ShellDeck.IntegrationTests
cd source/ShellDeck.Client
npm run build
npm test
npm run test:restoration
```

The backend build/tests do not implicitly run npm. The solution includes the esproj for IDE use. The npm build type-checks, lints and bundles; dependencies are recorded in package-lock.json.

## Publish validation

Build the client first, then from the repository root:

```sh
dotnet publish source/ShellDeck/ShellDeck.csproj -c Release -r linux-x64 -o artifacts/publish
```

Publish copies client dist into wwwroot and fails if the client has not been built. For backend-only diagnostics, `-p:BuildClientProject=true` is explicit. For the published app, use a TLS proxy directly to the private backend rather than Vite, and supply protected configuration. Signing keys are process-local; restart requires login again. Authentication and CSRF protection remain enabled in every configuration.

Startup rejects root execution, HTTPS or non-loopback listeners, unsupported PTY capabilities, and invalid authentication configuration. Do not expose Kestrel directly. Run the published application under the supervised configuration below.

## Shell configuration and limits

`ShellDeck:Shell:Executable` defaults to `/bin/bash`; `Arguments` defaults to `--noprofile`, `--norc`, `-i`; `WorkingDirectory` defaults to the service user's home. The configuration properties default to null; null or empty executable/working-directory strings and a null or empty argument array use these defaults. Configure these only on the server. The shell receives an allowlisted environment (`HOME`, `USER`, `LOGNAME`, `PATH`, `TERM=xterm-256color`, `LANG=C.UTF-8`), not the host's configuration environment.

`ShellDeck:Terminal:MaxSessions` defaults to 8 and accepts 1–32. Starting, running, closing, and failed-cleanup sessions count toward that limit. Creation at capacity returns 409 without replacing a shell. Each terminal permits one browser attachment; competing attachments show a conflict with manual Reconnect. Every restored tab stays connected, including hidden tabs. There is no idle expiration.

New terminal explicitly creates a shell. Application titles (OSC 0/2) update its tab and the active browser title, including after reload or detached output. Empty application titles fall back to the generated name. Titles are trimmed, stripped of control characters, and capped at 80 UTF-16 code units without splitting surrogate pairs. Rename sets a manual name that takes priority for the session's lifetime; End terminal terminates only the selected shell. Naturally exited tabs retain local output until dismissed or the page reloads. Selection is remembered in sessionStorage. If creation loses its response, the client refreshes the list and never retries creation automatically; another create requires successful discovery.

Use the footer Find button or `Ctrl+Shift+F` (`Cmd+Shift+F` on Mac) to search the active terminal. Search matches literal text without case sensitivity in the current screen and retained scrollback; Enter/Shift+Enter moves between matches and Escape closes search. Each tab remembers its query until reload or logout. Search resumes after reconnection restores output and remains available on retained exited terminals. Highlighting is capped at 1,000 matches; refine broad queries for an exact count. Discarded history is not searchable.

Terminal rows use a line height of 1 and the visible tab renders with xterm's WebGL renderer, which draws block and box-drawing characters edge to edge so pictures made from them (chafa, timg, ANSI art) have no gaps between rows. Only the active tab holds a WebGL context because browsers limit how many may exist; a hidden tab, a context loss or a browser without WebGL 2 uses the DOM renderer, which can leave faint seams between rows. The footer gear opens per-browser preferences (font size, line height, cursor style and blink, copy on select, multi-line paste confirmation) stored in `localStorage`; the font size keeps its own key. Copying from the terminal (OSC 52, `Ctrl+Shift+C`, the context menu or copy on select) confirms with a short toast; failures keep it open with a retry or a selectable text box. Pasting text with line breaks asks first unless the program enabled bracketed paste. `Ctrl+click` (`Cmd+click` on Mac) opens http(s) links, including OSC 8 hyperlinks. Background tabs show a dot for new output or a bell icon after a BEL; ended tabs show the exit code or signal. Tabs can be reordered by dragging or with `Shift+Left/Right`, closed with the middle button, and the order is remembered in this browser. `Alt+Shift+F` toggles focus mode, which hides the page and tab bars and requests browser full screen.

`ShellDeck:Terminal:ScrollbackLines` defaults to 1000 and accepts 0–10000. Native output continuously feeds the managed terminal emulator while detached. Reconnection restores supported screen state plus retained history, at the stored dimensions before viewport resize. Snapshots are capped at 32 MiB and parser continuation at 64 KiB. `ReplayBytes` retains its existing 65536–8388608 byte range and 1 MiB default for explicit recent-output fallback. A slow browser is disconnected without stopping the shell. See the [snapshot contract](terminal-snapshot-slice.md) for bounds and unsupported features.

If cleanup cannot be confirmed within five seconds, that session continues occupying one capacity slot; inspect the sanitized operational error and restart the supervised service to clean up remaining processes. This adapter is not containment against a shell user deliberately escaping the owned session.

## Supervised Linux run

Create a dedicated account and install the published files in a root-owned directory:

```sh
sudo useradd --system --create-home --home-dir /var/lib/shelldeck --shell /usr/sbin/nologin shelldeck
sudo install -d -m 0755 /opt/shelldeck
sudo cp -a artifacts/publish/. /opt/shelldeck/
sudo chown -R root:root /opt/shelldeck
sudo install -d -m 0700 /etc/shelldeck
sudo install -m 0600 /dev/null /etc/shelldeck/environment
sudoedit /etc/shelldeck/environment
```

Set these values in that protected environment file, replacing the hash and public hostname with your own values:

```ini
ShellDeck__Auth__Username=owner
ShellDeck__Auth__PasswordHash=<generated PBKDF2 hash>
ShellDeck__Auth__ExternalOrigin=https://terminal.example.com
ShellDeck__Shell__WorkingDirectory=/var/lib/shelldeck
AllowedHosts=terminal.example.com
```

Generate the hash with the published executable's `hash-password` command using protected stdin as described above. The environment file contains no plaintext password. Keep the file root-owned and mode 0600; systemd reads it before changing users.

Install `deploy/shelldeck.service` into `/etc/systemd/system/`, reload systemd, and enable/start `shelldeck`. The host registers `Microsoft.Extensions.Hosting.Systemd`, and the unit uses `Type=notify` with `NotifyAccess=main` so systemd waits for the application's readiness notification. It uses a private listener, an explicit content root for the bundled SPA, a fifteen-second application shutdown budget, and a twenty-second service stop budget. `KillMode=control-group` removes remaining service descendants even after forced host death.

Use `deploy/Caddyfile` with `SHELLDECK_EXTERNAL_HOST` set to the hostname matching the configured external origin. Caddy terminates HTTPS and proxies HTTP/WebSocket to 127.0.0.1:5128. Its template does not enable access/body/header logging. Do not enable payload logging or public Kestrel bindings. Install the TLS proxy separately under its own service identity.

## Browser acceptance

Build and publish the app, start it behind the trusted TLS proxy, and prepare a mode-0600 JSON file containing the test account's `username` and `password`. Use a disposable test account/server: the test runs shell commands and terminates sessions.

```sh
cd source/ShellDeck.Client
npx playwright install chromium
SHELLDECK_BROWSER_ORIGIN=https://localhost:8443 \
SHELLDECK_BROWSER_CREDENTIALS=/protected/path/browser-credentials.json \
npm run test:browser
```

Trust the proxy's CA in the browser's certificate store; the tests do not disable TLS certificate validation. `SHELLDECK_CHROMIUM_PATH` optionally selects an already installed Chromium binary. The browser test must run on the backend machine for its `/proc` cleanup assertions. Screenshots go to ignored `test-results/`; traces are disabled to avoid capturing authentication payloads. See the multiple-terminal and persistent-slice documents for the transport, lifecycle, and deployment checks.

The standalone Python probes exercise non-reading clients, protocol ping timeouts, and supervised process cleanup against a disposable local service:

```sh
python3 tests/acceptance/terminal_probe.py liveness \
  --origin https://localhost:8443 --credentials /protected/path/browser-credentials.json \
  --ca /path/to/local-ca.crt
```

The `liveness` probe withholds pong responses, verifies the detached shell survives, then explicitly deletes it. Replace `liveness` with `flood` to stop consuming output while the shell floods the PTY; it verifies slow-client detachment and shell survival before deletion. `graceful` and `forced` additionally require `--service-unit <disposable-unit>` and optionally `--sudo`; they stop or kill that service and verify its shell/jobs disappear. Restart the disposable service between those probes. Do not point these lifecycle probes at a working personal terminal instance.

## Progressive web app

The client builds as an installable PWA with `vite-plugin-pwa`. Icons live in `source/ShellDeck.Client/public/` and are generated from `favicon.svg` by `npm run icons`; commit the resulting PNGs. The web app manifest, generated service worker, and icons are part of the Vite build and flow into `wwwroot` at publish like every other client asset. `vite build` regenerates `sw.js` and `manifest.webmanifest`; run `npm run icons` only when the icon art changes.

The service worker precaches the static shell (`index.html`, hashed `/assets/*`, fonts, and icons) and never caches `/api/*` (`navigateFallbackDenylist`) or WebSocket traffic. It is enabled in the Vite dev server (`devOptions.enabled`), so install and update behavior can be exercised through the trusted Caddy HTTPS origin (`https://localhost:8443`) without publishing.

When a deployment changes `index.html`, the browser installs the new service worker in the background and it waits. The client registers the worker through `virtual:pwa-register/react`; on `needRefresh`, `src/pwa/UpdateToast.tsx` shows a persistent toast with a Reload button that activates the waiting worker and reloads. The toast is shown signed in or on the login screen. Reloading is safe because terminal sessions are server-owned and restore on reconnect. If the prompt is dismissed or ignored, the waiting worker activates once every ShellDeck window is closed; the next page load then serves the already-downloaded build, so an update needs no action beyond opening the app again. `src/pwa/useServiceWorkerUpdate.ts` re-checks the registration hourly and when a tab becomes visible after at least five minutes so long-lived terminal windows still discover deployments.

The host serves the built client with `MapStaticAssets`. Static assets carry their cache policy from the publish-time endpoints manifest, so `sw.js`, `manifest.webmanifest`, and `index.html` are `no-cache` and everything under `/assets/` is `immutable`. The `StaticWebAssetFingerprintInferenceExpression` in `source/ShellDeck/ShellDeck.csproj` teaches the SDK to recognize Vite's `name-HASH.ext` naming, which is what upgrades hashed assets from the SDK's default `no-cache` to `immutable`. `MapStaticAssets` also negotiates the precompressed `.br`/`.gz` variants that publish writes next to each asset, which plain `UseStaticFiles` does not. The shell fallback for `/` and deep links is `MapFallbackToFile("index.html", ...)` with `no-cache`; `UseDefaultFiles` and `UseStaticFiles` are intentionally not used. See `e2e/pwa.spec.ts` for the manifest, worker, and cache-header checks. Offline behavior is limited to starting the cached shell; there is deliberately no offline page, and the session check reports the existing connection error.
