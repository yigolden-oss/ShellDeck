# Linux PTY implementation spike

**Result: proceed with a C# PTY adapter using `LibraryImport` and glibc `posix_spawn` for the initial Linux x64 target.** The spike demonstrated a controlling terminal, Bash job control, resize, terminal-generated Ctrl+C, terminal byte exchange, exit status, and cleanup under both regular .NET and NativeAOT. A custom native helper is not required for the tested launch sequence. This is feasibility evidence, not completion of the [first terminal slice](first-implementation-slice.md).

## Environment and artifacts

The experiments ran as a non-root user on Ubuntu 24.04 LTS x86_64/glibc, with the distribution's Bash and GCC and the .NET 11 SDK `11.0.100`.

All experimental source, executables, and raw results remain in a temporary directory outside the repository. These are disposable artifacts that may disappear when the system cleans temporary storage; this report preserves the findings. No prototype code was added to the application.

| Artifact | Purpose |
|---|---|
| `pty-helper.c`, `pty-helper` | Standalone native helper using `forkpty` |
| `test.py`, `results.json` | Native-helper tests and measured results |
| `abi.c`, `abi` | Native header probe for spawn object sizes and constants |
| `managed/Program.cs`, `managed/Spike.csproj` | C# `LibraryImport` implementation and tests |
| `managed-jit.log` | Regular .NET execution results |
| `publish.log`, `aot/Spike`, `managed-aot.log` | NativeAOT build and execution evidence |

## Approaches tested

The initial C helper runs outside .NET, calls `forkpty`, and executes Bash in its native child. It relays input and resize commands from a pipe to the PTY and returns raw PTY output. An exec-error pipe distinguishes failure to execute the shell from successful startup. This proved the terminal and cleanup behavior, but introduces another executable and a private transport protocol.

The second implementation uses only C# source and generated `LibraryImport` bindings to `libc.so.6`. Its launch sequence is:

1. Open `/dev/ptmx` with `O_RDWR | O_NOCTTY | O_NONBLOCK | O_CLOEXEC`; call `grantpt`, `unlockpt`, and `ptsname_r`.
2. Apply the initial dimensions to the master with `TIOCSWINSZ`.
3. Initialize spawn attributes with `POSIX_SPAWN_SETSID`, an empty child signal mask, and default signal dispositions.
4. Add a file action that opens the slave as descriptor 0 with `O_RDWR`, deliberately without `O_NOCTTY`. Duplicate descriptor 0 onto 1 and 2.
5. Add `posix_spawn_file_actions_addchdir_np` for the working directory and `posix_spawn_file_actions_addclosefrom_np` to close descriptors 3 and above in the child.
6. Call `posix_spawn` with an absolute Bash executable, explicit arguments, and an allowlisted environment. Destroy the spawn objects and free temporary native allocations in the parent.
7. Retain the master and shell PID for I/O, resize, exit observation, and cleanup.

