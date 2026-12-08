# First implementation slice: authenticated browser-to-PTY terminal

Status: historical connection-scoped terminal slice; validation evidence is recorded below. The [persistent terminal slice](persistent-terminal-slice.md) supersedes its ownership, route, protocol, and logout/expiry behavior. [ADR 001](adr/001-stack-and-authentication.md) supersedes the original stack and framework-cookie decisions.

## Objective and relationship to the architecture

Prove that one authenticated xterm.js client can exchange terminal bytes with one real Linux PTY through the ASP.NET Core backend over WebSocket. Demonstrate interactive shell behavior, resize, and predictable cleanup under the documented security model.

The [README](../README.md) remains the target v1 architecture. This specification refines its first implementation step and deliberately brings cookie authentication, authorization, baseline deployment security, and the tests for this slice forward from later steps. Those protections are prerequisites to exposing a shell.

**Temporary slice boundary:** the PTY exists only for the lifetime of its authenticated connection. Closing or losing that connection terminates its PTY and shell after failure detection. This differs deliberately from v1's detached-session behavior; it does not change the v1 goal. A refresh ends the old terminal. Starting again creates a new shell and never restores output or processes.

Done means the acceptance checks below pass on Linux through HTTPS/WSS with authentication enabled. An unauthenticated terminal demo does not satisfy this slice.

## Scope

| Include now | Defer |
|---|---|
| One configured user; password login, logout, and authentication-state endpoint | Registration, additional users, roles, OAuth, MFA |
| One terminal view with xterm.js, input, output, resize, and connection status | Tabs, session listing, naming, selection, sharing |
| One active connection/PTY across the backend, including its startup and cleanup | Terminal session registry, stable terminal IDs, create/list/rename/delete APIs |
| A real Linux PTY and configured interactive shell | tmux, screen, SSH, additional platforms |
| Explicit Start terminal action; explicit End terminal action implemented by closing its socket | Auto-reconnect, reattachment, detached processes, resume tokens |
| Bounded transport work and a finite browser scrollback | Server replay/ring buffer, transcript storage, restored terminal context |
| Cleanup, process exit, authentication expiry, logout, and failure handling | Persistence across backend restarts; generalized session lifecycle framework |
| Minimal reproducible secure Linux run configuration | Packaging matrix, production rollout, operational dashboards |

No database, terminal session manager, or speculative session CRUD abstraction is needed. The single active-slot guard and its cancellation handle are resource ownership mechanisms, not durable terminal state.

## Implementation boundaries

The initial validation target is Ubuntu 24.04 LTS on Linux x64 with glibc and Bash. Other Linux targets are deferred until verified.

Use the established stack: an ASP.NET Core host targeting .NET 11 with NativeAOT as the publish target, React 19, TypeScript, Vite, Tailwind CSS, Aspire for development orchestration, and xUnit v3/Microsoft.Testing.Platform. Add xterm.js and its fit addon when implementing terminal transport. Serve the built client from the same origin as the API. Commit the npm lockfile. See ADR 001 for the initialization baseline and NativeAOT validation gate.

| Boundary | Responsibilities |
|---|---|
| Client | Login form, auth-state check, Start/End/Logout actions, one xterm instance, status text, resize observation, binary conversion |
| Authentication and HTTP host | Cookie issuance/validation, antiforgery, login throttling, origin checks, request limits, secure configuration |
| Terminal connection owner | Atomic active-slot acquisition, protocol validation, one PTY, transport pumps, cancellation, single cleanup path |
| Linux PTY adapter | Launch configured shell with a controlling terminal, byte I/O, dimensions, exit observation, process termination and reaping |
| Run configuration | TLS proxy, private backend listener, dedicated OS account, protected credential/key configuration |

Keep PTY interop behind an adapter with these operations:

- Start with server-configured executable, argument list, working directory, sanitized environment, rows, and columns.
- Read output bytes; write input bytes with partial writes handled.
- Resize the terminal.
- Observe shell exit and its exit code or signal.
- Stop and asynchronously dispose, idempotently, with a bounded shutdown period.

The [Linux PTY spike](pty-spike.md) records successful C# `LibraryImport`/`posix_spawn` experiments under regular .NET and NativeAOT, plus the remaining ABI, I/O, and process-ownership work. It is feasibility evidence, not completion of this slice.

