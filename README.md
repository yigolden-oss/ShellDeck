# ShellDeck

ShellDeck is a single-user web application for accessing persistent terminal sessions on a Linux server from a browser.

The browser is only a terminal client. ShellDeck's ASP.NET Core backend owns each pseudo-terminal (PTY) and its shell process, so terminal sessions continue running when the browser is refreshed, disconnected, or closed.

> [!NOTE]
> ShellDeck implements multiple authenticated, persistent Linux terminals with named tabs, xterm.js, resize, job control, server-owned screen snapshots, scrollback search, and automatic reconnection. **Refreshing, disconnecting, or signing out leaves the shell running. End terminal explicitly terminates it.** The default limit is eight terminals, configurable from one to thirty-two. Supported screen state and bounded history restore on reconnection; unavailable snapshots use explicit recent-output fallback.

## Development

See [getting started](docs/development.md) for prerequisites, project layout, secure local login, and validation commands. The stack and authentication decision is recorded in [ADR 001](docs/adr/001-stack-and-authentication.md).

The [snapshot slice](docs/terminal-snapshot-slice.md) defines the current restoration contract. The [multiple-terminal slice](docs/multiple-terminal-slice.md) defines workspace behavior. The [persistent terminal slice](docs/persistent-terminal-slice.md) and [first implementation slice](docs/first-implementation-slice.md) record earlier implementations.

## Goals

The first version will provide:

- A single configured user with password-based authentication.
- Multiple independent terminal sessions presented as browser tabs.
- Real Linux PTYs, supporting interactive programs, terminal resizing, signals, and ANSI output.
- Sessions that remain alive while no browser is connected.
- Reconnection to existing sessions after a page refresh or network interruption.
- A deliberately small, auditable deployment for one user on one Linux server.

## Non-goals for v1

The first version will not include:

- Multiple users, registration, roles, or tenant isolation.
- `tmux` or `screen` integration.
- Session survival across a ShellDeck backend restart or server reboot.
- Split panes, terminal sharing, or collaborative sessions.
- A file manager, file transfer, or an SSH client.
- Session recording, audit logs, or a command-history UI.
- OAuth, TOTP, or other multi-factor authentication.

## High-level architecture

```mermaid
flowchart TD
    Browser["SPA in browser<br/>login, tab bar, xterm.js"] <-->|HTTPS API / WSS| Proxy["Reverse proxy<br/>TLS termination"]
    Proxy <-->|HTTP / WebSocket on loopback| Web["ASP.NET Core backend"]
    Web --> Auth["Single-user authentication<br/>secure cookie"]
    Web --> Manager["Terminal session manager<br/>metadata + connection lifecycle"]
    Manager --> PTY1["Linux PTY<br/>shell process"]
    Manager --> PTY2["Linux PTY<br/>shell process"]
```

### SPA frontend

The single-page application is responsible for:

- Displaying the login screen.
- Listing terminal sessions and restoring their tabs after a reload.
- Creating, selecting, renaming, and closing terminal tabs.
- Hosting one xterm.js terminal instance per connected session.
- Sending keyboard input and resize events to the backend.
- Rendering terminal output received over WebSocket.
- Showing connection and reconnection state without treating a dropped connection as a closed terminal.
- Installing as a progressive web app with offline shell startup and an in-app prompt when a newer build is available.

A frontend tab is disposable UI state. The server-side terminal session is the durable runtime state.

### ASP.NET Core backend

The backend is responsible for:

- Authenticating the single configured user.
- Issuing and validating an HttpOnly authentication cookie.
- Serving the SPA and authenticated HTTP API.
- Creating, tracking, resizing, and terminating PTY-backed shell processes.
- Keeping terminal sessions alive independently of WebSocket connections.
- Streaming raw terminal bytes between each PTY and its attached browser.
- Tracking screen state continuously for a reconnecting browser, including detached output.
- Cleaning up explicitly closed or exited sessions.

### Linux PTY layer

Each terminal session owns a real pseudo-terminal and child shell process. Redirected standard input and output are not sufficient because interactive programs depend on PTY behavior for:

- Terminal dimensions.
- ANSI control sequences.
- Line discipline and interactive input.
- Signals such as Ctrl+C.
- Full-screen programs such as editors and process monitors.

The PTY implementation will be isolated behind a backend abstraction so session management and transport logic do not depend on low-level platform details.

## Session model

A terminal session has server-owned identity and lifecycle metadata, conceptually including:

| Field | Purpose |
|---|---|
| Session ID | Stable identifier used by the API and WebSocket endpoint |
| Title | Application-set terminal title (OSC 0/2), with manual names taking priority |
| PTY handle | Input, output, resize, and termination control |
| Child process | Shell process associated with the PTY |
| State | Starting, running, exited, or closing |
| Created time | Session creation metadata |
| Last connected time | Reconnection and cleanup metadata |
| Emulator and output buffer | Screen/history state, parser continuation and bounded raw fallback |

The in-memory session manager is the source of truth for v1. The browser obtains the current session list from the backend and reconstructs its tabs from that list.

