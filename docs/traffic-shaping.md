# Balanced WebSocket traffic shaping

The server controls traffic shaping through `ShellDeck:Terminal:TrafficShaping`. It defaults to `false`. Add this section to the server's `appsettings.json` alongside the existing authentication settings:

```json
{
  "ShellDeck": {
    "Terminal": {
      "TrafficShaping": true
    }
  }
}
```

Restart the backend after changing the value; it is bound at startup, like the other terminal settings. Standard .NET configuration overrides also work, including the environment variable `ShellDeck__Terminal__TrafficShaping=true`.

When disabled, the server selects `shelldeck.terminal.v3`; when enabled, it selects `shelldeck.terminal.v4.shaped`. The updated client offers both supported subprotocols and automatically uses the server's selection. A client that does not offer the configured protocol receives HTTP 400 before attachment. Enabling shaping therefore requires updated clients; older v3 clients work when shaping is disabled. Browser-local shaping preferences are ignored and removed when terminal preferences are saved; other preferences are retained.

Both protocols use the same authenticated `/api/terminals/{id}/stream` endpoint, exact Origin validation, session lease, and PTY lifecycle. No extra settings endpoint or per-browser transport override is exposed.

## Wire contract

Each shaped WebSocket message is binary and contains one logical message:

| Offset | Contents |
| --- | --- |
| 0 | Kind: 0 cover, 1 terminal bytes, 2 UTF-8 JSON control |
| 1–4 | Unsigned payload length, big-endian |
| 5 onward | Payload, followed by random padding |

Total message size must be the smallest fitting bucket: 256, 512, 1024, 2048, 4096, 8192, 16384, or 32768 bytes. Cover payload length is zero, yielding a 256-byte envelope. Terminal payloads remain limited to 16384 bytes; incoming client JSON controls retain the 1024-byte limit. Server controls are bounded by the 16384-byte envelope payload limit. Fragmented WebSocket messages are reassembled within a 32768-byte wire limit before decoding. Invalid envelopes close with 1008; oversized wire messages close with 1009.

Logical message meanings remain v3: attach, resize and acknowledgments from the client; ready, restore_complete, error and exit from the server. Terminal bytes retain their ordering and exact values, including partial UTF-8 sequences and control characters. Padding and cover never reach xterm or the PTY, count toward restoration lengths, or consume output acknowledgment credit.

## Scheduling and bounds

The browser queues controls and input for a single writer running every 25 ms, merging adjacent input up to 16 KiB without crossing a control message. The server schedules logical sends on 25 ms ticks, pipelines up to one 64 KiB logical credit window per batch, and combines available live-output chunks between sends. Its logical sends finish after the corresponding wire send, preserving restoration and final-exit ordering. Bulk traffic can emit multiple envelopes; this is not a fixed-rate transport.

Each direction sends one 256-byte cover envelope after 250 ms without an outbound envelope. Real traffic resets the idle interval. Browser cover is skipped when the socket is buffered. The server has one awaited writer, so cover cannot run concurrently with a real send. Socket-send deadlines remain bounded. Missed ticks are coalesced, with no catch-up cover burst. Browser timers are best effort, especially in background or suspended pages.

Queued envelopes and socket buffering are included in the browser's existing 64 KiB input budget. The server writer is bounded to 256 queued messages and 256 KiB of queued/in-flight envelopes. Existing logical PTY queues, output credit, acknowledgment-stall detection and ping/pong liveness remain in force. Disconnect, logout, expiry and disposal stop cover timers and discard unsent input. Padding increases wire sizes, so large pastes may hit buffering limits earlier than v3.

## Validation and network comparison

Automated tests exercise matching big-endian codec fixtures, bucket boundaries, malformed and fragmented envelopes, input batching, cover timing, bounded queues, timer cleanup, restoration, delayed acknowledgments, expiry, logout, reconnect and shell exit. Existing v3 assertions also run for shaped connections.

The real-PTY browser scenario is included in `e2e/terminal.spec.ts`. Run the full browser suite with shaping disabled. To test the shaped transport, start a disposable host with `ShellDeck:Terminal:TrafficShaping=true` and run the selected scenario with the credentials described in [development](development.md#browser-acceptance):

```sh
SHELLDECK_BROWSER_TRAFFIC_SHAPING=true npm run test:browser -- terminal.spec.ts --grep 'transport preserves a real PTY'
```

To evaluate a provider's disconnects, compare shaped and unshaped mode by changing the server configuration and restarting the backend on the affected network and on a working network. Use equal-duration idle, interactive, and bulk-output runs, then repeat each comparison. Record mode, workload, connection lifetime, reconnect count, browser close code/clean-close flag, and existing server error codes. Keep commands and terminal contents out of collected diagnostics. Packet captures are optional and should be handled privately.

Acceptance for implementation is correct terminal behavior and bounded resource use. Acceptance for the provider hypothesis requires repeatable improvements on the affected network; local tests cannot establish that. TLS encryption protects contents, but length/timing analysis remains possible, and application padding does not control TLS record boundaries.