The adapter must establish a real controlling terminal and foreground process group. It must support job control and terminal-generated signals. A process with redirected standard streams alone is not an acceptable implementation. Native binding or PTY library choice stays inside this boundary; validate its Linux runtime support, license, startup failure behavior, and cleanup behavior before adopting it. Do not call managed code in an unsafe post-fork child of the multithreaded host.

Use server-owned shell configuration, initially an interactive Bash in the dedicated user's home, with TERM=xterm-256color and a UTF-8 locale installed on the test host. The browser cannot choose an executable, arguments, environment, OS user, or working directory. Do not copy authentication secrets into the shell environment. This account's shell is intentionally privileged to the extent of that account's OS permissions; this is not a shell sandbox.

## HTTP and authentication contract

All endpoints are same-origin; do not enable cross-origin credentialed access. Auth responses use Cache-Control: no-store.

| Endpoint | Request and response |
|---|---|
| GET /api/auth/csrf | Public bootstrap; issue the framework antiforgery cookie and return a request token as JSON. This endpoint grants no shell access. |
| POST /api/auth/login | JSON username/password plus X-CSRF-TOKEN. Success: 204 and auth cookie. Invalid credentials: generic 401. Invalid antiforgery: 400. Throttled: 429 with Retry-After. |
| GET /api/auth/session | 200 with authenticated=true and expiry for a valid configured-user identity; otherwise 401. Never returns cookies or credentials. |
| POST /api/auth/logout | Authenticated, with X-CSRF-TOKEN. Revoke existing login cookies as described below, cancel the active connection, clear cookie, and return 204. Invalid antiforgery: 400 without logout or cancellation. |
| WS /api/terminal/stream | Authenticated, exact-origin WebSocket attachment to the sole ephemeral terminal slot. No terminal ID or credential appears in the URL. |

The singular terminal route is a slice-only endpoint. The README's plural /api/terminals/{id}/stream and session CRUD routes are not implemented yet. No stable terminal identifiers exist in this slice; v1 must introduce unguessable identifiers and per-operation authorization with the session manager.

Security requirements:

1. Use the custom AuthenticationHandler with an HMAC-SHA256 signed HttpOnly cookie and PBKDF2-HMAC-SHA256 password hash. Configure exactly one username and password hash through protected server configuration. No plaintext stored password, built-in password, development bypass, JavaScript bearer token, or anonymous mode. ADR 001 supersedes the original framework-cookie requirement.
2. Authentication cookie: HttpOnly, Secure, SameSite=Strict, Path=/, no Domain; prefer a __Host- name. Use a nonpersistent browser cookie with an eight-hour absolute ticket lifetime and sliding renewal disabled for this slice.
3. Fetch an antiforgery request token before login and fetch a fresh token after the identity changes. Use ASP.NET Core antiforgery validation on both state-changing HTTP endpoints, including login. The framework antiforgery cookie is also Secure, HttpOnly, and SameSite=Strict; return the request token in JSON rather than making the cookie readable to JavaScript. Tokens stay in memory.
4. Apply an application-wide login limiter: at most five attempts per minute, no queue, including failed attempts. This is intentionally simple for a single-user service. Limit login bodies to 4 KiB and reject oversize bodies with 413 before password verification.
5. Validate authentication and the configured-user identity before WebSocket acceptance or PTY creation. API and upgrade failures return status codes, never HTML login redirects.
6. Require the WebSocket Origin to match the configured external HTTPS origin exactly by scheme, host, and effective port. Reject absent, null, malformed, multiple, or unapproved origins with 403. SameSite and CORS are not substitutes for this check, and Origin is not a substitute for authentication. The browser WebSocket handshake does not use the HTTP antiforgery header; cookie authentication plus strict Origin validation protects this path.
7. For active sockets, enforce the ticket's original expiry with a server timer; an already accepted socket must not remain usable indefinitely after its cookie expires.
8. Implement minimal single-user logout revocation with a random, process-local authentication generation carried inside the signed cookie payload. Validate it on authenticated requests. Logout atomically rotates it and cancels the active slot, invalidating all prior cookies for this single configured user. Check generation/expiry again under the slot/start synchronization before spawning. This adds no terminal registry; backend restart requires login again.
9. Never log password bodies, cookies, antiforgery tokens, terminal input/output, or protocol payloads. Log only bounded operational events and sanitized error categories. Do not return native exception details to the client.