The ordering matters: spawn creates the new session before its file actions open the slave. On the tested Linux target, this acquires the controlling terminal. Simply duplicating a slave descriptor already opened in the parent would not demonstrate the same acquisition. The documented ordering and `POSIX_SPAWN_SETSID` behavior are described in the [Linux posix_spawn manual](https://man7.org/linux/man-pages/man3/posix_spawn.3.html).

There is no managed post-fork execution or managed callback in this design. The C# caller prepares data; libc performs child setup and exec. Calling `forkpty` through P/Invoke and then branching into managed child code is not the recommended alternative. The [forkpty manual](https://man7.org/linux/man-pages/man3/forkpty.3.html) describes the combined PTY, fork, and controlling-terminal setup used by the native-helper experiment.

The spike launches `bash --noprofile --norc -i` in `/tmp` with only `PATH`, `TERM=xterm-256color`, `LANG=C.UTF-8`, `HOME=/tmp`, and a recognizable prompt. Application configuration and credentials are not copied. The production adapter should use the configured service user's home and explicitly chosen shell policy.

## Observed results

| Check | Native helper | C# regular .NET | C# NativeAOT |
|---|---|---|---|
| `tty` and `test -t` for stdin, stdout, stderr | Passed | Passed | Passed |
| Initial dimensions 24 rows, 80 columns | Passed | Passed | Passed |
| Resize to 40 rows, 120 columns, verified by `stty size` | Passed | Passed | Passed |
| ANSI escapes and UTF-8 `雪é` through the PTY | Passed | Passed | Passed |
| Ctrl+C stops foreground `sleep 30`; shell remains usable | Passed | Passed | Passed |
| Final output marker followed by `exit 7` | Marker and status received | Marker and status received | Marker and status received |
| Foreground/background jobs ignoring HUP and TERM | Removed | Removed | Removed |
| Missing executable | Exec error 2, status 127, no READY | Spawn returned error 2 | Spawn returned error 2 |
| 50 start/exit/cleanup cycles | Passed | Passed | Passed |
| Driver process FD count before/after cycles | 4 / 4 | 30 / 30 | 5 / 5 |

The cleanup fixture had five processes in three process groups: the shell plus foreground and background jobs with children. After allowing two seconds for graceful shutdown, the spike forced termination and reaped children. Observed cleanup times were 2,029 ms for the helper, 2,030 ms for regular .NET, and 2,039 ms for NativeAOT. The fixtures verified that their session members were gone. These are individual observations, not latency guarantees or stress benchmarks.

The regular .NET and NativeAOT process listings showed the shell PID, session ID, and shell process group ID equal, with the foreground `ps` command in a separate process group. Combined with the Ctrl+C and job cleanup checks, this supports functioning job control in the tested shells.

NativeAOT publish succeeded without trimming or AOT warnings. The resulting executable was an x86-64 ELF and executed the tests successfully. `ldd` listed libc, libm, and the system loader; it did not require the spike's native helper or a custom shared library.

## Production work still required

**ABI definitions:** the native header probe reported `sizeof(posix_spawnattr_t) = 336`, `sizeof(posix_spawn_file_actions_t) = 80`, `sizeof(sigset_t) = 128`, and `POSIX_SPAWN_SETSID = 128`. The C# experiment allocates exactly those sizes. These are target-specific facts, not portable POSIX layouts. Production bindings need explicit Linux x64/glibc support checks, verified layouts/constants, and native-header conformance tests. Other architectures and musl remain unverified. GNU spawn extensions are intentional dependencies.

**Process ownership:** both fixtures use a dedicated process configured as a child subreaper, scan `/proc` for session members, signal members, and reap adopted children. This is sufficient for the tested ordinary jobs, but is not race-proof containment. The scan/signal interval, PID reuse, new jobs during cleanup, stopped jobs, and descendants that create new sessions need deliberate treatment. In particular, do not transplant `waitpid(-1)` into the web host: it could consume another component's child exit status. Establish a coordinated reaper and explicit child ownership, or revisit a helper if isolation materially simplifies this responsibility. Service-level cleanup remains required for host death and escaping descendants.

**I/O and resource ownership:** the C# spike uses nonblocking native reads/writes with short polling sleeps and finite test deadlines. It does not implement a production asynchronous pump, cancellation wakeups, byte-counted queues, SafeHandle ownership, or disposal races. Error paths also need initialized-object tracking and complete unwind tests. Implement these before exposing a terminal endpoint. Preserve the separate meanings of POSIX spawn return codes and syscall `errno`.

**Output and exit:** receiving one final marker before status 7 does not prove arbitrary output is fully drained during every exit race. Production must coordinate output EOF, process exit, pending output, surviving jobs holding the slave open, and bounded cleanup. The helper's EOF-based loop is also insufficient for a shell exit while background jobs retain the slave.

**Unverified acceptance:** no browser, full-screen editor, explicit SIGWINCH handler, split UTF-8 transport frame, WebSocket, authentication, silent network failure, output flood, forced host death, or concurrent cleanup race was tested. Resize dimensions were verified; the [Linux TIOCSWINSZ manual](https://man7.org/linux/man-pages/man2/TIOCSWINSZ.2const.html) documents foreground-group SIGWINCH delivery, but that signal was not separately asserted here. FD counts cover the test drivers over repeated cycles, not all possible failure paths or a long-running ASP.NET host.

## musl compatibility assessment

Source review indicates that the launch approach is feasible on musl, but the current prototype is not compatible unchanged. **No musl build or runtime test has been performed.** This assessment is separate from the glibc results above.

The inspected upstream musl [spawn declarations](https://git.musl-libc.org/cgit/musl/plain/include/spawn.h) and [spawn implementation](https://git.musl-libc.org/cgit/musl/plain/src/process/posix_spawn.c) provide `POSIX_SPAWN_SETSID` and perform session creation before file actions. They also provide `posix_spawn_file_actions_addchdir_np`. This supports retaining the sequence that creates a session, opens the slave without `O_NOCTTY`, and duplicates it onto standard output/error. Actual controlling-terminal and job-control behavior still needs testing on the chosen musl distribution/version. These upstream links are moving references; pin the tested version when adding support.

Required adaptations and validation:

- Replace the hardcoded `libc.so.6` import target with native-library resolution appropriate to each supported libc and validate it under both regular .NET and NativeAOT.
- Verify spawn-object sizes, alignment, signal-set representation, and constants against musl headers for each supported architecture. Do not infer ABI compatibility from matching function names or reuse the glibc size measurements without checking.
- Resolve descriptor inheritance: the inspected musl source does not provide `posix_spawn_file_actions_addclosefrom_np`, which the prototype uses. A replacement needs an explicit close-on-exec policy and handling of other inherited descriptors. Simply deleting the call or taking an unsynchronized parent-side FD snapshot is insufficient evidence that descriptors cannot leak during concurrent host activity. Retain a native helper as a fallback if a robust host-wide policy is impractical.
- Publish a separate `linux-musl-x64` artifact using a musl-compatible NativeAOT toolchain, preferably in the target Alpine build environment. The existing Ubuntu `linux-x64` executable is not the musl artifact. See the [.NET RID catalog](https://learn.microsoft.com/en-us/dotnet/core/rid-catalog) and [NativeAOT toolchain requirements](https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/cross-compile).
- Provision the configured shell and terminal environment explicitly, then rerun terminal semantics, resize, Ctrl+C, exit status, startup failure, job cleanup, and 50-cycle FD checks. Add an inherited-descriptor test and record the Alpine/musl version, architecture, SDK, and publish commands. Test any ARM64 target separately.

Recommendation: keep libc-specific bindings and launch details inside the PTY adapter. The source review suggests targeted interop changes should suffice; it does not establish musl support or remove the process-ownership and asynchronous I/O work described above.

## Commands and next step

While the temporary directory exists, rerun from it:

```sh
cc -Wall -Wextra -Werror -Wno-misleading-indentation -O2 pty-helper.c -lutil -o pty-helper
python3 test.py
cc abi.c -o abi
./abi
dotnet run --project managed/Spike.csproj
dotnet publish managed/Spike.csproj -c Release -r linux-x64 -o aot
./aot/Spike
```

Implement the isolated C# adapter next using this spawn sequence, retaining the existing first-slice acceptance criteria. Start with verified interop layouts, handle ownership, and a host-safe child reaping/cleanup design; then add cancellable I/O and real Linux regression tests. Keep the native helper as a fallback, rather than introducing it solely to obtain a controlling terminal. No third-party PTY package was adopted or comparatively evaluated in this spike.
