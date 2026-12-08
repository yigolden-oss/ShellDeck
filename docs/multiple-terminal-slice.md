# Multiple-terminal slice

The workspace contract below remains applicable. The [snapshot slice](terminal-snapshot-slice.md)
supersedes its WebSocket v2/recent-byte replay behavior with v3 screen restoration.

ShellDeck owns independent named PTYs and restores every current session as a connected tab. Switching tabs preserves xterm instances and WebSockets. Refresh, logout, and transport failure preserve shells; explicit End, process exit, and backend shutdown clean them up. Sessions and names remain process-local and do not survive a backend restart.

## Server contract

- `ShellDeck:Terminal:MaxSessions` defaults to 8 and accepts 1–32. All registered sessions count, including startup, closing/final-output drain, and failed cleanup. Creation reserves capacity before launching. Failed launch releases it; unconfirmed cleanup retains only the affected slot.
- GET `/api/terminals` returns every registered session ordered by creation time, then ID. Metadata adds `title`; default labels are `Terminal N` with a process-local increasing counter.
- POST retains `{rows, cols}` and returns 201 with metadata. Capacity exhaustion or shutdown returns 409. No creation retry/idempotency protocol is added.
- PATCH `/api/terminals/{id}` accepts `{title}` and returns 200 with metadata. Titles are trimmed, 1–80 UTF-16 code units, and contain no control characters (including leading/trailing controls). Duplicate titles are allowed. Invalid input returns 400, absent ID 404, and non-running session 409. Non-JSON content returns 415; bodies above 4 KiB return 413. Authentication, HTTPS, exact Origin, and antiforgery protection match other mutations.
- DELETE retains idempotent cleanup semantics and affects only its ID. One active attachment is allowed per session. Logout revokes all attachments without terminating shells; shutdown initiates cleanup of every session before waiting.
- WebSocket protocol `shelldeck.terminal.v2`, per-session replay bounds, flow control, and native cleanup rules are unchanged. Memory bounds multiply by session count; each shell can consume additional OS resources independently.

## Browser behavior

The workspace lists and reconciles sessions on login/load, browser focus, manual refresh, and successful mutations. Components are keyed by ID. All restored tabs attach; another browser cannot take over an attachment. Reconnection always targets the same ID.

Hidden tabs continue writing and acknowledging output at their stored dimensions. Only the selected terminal accepts keyboard input or sends viewport resizes. Selecting it fits and focuses it after replay completes. Arrow keys, Home, and End navigate the accessible tab bar. The selected ID is remembered in sessionStorage.

New terminal uses the selected terminal's last visible dimensions, falling back to 80×24. Creation is serialized within a page. A lost response triggers list discovery and an explicit uncertainty message; it never causes an automatic POST retry or selection of an assumed matching session. If discovery fails, New terminal stays disabled until discovery succeeds.

Rename uses an inline Save/Cancel form. End removes a tab after confirmed DELETE; failures preserve retry controls. The next tab becomes active, or the previous tab when ending the last tab. Natural exits retain the local terminal output and exit status until Dismiss or page reload. Missing sessions discovered on refresh similarly retain a dismissible local tab. No replacement shell is created automatically.

The client and backend deploy together. There is no data migration. Tab reordering, split panes, attachment takeover, exact screen restoration, and restart persistence remain out of scope.

## Validation

Backend tests cover session isolation, replay/input/resize separation, concurrent capacity reservations, failed startup/cleanup, shared deletion, rename validation and security, and logout/shutdown across sessions. Client tests cover replay and reconnection plus tab switching, hidden output acknowledgment and input suppression, stable instances during rename, lost creation responses, selection, and cancellation.

Browser acceptance includes the original PTY semantics suite and a two-shell scenario covering names, different working directories and variables, background output, stable sockets on switching, refresh, logout/login, and deleting one shell while the other remains usable.

### Results

Validated on Linux x64/glibc with the .NET 11 SDK `11.0.100`:

| Check | Result |
|---|---|
| Solution build and native ABI probe | Passed; existing Aspire ASPIRE010 advisory remains |
| Backend unit tests | 25 passed |
| HTTP/WebSocket integration tests | 26 passed, including multi-session exit/delete/logout races |
| Client unit/component tests | 22 passed |
| Client type checking, lint, production build | Passed |
| Linux x64 NativeAOT publish | Passed without trimming or AOT diagnostics |
| Trusted-HTTPS Chromium acceptance | Both browser scenarios passed against the published executable and final client bundle |

The acceptance executable ran in a disposable systemd DynamicUser service behind a separate loopback Caddy proxy. Chromium trusted the local CA; certificate validation was not disabled. The two-shell check also verified keyboard tab navigation keeps focus on the tab bar. The temporary service, proxy, and browser CA trust entry were removed after validation. Runtime persistence remains limited to the backend lifetime.