## WebSocket contract

Require subprotocol shelldeck.terminal.v1; unsupported or absent subprotocol is rejected with HTTP 400. Non-WebSocket requests receive 400. A valid authenticated request receives 409 if the sole slot is starting, running, or cleaning up; do not replace the current client or spawn another shell.

After successful authentication and origin checks, atomically reserve the slot and accept the socket. Release the reservation on every upgrade/start failure. Hold it until cleanup finishes.

### Messages

Text messages are UTF-8 JSON objects. Binary messages are terminal bytes, never JSON or base64.

| Direction | Message | Meaning |
|---|---|---|
| Client to server, first message | {"type":"start","cols":80,"rows":24} | Supply initial dimensions; launch the configured shell once |
| Server to client | {"type":"ready"} | PTY launch succeeded; enables terminal input |
| Client to server | Binary bytes | Exact PTY input; xterm onData encoded as UTF-8 |
| Server to client | Binary bytes | Raw PTY output, delivered in order |
| Client to server | {"type":"resize","cols":120,"rows":40} | Apply validated dimensions to the PTY |
| Server to client | {"type":"exit","exitCode":0,"signal":null} | Shell exited; either exitCode or signal may be null when unavailable |
| Server to client | {"type":"error","code":"pty_start_failed"} | Sanitized failure category, followed by close |

Allow error codes pty_start_failed, pty_io_failed, invalid_message, message_too_large, slow_client, auth_expired, and logged_out. Error delivery is best-effort when the connection has already failed. Do not send arbitrary exception strings.

Queue ready before any PTY output; drain output as soon as the shell starts so startup cannot deadlock. Only start is valid before ready. A duplicate start, unknown type, invalid shape, unexpected field, or input before ready ends the connection. Dimensions must be integers: columns 2–500, rows 1–200. Reject invalid dimensions; do not silently clamp them. The client waits until its terminal is visible and has valid dimensions, fits it, and sends start. Coalesce later resizes and send only changed valid dimensions.

Set WebSocket binaryType to arraybuffer. Pass received bytes to xterm.write as Uint8Array so UTF-8 sequences split across messages are preserved. If xterm emits onBinary, map its binary-string code units directly to bytes rather than UTF-8 encoding them. Preserve carriage returns, escape sequences, and control characters. Ctrl+C is byte 0x03 through the PTY line discipline, not a separate process-kill message. Render terminal data only through xterm, never as HTML.

Use WebSocket close codes consistently: 1000 for normal shell exit or user End; 1001 for server shutdown; 1008 for invalid controls, authorization expiry/revocation, or startup timeout; 1009 for oversized messages; 1011 for PTY failures or transport/output overload. Close reasons are short and contain no secrets. Socket closure always disables input and shows an ended/error state; never automatically retry.

### Bounded transport

These are concrete initial limits, not future tunables required in the UI:

| Resource | Initial bound and behavior |
|---|---|
| Start deadline | 5 seconds after upgrade; timeout closes socket, releases slot, creates no PTY |
| Text control message | 1 KiB total UTF-8 bytes across all fragments |
| Binary input message | 16 KiB across all fragments; client splits larger pastes |
| PTY output chunk | At most 16 KiB per binary message |
| Server outbound queue | At most 256 KiB of terminal bytes plus fixed bounded control capacity; count bytes, not only messages |
| Stalled outbound send or PTY input write | 5 seconds; cancel and clean up |
| WebSocket liveness | Server protocol ping every 10 seconds; 15-second pong timeout; keep the receive pump active (the shorter ping interval allows runtime timer scheduling margin within the 35-second detection target) |
| Close handshake | At most 2 seconds before aborting transport |
| Browser pending terminal writes | At most 256 KiB, counted until xterm write callbacks; overflow ends connection |
| Browser pending input | Limit bufferedAmount plus the next chunk to 64 KiB; overflow stops input and ends connection |
| Browser scrollback | 1,000 lines; no server history or replay |

Enforce input size while assembling fragments, before growing buffers beyond the bound, and validate a complete bounded input message before passing it to the PTY. Handle multiple ReceiveAsync results per message. Serialize all server sends through one sender; use one receive pump. Do not allow concurrent application sends or an unbounded task per message.

