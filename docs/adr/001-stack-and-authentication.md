# ADR 001: Stack and authentication concept

Status: accepted by the repository initialization request.

## Decision

Use .NET 11 / ASP.NET Core minimal APIs, NativeAOT as the deployment target, source-generated JSON, React 19, TypeScript 6, Vite 8, Tailwind CSS 4, Aspire 13.5.3, and xUnit v3 with Microsoft.Testing.Platform. The client has an esproj for Visual Studio. AppHost uses Aspire's package-based dashboard/DCP tooling (`AspireUseCliBundle=false`) so building the solution does not require a separately installed Aspire CLI; its advisory ASPIRE010 is expected. ServiceDefaults supplies health checks, service discovery, resilience and OpenTelemetry. Version-control packages, a database layer, LLM features, browser automation integration and work-item history are not used.

Authentication uses a custom closed AuthenticationHandler registered in the standard ASP.NET Core authentication/authorization pipeline, using a signed HMAC-SHA256 payload in an HttpOnly cookie. Passwords use BCL PBKDF2-HMAC-SHA256 (one million iterations, 32-byte random salt, 32-byte output, fixed-time comparison). Parsing bounds iteration counts and rejects malformed hashes at startup.

This supersedes the .NET 10, framework-free client and built-in cookie handler choices in the first-slice document. NativeAOT is a publish target, not a claim that every framework component is officially supported: a real Linux NativeAOT publish and runtime authentication smoke test is required before release, especially for custom authentication and framework antiforgery.

## ShellDeck-specific protections

- No anonymous bypass or plaintext development password. `ShellDeck:Auth:SecureCookies` defaults to true and controls both authentication and CSRF cookies.
- Secure mode uses `__Host-ShellDeck` and `__Host-ShellDeck-Csrf`; disabling Secure cookies uses `ShellDeck` and `ShellDeck-Csrf`. Both modes retain HttpOnly, SameSite=Strict, Path=/, and no Domain; authentication uses a nonpersistent cookie with an eight-hour absolute signed expiry.
- A random process-local signing key and generation. Restart invalidates all cookies. Logout rotates the generation and invalidates all previously issued cookies. No database or login-session registry.
- ASP.NET Core antiforgery on login and logout. Request tokens remain in browser memory; fresh tokens are fetched after identity changes. Mutation requests also require the configured exact HTTP or HTTPS Origin.
- Application-wide limit of five login attempts/minute, no queue, a 4 KiB body limit, and no-store authentication responses.
- Authentication failures return status codes, not redirects. No credentials in URLs, logs or local storage.
- The backend accepts HTTP loopback listeners only and does not process forwarded scheme headers or enforce request schemes. A separately installed reverse proxy owns TLS and external HTTPS enforcement. Local browser traffic normally goes through a trusted HTTPS proxy.

Signing deliberately avoids a configurable or hash-derived persistent key: process-local keys match ShellDeck's existing restart-requires-login requirement without adding secret provisioning. Stateless validation plus one revocation generation is sufficient for the current single-user foundation.

## Scope and remaining gates

Initialization implements login, logout, auth-state and CSRF endpoints, a login UI, project wiring and guard tests. It exposes no PTY, terminal WebSocket endpoint, session manager or reconnect path. The client is served from the backend's wwwroot after publish; Vite proxies the API during development.

The next terminal implementation must add synchronization between logout and slot acquisition, cancel the active connection on logout/expiry, validate exact WebSocket Origin/subprotocol, enforce non-root/private-listener startup policy, and pass the existing Linux transport/cleanup acceptance matrix. Do not infer terminal security or deployability from successful login tests alone.
