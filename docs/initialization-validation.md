# Initialization validation

Environment: Ubuntu 24.04 LTS x86_64 with the .NET 11 SDK `11.0.100` and the repository's pinned Node.js toolchain. Dependency versions are in the project files and npm lockfile.

| Check | Result |
|---|---|
| Solution build (`dotnet build ShellDeck.slnx --disable-build-servers -m:1`) | Passed; one expected Aspire ASPIRE010 advisory for package-based tooling |
| Backend unit tests | 3 passed |
| HTTP integration tests | 2 passed |
| Client type checking, ESLint and Vite production build (`npm ci`, `npm run build`) | Passed |
| Client tests (`npm test`) | 4 passed |
| Linux x64 NativeAOT publish | Passed; no trimming/AOT diagnostics |
| Published frontend layout | wwwroot contains index.html and bundled JS/CSS only |
| Native executable authentication smoke | Passed |
| `git diff --check` | Passed |

The backend test assemblies were executed directly with `dotnet tests/<project>/bin/Debug/net11.0/<project>.dll` after building; the environment's `dotnet test` build-server invocation stalled. The projects use xUnit v3/Microsoft.Testing.Platform.

The native smoke launched the published executable with temporary generated credentials and exercised static SPA serving, rejection of insecure API requests, anonymous 401, antiforgery bootstrap, successful login, secure cookie flags, authenticated session, logout and copied-cookie replay rejection. It used the private loopback listener with trusted forwarded HTTPS headers, not a real browser/TLS proxy. The terminal endpoint returned 404, as intended.

No real-browser, Aspire runtime, PTY, WebSocket, session-management or reconnection acceptance is claimed. These remain separate from initialization. The existing first-slice Linux/browser acceptance matrix still applies before any shell is exposed.