If the outbound queue fills, end the connection and terminate its PTY; do not silently drop terminal bytes. Await sends and cancellation. Bound application queues on both sides; this is not a promise to control browser-internal or kernel buffers. The future detached-output drain and replay buffer have deliberately different behavior and belong to the session-management slice.

## Ownership and cleanup

The connection owner has only these local phases: reserved, starting, running, stopping, disposed. It owns the PTY and transport; the PTY adapter knows nothing about HTTP or WebSockets.

The first terminal event wins: normal shell exit, client close, transport failure/liveness timeout, malformed message, queue overflow, auth expiry/logout, PTY error, or host shutdown. All paths signal the same idempotent cleanup operation. Later events await that operation rather than disposing resources twice.

Cleanup must:

1. Stop accepting input and resize; cancel transport/PTY work without waiting indefinitely.
2. On normal shell exit, attempt to flush already queued output and then send exit before close, within the send deadline. Failure paths may discard unsent output while clearly reporting failure.
3. Terminate the owned shell and tracked job process groups, including a foreground job in a different process group. Close the PTY, allow up to two seconds for graceful termination, then force termination of survivors. Reap the direct child.
4. Complete pump tasks, close/dispose file descriptors and socket, and release the sole slot only after resource cleanup. If termination cannot be confirmed within five seconds after cleanup begins, remain unavailable and fail visibly rather than permit a potentially concurrent second shell.
5. Use a host shutdown grace period of at least ten seconds to allow the same cleanup path.

For this slice, cleanup must cover ordinary foreground and background shell jobs, including a child that ignores graceful termination. Deliberately daemonized descendants that escape the owned process groups require OS-level containment and are not a guarantee of this slice. Run under a supervised service configured to terminate all remaining service processes when the backend stops. Do not claim the adapter is a security boundary against the authenticated shell user.

For a silent network loss, cleanup begins after liveness failure detection, not at the instant the cable is unplugged. Target detection within 35 seconds and cleanup within five additional seconds under the test environment. Browser backgrounding alone should not end a healthy socket: protocol ping/pong is handled by the browser, not a JavaScript timer.

The UI states are signed out, idle, connecting, running, and ended/error. Input is enabled only while running. A separate browser tab may authenticate but cannot take over an occupied terminal. Logout from either authenticated tab cancels the sole terminal and revokes all existing login cookies. Following a refresh or terminal exit, starting a new shell always requires an explicit action.

## Acceptance criteria and evidence

Security, transport, and Linux process tests belong in this slice, even though the README lists broader tests later. Use HTTP/integration tests for guards, a controlled PTY test double for transport failures and races, real Linux PTY tests for terminal semantics, and one real-browser smoke test through the TLS proxy.

| ID | Check | Required result |
|---|---|---|
| A1 | Build and launch on the documented Linux target with the secure run configuration | One dedicated non-root service account; HTTPS UI and WSS work; backend listener is private |
| A2 | Missing/malformed credential hash or external origin; attempt to run as root or bind publicly | Startup fails clearly; no fallback credentials or unauthenticated shell |
| A3 | Login with valid and invalid credentials; inspect cookie; exceed five attempts/minute | Valid login succeeds, failures are generic, cookie flags/lifetime match this spec, sixth attempt returns 429 |
| A4 | Omit or corrupt antiforgery token on login and logout | 400; no cookie issuance, revocation, or terminal cancellation; valid freshly fetched tokens work |
| A5 | Upgrade without valid auth; use valid auth with hostile/absent/null Origin | Respectively 401 or 403 before upgrade; PTY launch count stays zero |
| A6 | Expire auth while running; logout from another tab; replay a prior cookie | Active PTY is cleaned up, input stops, expired/revoked cookie cannot open another socket |
| A7 | Open a terminal and run tty plus test -t 0, test -t 1, test -t 2 | Real terminal path and all three tests succeed; interactive shell has job control |
| A8 | Print ANSI color, Unicode, and output split inside UTF-8 sequences; type/paste Unicode | Correct rendering and exact input bytes; no replacement characters caused by transport boundaries |
| A9 | Run an interactive editor/process monitor; resize; inspect stty size | Full-screen rendering works, dimensions match, program receives resize behavior |
| A10 | Run a long foreground command and press Ctrl+C | Foreground command stops and shell remains usable |
| A11 | Simultaneously attempt two valid connections | Exactly one slot/PTY; loser receives 409; no takeover; next attempt succeeds after cleanup |
| A12 | Send fragmented valid controls/input, oversized fragmented messages, invalid dimensions, duplicate start, and unknown controls | Valid messages work; invalid ones close with specified codes; limits apply across fragments; no partial invalid input reaches PTY |
| A13 | Never send start; force PTY spawn failure | Deadline/failure reported; no leaked child, FD, or occupied slot |
| A14 | Stop reading output; flood output; stall PTY input; slow xterm rendering | Defined queue/time bounds apply; overload ends terminal; no unbounded application queue or silently dropped continuing stream |
| A15 | Run exit 7 after printing a marker | Healthy client receives marker, exitCode=7, then normal close; input disabled; slot reusable |
| A16 | Close page, refresh, End, interrupt network, or terminate host gracefully with foreground/background jobs active | Cleanup follows defined deadlines; shell and covered jobs end; direct child reaped; no automatic reconnect or replay |
| A17 | Race shell exit, logout, close, and shutdown; repeat 50 start/end cycles | One cleanup owner, no disposal race, no residual child or increasing open-FD count, capacity returns after each completed cleanup |
| A18 | Review application and proxy logs after login, terminal use, and failures | No credentials, cookies, antiforgery values, terminal contents, or request/response payload dumps |
| A19 | Load a second tab or reload after termination | No session list or old terminal restoration; explicit Start creates a fresh shell |