### Lifecycle

```mermaid
stateDiagram-v2
    [*] --> Running: Create session and PTY
    Running --> Detached: Browser disconnects
    Detached --> Running: Browser reconnects
    Running --> Exited: Shell exits
    Detached --> Exited: Shell exits
    Running --> Closed: User closes session
    Detached --> Closed: User closes session
    Exited --> [*]: Remove session
    Closed --> [*]: Terminate and remove
```

| Event | Result |
|---|---|
| Browser tab closes | WebSocket disconnects; PTY and shell keep running |
| Page refreshes | SPA reloads the session list and reconnects |
| Network drops | PTY and shell keep running; client may reconnect |
| Shell exits | Session becomes exited and is cleaned up |
| User closes a terminal | Backend terminates the PTY/process and removes the session |
| Backend restarts | All terminal sessions end |
| Server reboots | All terminal sessions end |

The last two behaviors are intentional consequences of having ShellDeck own PTYs directly instead of delegating persistence to `tmux`.

## Interfaces

The initial HTTP API is expected to expose these responsibilities:

| Method and route | Responsibility |
|---|---|
| `POST /api/auth/login` | Validate the configured credential and issue the auth cookie |
| `POST /api/auth/logout` | End the authenticated browser session |
| `GET /api/auth/session` | Return the current authentication state |
| `GET /api/terminals` | List active terminal sessions |
| `POST /api/terminals` | Create a PTY-backed terminal session |
| `PATCH /api/terminals/{id}` | Rename a terminal session |
| `DELETE /api/terminals/{id}` | Close and remove a terminal session |
| `WS /api/terminals/{id}/stream` | Attach to terminal input, output, and control messages |

The WebSocket protocol will remain intentionally small:

- Binary frames carry terminal input and output bytes.
- Text control messages carry structured events such as terminal resize.
- The authenticated cookie is used during the WebSocket upgrade.
- A session may continue running with zero connected WebSockets.
- v1 permits at most one active browser attachment per terminal session, avoiding conflicting input and resize ownership.

## Optional native image paste

Enable `ShellDeck:Terminal:NativeImageClipboard` and install Xvfb and xclip to paste or drop images into CLI prompts through a private Linux clipboard per terminal. It defaults to `false`. See [configuration, behavior and validation](docs/native-image-clipboard.md).

## Optional traffic shaping

Set `ShellDeck:Terminal:TrafficShaping` to `true` in the server's `appsettings.json` and restart the backend to enable balanced traffic shaping for all new terminal connections. It defaults to `false`. The updated browser client automatically uses the protocol selected by the server; there is no browser toggle, and obsolete browser preferences are ignored. Both client and server must be updated before enabling shaping.

Shaped connections batch traffic on 25 ms ticks, pad binary envelopes to size buckets, and send a 256-byte cover envelope after 250 ms of outbound silence in each direction. This adds up to approximately 50 ms to a typing-and-echo exchange and about 7.4 MB/hour of idle application traffic per connected terminal, plus network overhead. Inactive terminal tabs also send cover traffic. Wire-buffer limits include padding, so large pastes can reach the input limit sooner.

Continue using HTTPS/WSS. Shaping may reduce recognizable small exchanges, but does not guarantee that a network provider will allow the connection. Heavy output, connection duration, and background-browser timer throttling remain observable. WebSocket envelopes do not necessarily match TLS records or network packets.

See [configuration, transport details and validation](docs/traffic-shaping.md).

## Authentication and security

ShellDeck exposes a privileged shell, so secure defaults are part of the architecture rather than optional polish.

- Store only a slow password hash, never a plaintext password.
- Use a custom ASP.NET Core authentication handler with an HMAC-SHA256 signed HttpOnly cookie, PBKDF2 password hash, and process-local logout revocation; see ADR 001.
- Mark cookies `HttpOnly` and `SameSite=Strict`; `ShellDeck:Auth:SecureCookies` defaults to `true` for authentication and CSRF cookies.
- Require HTTPS and secure WebSockets in deployment.
- Apply CSRF protection to state-changing HTTP endpoints.
- Rate-limit login attempts.
- Validate WebSocket origins and require authentication before attachment.
- Generate unguessable session IDs and authorize every session operation.
- Bound per-session output buffers and all incoming control-message sizes.
- Validate terminal dimensions before applying resize requests.
- Run ShellDeck as a dedicated, unprivileged operating-system user.
- Bind the HTTP-only application to loopback behind an HTTPS reverse proxy.
- Expose only the reverse proxy to the network.
- Never place credentials in URLs or logs. Session IDs identify resources in API paths; do not log those paths or terminal payloads.

Because ShellDeck is single-user, every terminal inherits the operating-system permissions of the account running ShellDeck. Compromise of the web application therefore grants shell access with that account's privileges.

## Deployment model

The intended deployment is one ShellDeck instance on the Linux server it controls:

```mermaid
flowchart LR
    Client["Browser"] -->|HTTPS / WSS| Proxy["Caddy or nginx"]
    Proxy -->|HTTP / WebSocket on loopback| App["ShellDeck<br/>ASP.NET Core + SPA"]
    App --> PTYs["In-memory sessions<br/>Linux PTYs + shells"]
```

A separately installed reverse proxy must terminate TLS, enforce external HTTPS, and forward HTTP and WebSocket traffic to the private backend. Kestrel supports HTTP loopback listeners only; the application does not process forwarded scheme headers or enforce HTTPS request schemes. The ShellDeck process runs under a dedicated operating-system account and starts shells as that same account.

No database is required for v1. Authentication configuration and the password hash are supplied through protected server configuration. Runtime terminal state exists only in backend memory and operating-system processes owned by that backend.

## Reconnection and output buffering

A detached PTY can continue producing output while no browser is connected. ShellDeck continuously feeds that output into a managed terminal emulator and a bounded fallback ring.

- PTY output is always drained so the child process cannot block on a full buffer.
- The vendored Devolutions C# core tracks screen state and bounded primary scrollback without another native emulation library.
- On attachment, the backend captures immutable screen state and registers live output atomically, then sends VT restoration bytes before queued live output.
- Slow clients do not create an unbounded server queue.
- Scrollback defaults to 1000 lines, configurable from 0 to 10000. Restoration is capped at 32 MiB, with a 64 KiB parser-continuation limit.
- Logout and login expiry detach the browser immediately but preserve the shell for a later login.
- Unsupported state or failed snapshot export uses bounded recent-byte replay, with an explicit UI notice. The fallback ring defaults to 1 MiB, configurable from 64 KiB to 8 MiB.

Screen restoration targets ordinary text shells and full-screen VT programs. See the [snapshot contract](docs/terminal-snapshot-slice.md) for supported behavior and limits. Retained history is not a complete transcript or audit log.

## Concurrency and cleanup

The session manager must coordinate creation, attachment, output, resize, process exit, and deletion without races.

- Session lookup and state transitions are thread-safe.
- Only one cleanup path owns PTY and process disposal.
- Closing a session is idempotent.
- Process-exit handling cannot resurrect or double-remove a session.
- WebSocket cancellation detaches the client but does not terminate the PTY.
- Application shutdown explicitly terminates all owned sessions.

## Planned project boundaries

The implementation is expected to keep these concerns separate:

- **Web client:** login flow, tab state, xterm.js integration, and reconnection UX.
- **HTTP/WebSocket host:** authentication, API endpoints, validation, and transport.
- **Session management:** terminal identity, lifecycle, buffering, and attachment rules.
- **PTY adapter:** Linux-specific process creation, byte streams, resizing, signals, and disposal.
- **Deployment:** reverse-proxy configuration and service supervision.

This separation keeps Linux-specific PTY code small and testable while the rest of the backend remains ordinary .NET application code.

## Initial implementation sequence

1. **Implemented:** authenticated xterm.js communication with one Linux PTY over WebSocket.
2. **Implemented:** in-memory ownership and bounded output replay for one persistent terminal.
3. **Implemented:** multiple-session HTTP endpoints, naming, capacity limits, and the tabbed SPA.
4. **Implemented per terminal:** disconnect, refresh recovery, and automatic reconnection.
5. **Implemented for current endpoints:** authentication, mutation CSRF/origin protection, and attachment revocation without shell termination.
6. **Implemented for current behavior:** lifecycle, resize, concurrency, and failure-path tests.
7. **Implemented:** Linux systemd and Caddy deployment templates.
8. **Implemented:** managed terminal-state snapshots and WebSocket v3 restoration, with bounded recent-output fallback.

## Key architectural decision

ShellDeck deliberately uses backend-owned PTYs rather than `tmux`.

This keeps the host's normal `tmux` namespace untouched and gives the application direct control over terminal lifecycle and metadata. The tradeoff is that persistence is limited to the lifetime of the ShellDeck backend process. If restart-resistant sessions become a future requirement, that will require a separate design decision rather than being implicit in v1.

### Shell activity

Terminal tabs show a command-running spinner using OSC 133 shell integration.
Integration is enabled by default; disable it with
`ShellDeck__Shell__ShellIntegration=false`. Bash (4.4+), Zsh, and Fish are
supported. Changing the configured shell requires creating a new terminal.
The default Bash session still skips user profile and rc files.

Interactive Bash uses a managed rc file, Zsh uses a startup shim, and Fish uses
an initialization command. Explicit login/no-rc or custom Bash rc-file launches
may require manually sourcing the corresponding file from `Pty/Integration` in
the published application. Bash uses `bash.sh`, Fish uses `fish.fish`, and Zsh
uses `zsh.sh` (source after normal initialization for manual integration).
Unsupported shells show unknown activity until they emit OSC 133 markers.

Busy means a command has started and the prompt has not returned. Editors and
commands waiting for input count as busy; background jobs do not after the
prompt returns. SSH and nested shells are not automatically integrated.
Activity is advisory and never prevents closing a terminal.
