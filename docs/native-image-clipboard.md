# Native image clipboard

ShellDeck can bridge browser images into the native Linux clipboard used by terminal CLIs. Enable `ShellDeck:Terminal:NativeImageClipboard` (or `ShellDeck__Terminal__NativeImageClipboard=true`) and restart the backend. It defaults to `false`; existing terminals end on restart as usual.

On Ubuntu, install the optional dependencies:

```sh
sudo apt-get install xvfb xclip
```

Both executables must be available on the backend service's PATH. Install xclip in `/usr/bin` or `/usr/local/bin` so terminal programs can also find it on ShellDeck's shell PATH. Missing executables fail startup when the feature is enabled. Each new terminal starts a private authenticated Xvfb display and inherits only its own `DISPLAY` and `XAUTHORITY`, in addition to ShellDeck's existing shell environment. No desktop session is required. X11 TCP listening is disabled. Allow local X11 Unix sockets and service-owned temporary directories if you add service sandboxing. Budget one Xvfb process per terminal and one clipboard owner after an image is pasted.

Focus the CLI prompt, then paste with Ctrl+V/⌘V, choose Paste in the terminal context menu, or drop an image file onto the terminal. ShellDeck normalizes the image to PNG, uploads it, verifies that the private clipboard serves it, then sends raw Ctrl+V to the program. Check the CLI's attachment indicator before sending your prompt. The browser's image gesture must be available to the page; when clipboard menu permissions are denied, use keyboard paste. Browser clipboard APIs require a secure context (HTTPS or localhost).

One image is accepted per gesture. PNG, JPEG, WebP and GIF are supported; animated images use the first frame. Both the source and normalized PNG are limited to 10 MiB, dimensions to 8192 pixels per side and the decoded image to 16 million pixels. The server independently bounds upload bytes and validates the PNG header/dimensions; it does not fully decode PNGs. Uploads use the same cookie authentication, exact Origin and CSRF checks as other mutations, plus an identifier for the current terminal attachment. Only the image endpoint allows bodies larger than the ordinary 4 KiB limit.

Clipboard contents belong to the server terminal, surviving browser refresh, disconnection and logout. A subsequent image replaces the selection. Ending the terminal or shutting down ShellDeck terminates its selection owner/display and removes its private authentication directory. Clipboard images are not added to the terminal replay or logged. The receiving CLI may save its own copies according to its lifecycle.

Use the default Linux Ctrl+V image-paste binding. OpenCode reads the clipboard through Linux utilities; Codex uses a native clipboard library. Claude Code also documents Ctrl+V image paste. Custom keybindings, changing DISPLAY/XAUTHORITY, nested SSH, containers without access to the display, and a text-only model can prevent attachment. ShellDeck does not detect which program is focused, submit a prompt, fall back to a file path, or receive a confirmation that the CLI consumed the image. Rapid successive gestures should wait for the previous attachment indicator.

## Validation

The native unit and integration tests run when Xvfb and xclip are on PATH and otherwise report a dependency skip. They cover clipboard readback, independent displays, replacement, shell environment propagation, stale attachment rejection, request guards and cleanup. The browser image test covers actual clipboard image decoding, menu paste, drop and raw Ctrl+V transport with mocked server endpoints.

```sh
dotnet test --project tests/ShellDeck.UnitTests -p:BuildClientProject=false
dotnet test --project tests/ShellDeck.IntegrationTests -p:BuildClientProject=false
cd source/ShellDeck.Client
npm test
npm run build
SHELLDECK_BROWSER_ORIGIN=http://localhost:5188 npx playwright test e2e/image-clipboard.spec.ts
```

The browser test requires a client dev server on the configured origin. Real CLI compatibility must additionally be checked at the CLI prompt without submitting a model request; record versions and observed attachment indicators.

Validation: OpenCode CLI v2.0.23 (TUI banner 2.0.26) displayed `[Image 1]`, and Codex CLI 0.160.0 displayed `[Image #1]` after reading the private X11 image clipboard. No prompt was submitted. Codex used temporary command-line provider overrides with authentication disabled to bypass an unrelated account initialization failure; the clipboard read still used its native implementation. Claude Code was not installed and remains unverified.

Native text copies (including Codex selections) are forwarded from the private X11 clipboard to the active, focused browser terminal using OSC 52. This requires libX11.so.6, libXfixes.so.3 and XFixes support in Xvfb. Browser permissions may require clicking Retry in the copy notification. Only valid UTF-8 text up to 100,000 bytes is forwarded; copies made while detached or restoring are discarded and never replayed.