The implementation PR must include the Linux distribution/architecture, SDK and dependency versions, build/test/run commands, automated test results, and a short browser verification record for A7–A10 and A15–A16. Never substitute a mock PTY for all Linux acceptance evidence. The implementation evidence below distinguishes automated tests, browser checks, and target-specific limitations.

## Implementation order

1. Scaffold the host, minimal client, and tests. Establish secure listener/proxy configuration and fail-closed startup validation.
2. Implement single-user cookie auth, antiforgery, throttling, logout revocation, and guard tests. No PTY endpoint is exposed before these gates exist.
3. Implement the isolated Linux PTY adapter and prove controlling-terminal behavior, resize, Ctrl+C, exit, and cleanup locally.
4. Implement the single connection owner, limits, protocol, auth expiry, and cancellation. Test fragmentation, invalid input, overload, concurrent attachment, and cleanup races.
5. Connect xterm.js and the small login/terminal UI. Verify bytes, fullscreen apps, resize, lifecycle, and security through HTTPS/WSS.
6. Record acceptance evidence and document the temporary disconnect behavior prominently in the run instructions.

Completion delivers application source, tests, and a minimal secure run guide/configuration. It does not deliver session persistence, the session manager, or reconnection.

## Minimal secure run configuration

Use one HTTPS external origin and a TLS reverse proxy forwarding to loopback or a Unix socket. Only that proxy is network-accessible. Trust forwarded headers solely from the configured proxy; do not trust arbitrary forwarded scheme/host headers. Configure allowed hosts and the WebSocket origin independently of untrusted incoming headers.

Provide a reproducible proxy configuration, protected password-hash provisioning instructions, protected credential configuration (cookie signing keys are random and process-local; antiforgery uses framework data protection), and service-user setup. Supply no usable default password or committed secret. Disable request/body/header logging that would capture secrets, including at the proxy. Keep WebSocket compression disabled. Set service supervision to clean up residual service processes on stop.

Local/browser validation uses trusted development HTTPS and the same cookie/origin protections. Do not loosen Secure cookies or authentication to make an HTTP demo work. Full deployment packaging remains deferred, but these security properties are required for the first slice.

## References

