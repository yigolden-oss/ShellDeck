# Vendored Devolutions terminal core

Source: https://github.com/Devolutions/devolutions-terminal

Revision: `6ac1b6aecbe04cbef705577cdb1ac84b4e7cead0`

Imported all 17 C# files from `src/Devolutions.Terminal.Core/` and the upstream
MIT LICENSE. Namespaces are preserved. The local project targets .NET 11 and
enables NativeAOT and trimming analysis; no desktop or native engine is included.

Local changes:

- OSC 1 (icon label) is ignored and no longer changes the window title;
  OSC 0 and OSC 2 retain window-title behavior.
- Separate immutable restoration snapshots of both buffers and terminal state.
- Bounded replay-safe parser continuation tracking, excluding dispatched controls.
- Optional per-cell text limits for ShellDeck's bounded server emulator.
- DEC special graphics/UK character-set mapping and opt-in xterm compatibility
  for DCS controls and printable/REP boundaries. History-eviction tracking
  supports restoration notices.


- Opt-in xterm cursor save/restore preserves the effective character set and
  adjusts saved cursor rows as primary history scrolls.

The adapter and VT exporter live in ShellDeck, outside this directory. Updates
are manual: compare against the pinned source, review upstream changes, reapply
these extensions, and run imported regression and restoration tests. Do not
automatically replace locally modified files. Update this revision and change
list after each reviewed update.

Imported test sources retain upstream namespaces. Unicode fixtures retain their
own Unicode license.

Upstream tests run with invariant globalization disabled, matching their original
runtime configuration. ShellDeck keeps its existing invariant-globalization host.
