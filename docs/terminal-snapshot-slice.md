# Terminal snapshot slice

ShellDeck tracks each terminal continuously with the vendored managed
Devolutions terminal core, including while no browser is attached. Reconnection
restores supported screen state and bounded primary scrollback before live output.
This supersedes the raw replay contract in the earlier persistent/multiple slices.
Shells still survive refresh, logout and network loss, but not backend restart.

## State and ownership

Each session owns one emulator initialized before its PTY starts. Capture feeds
the emulator and raw fallback ring under the session gate before offering live
output. Resize uses the same gate to coordinate PTY, emulator and metadata.
Attachment copies immutable restoration state and registers its live queue
atomically; VT encoding occurs outside the gate. Output after that boundary is
queued exactly once, including output received during encoding or transfer.
The existing slow-client queue/ack limits and final-output drain deadlines apply.

Restoration includes primary content/history, the active alternate screen,
attributes/colors/hyperlinks, soft wrapping, wide/combining text, cursor and saved
cursor, margins/tab stops, supported character sets, and input modes. xterm clears
the alternate screen when returning to the primary buffer; inactive alternate
content is therefore captured but is not replayed into a primary-screen browser.
An unfinished UTF-8/VT suffix is appended last, without repeating dispatched C0
controls. Snapshot export generates no queries, bells, clipboard or notification
requests. Emulator response events are not wired to PTY input; the attached browser
remains the query responder. Detached query-response behavior is unchanged.

The browser loads the pinned xterm Unicode grapheme addon so ordinary emoji and
grapheme clusters use the same cell layout as the managed emulator. The headless
comparison probe loads the same addon. Unicode tables and advanced emulator
extensions can still differ; restoration guarantees are limited to supported,
validated behavior rather than every possible Unicode/emulator extension.

The core project is pinned and attributed in
[`PROVENANCE.md`](../vendor/Devolutions.Terminal.Core/PROVENANCE.md). It adds no native
emulation dependency. The existing Linux PTY still uses operating-system interop.

## Limits and fallback

- `ShellDeck:Terminal:ScrollbackLines`: 1000 by default, accepts 0–10000. The
  browser uses the same limit, including hidden terminals.
- VT restoration payload: at most 32 MiB. If encoding exceeds it, retry with
  successively less oldest history; never truncate screen or parser state.
- Parser continuation: at most 64 KiB. An oversized unfinished sequence falls
  back until a new sequence/ground boundary makes continuation available again.
- Emulator cell text: at most 256 UTF-16 code units. Exceeding this or another
  emulator processing failure disables emulation for that session while the raw
  PTY output continues draining. Shell ownership is unaffected.
- `ReplayBytes`: the existing 64 KiB–8 MiB ring, default 1 MiB, remains the raw
  replay fallback. Queue and screen/history memory are separately bounded by
  session count, dimensions and configured scrollback; payload size is not a
  total process-memory limit.

Image protocols, downloadable glyphs, macros, VT52, unsupported keyboard
protocols, nonstandard character sets, left/right margins and double-width/height
rows are outside the snapshot guarantee. A printable continuation in active insert
mode also uses fallback because repainting it would move existing cells.
Snapshot/export failure uses bounded
recent-output replay and the UI explicitly says the screen snapshot is unavailable.
Snapshot restoration is intended for ordinary text shells and full-screen VT
programs; it does not claim pixel-perfect parity for every emulator extension.

## WebSocket v3

The required subprotocol is `shelldeck.terminal.v3`; client and backend deploy
together. HTTP routes are unchanged. Reload an older client
after upgrading.

1. Client sends `attach` with dimensions within five seconds.
2. Server sends `ready` with stored `rows`, `cols`, `restoreBytes`, `restoreKind`
   (`snapshot` or `recent_output`), `historyTruncated`, and `scrollbackLines`.
   It also carries `title`, `defaultTitle`, and `isTitleCustom`, captured at the
   same attachment boundary. These title fields are also returned by terminal
   HTTP metadata. The browser ignores replay title events, applies this captured
   effective title, and follows live OSC 0/2 changes unless manually renamed.
3. Binary frames, at most 16 KiB each, carry restoration bytes. The client
   acknowledges only after xterm's write callback. The existing 64 KiB credit
   ceiling and 256 KiB live queue remain in effect. Restoration and live output
   pipeline frames within that window instead of waiting for each frame's ACK.
   While bytes are outstanding, five seconds without acknowledgment progress
   disconnects the client, even if no further output arrives. Acknowledgments
   renew this deadline; sending more output does not. Restoration completion
   and final exit still wait for all outstanding bytes to be acknowledged.
4. After all restoration acknowledgments, server sends `restore_complete`.
   The browser enables input and fits/resizes the active viewport only when all
   restoration writes have completed. Binary live output follows.
5. Input, resize, error, exit and authentication rules retain their prior
   semantics. A dropped connection never creates or terminates a shell.

## Validation

Run the backend unit tests before `npm run test:restoration` in the client. Unit
tests generate `restoration-fixtures.json` beside their Debug assembly; the Node
probe consumes the actual C# exporter bytes using xterm's matching headless engine.
An optional argument supplies the fixture path for another build configuration.
It compares cells/attributes, wrapping, cursor, history, screen selection, input
modes and subsequent live output against uninterrupted xterm state.

Browser acceptance includes a controlled full-screen program: screen pixels
across refresh, asynchronous detached output across logout/login, viewport resize,
return to primary, continued input and identical shell PID. The existing browser,
flood and liveness checks also apply. Imported parser/buffer/Unicode regressions,
protocol gating, explicit fallback and ring-eviction restoration are covered by
backend/client tests.

Implementation validation: 1153 backend unit tests, 31 integration tests, 28 client
tests, 29 actual-xterm comparison cases and all three published HTTPS browser
tests passed. Linux x64 NativeAOT publish passed with the vendored license included.
Published PTY probes confirmed idle-disconnect shell survival, slow-client
detachment under output flood, and explicit terminal cleanup.
