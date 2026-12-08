# Persistent single-terminal slice

Historical single-terminal contract. The [multiple-terminal slice](multiple-terminal-slice.md) extends this implementation with a session registry, names, and tabs; the per-session transport and cleanup guarantees below still apply.

ShellDeck now owns one PTY independently of its browser connection. Refresh, network failure, logout, and authentication expiry detach the browser; signing in and reconnecting restores the same shell. End, shell exit, PTY failure, and service shutdown clean up owned processes. Persistence ends with the backend process. There is no idle timeout.

Multiple sessions, tabs, names, and exact screen restoration are deferred. A future screen-snapshot implementation can replace the isolated replay producer/consumer without changing session identity or ownership. Current replay is deliberately recent raw output, not a transcript or terminal-state snapshot.

## Ownership and limits

`TerminalSessions` reserves the sole capacity slot before launch, owns the PTY and shutdown task, and releases capacity only after confirmed native cleanup. Failed cleanup leaves a failed session occupying capacity until service restart. Explicit deletion is idempotent and shares its stop task across callers. After shell exit, the session remains registered until its final attachment closes, keeping output draining subject to logout and preventing overlapping retained snapshots. Native input cancellation is observed before an attachment lease is released, preventing queued input from crossing attachment ownership.

The native output worker invokes a short, synchronous capture operation that copies bytes into a ring and, if attached, a bounded live queue. No network operation blocks native output. The ring defaults to 1 MiB; `ShellDeck:Terminal:ReplayBytes` accepts 64 KiB–8 MiB. At attachment, snapshot creation and live registration use the same lock. Truncation evicts oldest bytes without terminating the shell.

Memory per attachment is bounded by one ring-sized snapshot, a 256 KiB live queue, and bounded protocol/input buffers. Frames are at most 16 KiB. The flow-control ceiling is 64 KiB unacknowledged output; the current sender conservatively waits for each frame's acknowledgment before sending the next. A five-second send/acknowledgment stall or live queue overflow detaches the client. Cleanup and exit-output drain remain bounded, with a two-second close handshake.

Only one attachment is permitted. Old attachment receive/write/send tasks finish before its lease is released. Authentication generation revocation cancels the attachment, and accepted sockets have absolute expiry timers. Neither event ends the shell. Every mutation and input/resize operation revalidates authorization under the authentication synchronization boundary.

## HTTP and WebSocket contract

All terminal routes require authentication; external HTTPS is enforced by the deployment reverse proxy. API responses are not cacheable. POST and DELETE require the configured exact Origin and `X-CSRF-TOKEN`. WebSocket upgrades require the exact Origin and protocol. Server shell configuration remains inaccessible to clients.

| Route | Result |
|---|---|
| `GET /api/terminals` | Zero or one metadata object: `id`, `state`, `attached`, `createdAt`, `lastConnectedAt`, `rows`, `cols`. |
| `POST /api/terminals` | JSON `{rows, cols}`; `201` with metadata, `400` invalid dimensions/JSON, `409` occupied capacity, `503` startup failure. |
| `DELETE /api/terminals/{id}` | `204` after cleanup, also for an absent ID; `503` if cleanup cannot be confirmed. |
| `WS /api/terminals/{id}/stream` | `404` absent, `409` already attached/not running; otherwise attach without spawning a PTY. |

IDs are random 128-bit resource identifiers, not credentials. Do not enable request-path/access logging for session routes. The old `/api/terminal/stream` endpoint is removed. Client and backend deploy together.

The protocol is `shelldeck.terminal.v2`:

1. Client sends `{type:"attach",rows,cols}` within five seconds. Stored dimensions are used for initial replay.
2. Server sends `ready` with `rows`, `cols`, `replayBytes`, and `truncated`, then binary replay frames.
3. Client acknowledges consumed binary bytes with `{type:"ack",bytes:N}` only after xterm's write callback. Over-acknowledgment, nonpositive counts, and unknown controls are rejected.
4. After replay acknowledgments, server sends `replay_complete` and continues binary live output. Client enables input, fits its viewport, and sends `{type:"resize",rows,cols}`.
5. Binary input, resize, error, and exit retain the original size limits and semantics. Protocol violations detach; they do not terminate the shell. Final output precedes an exit event, within the bounded drain period.

Rows must be 1–200 and columns 2–500. Text controls are at most 1 KiB; binary input is at most 16 KiB. The protocol does not attempt UTF-8/ANSI parser-state reconstruction when the retained prefix was truncated.

## Browser behavior

Page load and login discover the server session. Start is explicit and never runs as part of automatic reconnection. If a creation response is lost, listing resolves whether the shell was created before another create is attempted. End calls DELETE even if the socket is detached.

Transient failures retry after 1, 2, 4, 8, then 15 seconds with ±20% jitter, capped at 15 seconds. Every attempt checks authentication and session state. Logout, expiry, missing sessions, explicit End, protocol/slow-client errors, and competing attachments stop automatic retries. Recoverable stopped states expose Reconnect. A new xterm instance receives each replay, avoiding duplicate history. Unmount cancels pending retries and detaches the socket.

The UI explicitly states that logout leaves the shell running and that replay does not promise an exact screen. No database or persistent-on-disk runtime state is introduced.

## Validation

Validated on Ubuntu 24.04 LTS x64/glibc with the .NET 11 SDK `11.0.100`. The published NativeAOT executable ran under a disposable systemd DynamicUser service behind Caddy HTTPS. Chromium trusted the local CA; TLS verification was not disabled.

| Check | Result |
|---|---|
| Solution build and native ABI probe | Passed; existing Aspire ASPIRE010 advisory remains. |
| Unit tests | 23 passed, including ring ordering/bounds, pending native input cancellation, detached PTY flooding, job control, and 50-cycle FD stability. |
| HTTP/WebSocket integration tests | 20 passed, including authorization/CSRF, replay, acknowledgments, competing attachments, logout/expiry persistence, final-drain revocation, failed cleanup, and concurrency races. |
| Client type checking, lint, production build | Passed. |
| Client tests | 15 passed, including replay acknowledgment timing, uncertain creation responses, reconnect, unmount cancellation, and input gating. |
| Linux x64 NativeAOT publish | Passed without trimming or AOT diagnostics. |
| HTTPS browser acceptance against the final native executable | Passed: terminal semantics, refresh replay, actual replacement WebSocket, identical shell PID and variable across refresh/reconnect/logout/login, competing browser, and explicit End cleanup. |
| Silent-client heartbeat | Ping at 12.499 s, disconnect at 30.011 s; shell survived and explicit deletion succeeded. |
| Non-reading output flood | Slow client detached, shell still alive after eight seconds, explicit deletion succeeded. |
| Graceful supervised shutdown | Five tracked shell/job processes removed; WebSocket close code 1001. |
| Forced backend death | systemd removed all five tracked processes in 20.115 s; no close frame, as expected after SIGKILL. |
| Application/proxy log review | No test credentials, terminal markers, or terminal resource paths found. |

Commands are documented in [development](development.md), including `dotnet test`, client build/tests, NativeAOT publish, browser acceptance, and the `liveness`, `flood`, `graceful`, and `forced` probes. For the browser run, `SHELLDECK_CHROMIUM_PATH` selected the installed Chromium binary.

The first-slice document retains historical evidence for the earlier connection-scoped implementation; its disconnect-cleanup expectations no longer apply. Exact screen restoration and multiple terminal tabs remain future work.