- [ShellDeck target architecture](../README.md).
- [ASP.NET Core WebSockets: origin restrictions, connection lifetime, keep-alive, and compression](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/websockets?view=aspnetcore-10.0).
- [ASP.NET Core cookie authentication](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/cookie?view=aspnetcore-10.0).
- [ASP.NET Core antiforgery](https://learn.microsoft.com/en-us/aspnet/core/security/anti-request-forgery?view=aspnetcore-10.0).
- [xterm.js Terminal API: input events and byte writes](https://xtermjs.org/docs/api/terminal/classes/terminal/).

The protocol, limits, expiry policy, and temporary ownership rules above are ShellDeck decisions for this slice.

## Implementation evidence

Implemented using the C# `LibraryImport`/glibc `posix_spawn` approach from the spike, with no native helper or PTY package. Production ownership uses SafeHandle-backed descriptors, one poll/eventfd I/O worker, byte-bounded transport queues, targeted child reaping, pidfd signaling, and one cleanup path. The session leader is retained until descendant cleanup is confirmed. Ordinary jobs are covered; deliberately escaping descendants still require service-level cleanup.

Validation environment: Ubuntu 24.04 LTS x86_64/glibc with the .NET 11 SDK `11.0.100`, the repository's pinned Node.js dependencies, Playwright-driven Chromium, and Caddy. The native application ran under a temporary systemd DynamicUser account with a private 127.0.0.1 listener. Browser traffic used a separate local Caddy instance and a CA trusted in Chromium's certificate store; certificate validation was not disabled.

| Validation | Result |
|---|---|
| Solution build | Passed; existing Aspire ASPIRE010 advisory remains |
| Native-header ABI conformance probe | Passed, including spawn/signal structures, flags, syscall numbers and alignment |
| Backend unit tests | 15 passed; includes real PTY semantics, explicit SIGWINCH, Ctrl+C, resistant/stopped jobs, descriptor/environment isolation, output overload and 50 cycles with equal before/after FD counts |
| HTTP/WebSocket integration tests | 16 passed; includes pre-launch guards, fragmentation, invalid controls, message limits, reservation/cleanup ownership, expiry, logout, input stalls, failed cleanup and 50 exit/logout/close races |
| Client type checking, lint and production build | Passed; terminal bundle loads separately after login |
| Client tests | 11 passed; byte conversion, input gating, resize, overflow and disposal |
| Browser acceptance | Passed; real terminal, ANSI/Unicode, UTF-8 split across output writes, resize, Ctrl+C, full-screen `top`, final marker before exit 7, fresh starts, refresh cleanup, competing tab and cross-tab logout |
| Linux x64 NativeAOT publish | Passed without trimming or AOT diagnostics |
| Published executable startup guards | Root execution, public binding, missing credential and HTTP external origin rejected |
| Silent-client liveness probe | Protocol ping observed at 12.499 s; failure detected at 30.012 s; shell gone by 32.072 s |
| Non-reading output-flood probe | Shell cleaned up in 2.262 s; overload ends the connection |
| Graceful supervised stop | Five shell/job processes removed in 2.222 s; WebSocket close code 1001 received |
| Forced backend death | systemd removed all five tracked processes in 20.215 s under the twenty-second service stop budget; no WebSocket close frame is expected after SIGKILL |
| Application/proxy log review | No test password, password hash, antiforgery header or terminal markers found |

The ping interval is deliberately configured to ten seconds with a fifteen-second pong timeout. With both nominal settings at fifteen seconds, the tested runtime's timer scheduling detected failure at 37.5 seconds; the shorter interval meets the specified 35-second detection target. Final-output draining has a total five-second deadline, and close handshakes have a two-second deadline before transport abort.

Commands used from the repository root (browser credentials are supplied through a protected file):

```sh
dotnet build ShellDeck.slnx --disable-build-servers -m:1
dotnet tests/ShellDeck.UnitTests/bin/Debug/net11.0/ShellDeck.UnitTests.dll
dotnet tests/ShellDeck.IntegrationTests/bin/Debug/net11.0/ShellDeck.IntegrationTests.dll
npm run build --prefix source/ShellDeck.Client
npm test --prefix source/ShellDeck.Client
dotnet publish source/ShellDeck/ShellDeck.csproj -c Release -r linux-x64 -o artifacts/terminal-publish --disable-build-servers -m:1
npm run test:browser --prefix source/ShellDeck.Client
python3 tests/acceptance/terminal_probe.py --help
git diff --check
```

The browser and Python probes use the origin, protected credential file and trusted CA described in the [development guide](development.md). The test assemblies were executed directly after build, retaining the initialization workaround for the environment's test-runner build-server behavior. Real-browser screenshots are generated under the ignored client `test-results/` directory. This evidence applies to the tested Linux/glibc target; it does not establish musl/ARM64 support, persistence, or containment against the authenticated shell user.
