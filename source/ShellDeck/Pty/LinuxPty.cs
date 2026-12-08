using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading.Channels;
namespace ShellDeck.Pty;

internal sealed class LinuxPty : IPty
{
    private readonly object gate = new();
    // Fifteen queued chunks plus one sender-owned chunk = at most 256 KiB.
    private readonly Channel<byte[]> output = Channel.CreateBounded<byte[]>(new BoundedChannelOptions(15)
        { SingleWriter = true, SingleReader = true, FullMode = BoundedChannelFullMode.Wait });
    private readonly TaskCompletionSource<PtyExit> exit = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource completion = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly OwnedFd master, wake;
    private readonly int pid;
    private readonly Queue<Input> inputs = new();
    private (int Rows, int Cols)? resize;
    private bool stopping, closed;
    private sealed record Input(byte[] Bytes, TaskCompletionSource Done, long Started, CancellationToken Cancellation);
    public ChannelReader<byte[]> Output => output.Reader;
    public Task<PtyExit> Exit => exit.Task;
    public Task Completion => completion.Task;
    internal int ProcessId => pid;

    private readonly Action<byte[]>? outputSink;
    public LinuxPty(PtySettings settings, int rows, int cols, Action<byte[]>? outputSink = null, IReadOnlyDictionary<string, string>? environment = null)
    {
        this.outputSink = outputSink;
        ValidateSize(rows, cols);
        settings.Validate();
        // Reaping remains targeted: this never waits for unrelated children.
        PtySpawn.Sys(Native.prctl(36, 1, 0, 0, 0));
        int eventFd = Native.eventfd(0, 0x800 | 0x80000);
        PtySpawn.Sys(eventFd); wake = new OwnedFd(eventFd);
        try { (master, pid) = PtySpawn.Start(settings, rows, cols, environment); }
        catch { wake.Dispose(); throw; }
        new Thread(Run) { IsBackground = true, Name = "ShellDeck PTY" }.Start();
    }
    internal static void ValidateSize(int rows, int cols)
    {
        if (rows is < 1 or > 200 || cols is < 2 or > 500) throw new ArgumentOutOfRangeException(nameof(rows));
    }
    public Task WriteAsync(byte[] bytes, CancellationToken cancellation = default)
    {
        cancellation.ThrowIfCancellationRequested();
        if (bytes.Length > 16384) throw new ArgumentOutOfRangeException(nameof(bytes));
        lock (gate)
        {
            if (stopping || closed) throw new IOException("PTY is stopping.");
            if (inputs.Count >= 2) throw new IOException("PTY input queue is full.");
            var done = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            inputs.Enqueue(new(bytes, done, Stopwatch.GetTimestamp(), cancellation)); Wake(); return done.Task;
        }
    }
    public void Resize(int rows, int cols)
    {
        ValidateSize(rows, cols);
        lock (gate) { if (!stopping && !closed) { resize = (rows, cols); Wake(); } }
    }
    public Task StopAsync()
    {
        lock (gate) { if (!closed) { stopping = true; Wake(); } }
        return completion.Task;
    }
    public ValueTask DisposeAsync() => new(StopAsync());
    private unsafe void Wake()
    {
        ulong value = 1;
        Native.write(wake.Fd, (byte*)&value, 8); // EAGAIN means a wakeup is already pending.
    }
    private unsafe PtyExit? ObserveExit()
    {
        byte* info = stackalloc byte[128]; new Span<byte>(info, 128).Clear();
        int result = Native.waitid(1, pid, info, 4 | 1 | 0x1000000); // WEXITED | WNOHANG | WNOWAIT
        if (result < 0)
        {
            if (Marshal.GetLastPInvokeError() == 4) return null;
            throw new Win32Exception(Marshal.GetLastPInvokeError());
        }
        if (*(int*)(info + 16) == 0) return null;
        int code = *(int*)(info + 8), status = *(int*)(info + 24);
        return code == 1 ? new(status, null) : new(null, status);
    }
    private sealed record Member(int Pid, int Parent, int Group, int Session, ulong Start, char State);
    private static Member? ReadMember(int id)
    {
        try
        {
            string text = File.ReadAllText($"/proc/{id}/stat");
            string[] fields = text[(text.LastIndexOf(')') + 2)..].Split(' ');
            return new(id, int.Parse(fields[1]), int.Parse(fields[2]), int.Parse(fields[3]), ulong.Parse(fields[19]), fields[0][0]);
        }
        catch (IOException) { return null; } // Process disappeared during the scan.
    }
    private List<Member> Members()
    {
        List<Member> result = [];
        foreach (string directory in Directory.EnumerateDirectories("/proc"))
            if (int.TryParse(Path.GetFileName(directory), out int id) && ReadMember(id) is { } member && member.Session == pid)
                result.Add(member);
        return result;
    }
    private static void Signal(Member member, int signal)
    {
        int fd = Native.syscall(434, member.Pid, 0); // pidfd_open
        if (fd < 0)
        {
            if (Marshal.GetLastPInvokeError() == 3) return;
            throw new Win32Exception(Marshal.GetLastPInvokeError());
        }
        using var handle = new OwnedFd(fd);
        if (ReadMember(member.Pid) is not { } current || current.Start != member.Start || current.Session != member.Session) return;
        if (Native.signal_pidfd(424, fd, signal, 0, 0) < 0 && Marshal.GetLastPInvokeError() != 3)
            throw new Win32Exception(Marshal.GetLastPInvokeError());
    }
    private unsafe void Run()
    {
        Exception? failure = null;
        Stopwatch? cleanup = null;
        bool exited = false, eof = false, cleaned = false;
        int inputOffset = 0, emptyScans = 0;
        HashSet<(int, ulong)> signaled = [];
        byte* buffer = stackalloc byte[16384];
        Native.PollFd* polls = stackalloc Native.PollFd[2];
        try
        {
            while (true)
            {
                try
                {
                    if (!exited && ObserveExit() is { } status) { exited = true; exit.TrySetResult(status); lock (gate) stopping = true; }
                    bool stop;
                    Input? input;
                    (int Rows, int Cols)? size;
                    lock (gate) { stop = stopping; input = inputs.TryPeek(out var item) ? item : null; size = resize; resize = null; }
                    if (input is not null && input.Cancellation.IsCancellationRequested)
                    {
                        lock (gate) inputs.Dequeue();
                        input.Done.TrySetCanceled(input.Cancellation); input = null; inputOffset = 0;
                    }
                    if (stop) cleanup ??= Stopwatch.StartNew();
                    if (cleanup is null)
                    {
                        if (size is { } dimensions)
                        {
                            var win = new Native.WinSize { Row = (ushort)dimensions.Rows, Col = (ushort)dimensions.Cols };
                            PtySpawn.Sys(Native.ioctl(master.Fd, 0x5414, ref win));
                        }
                        if (input is not null)
                        {
                            if (Stopwatch.GetElapsedTime(input.Started) > TimeSpan.FromSeconds(5)) throw new IOException("PTY input stalled.");
                            fixed (byte* bytes = input.Bytes)
                            {
                                nint n = Native.write(master.Fd, bytes + inputOffset, (nuint)(input.Bytes.Length - inputOffset));
                                if (n >= 0) inputOffset += (int)n;
                                else if (Marshal.GetLastPInvokeError() is not (4 or 11)) throw new IOException("PTY write failed.");
                            }
                            if (inputOffset == input.Bytes.Length)
                            { lock (gate) inputs.Dequeue(); input.Done.TrySetResult(); inputOffset = 0; }
                        }
                    }
                    if (!eof)
                    {
                        // Limit work per iteration so output floods cannot starve exit/cleanup checks.
                        for (int reads = 0; reads < 16; reads++)
                        {
                            nint n = Native.read(master.Fd, buffer, 16384);
                            if (n > 0)
                            {
                                if (failure is null)
                                {
                                    var bytes = new ReadOnlySpan<byte>(buffer, (int)n).ToArray();
                                    if (outputSink is not null) outputSink(bytes);
                                    else if (!output.Writer.TryWrite(bytes)) throw new PtyOutputOverloadException();
                                }
                            }
                            else if (n == 0 || Marshal.GetLastPInvokeError() == 5) { eof = true; break; }
                            else if (Marshal.GetLastPInvokeError() is 4 or 11) break;
                            else throw new IOException("PTY read failed.");
                        }
                    }
                    if (cleanup is not null)
                    {
                        var members = Members();
                        foreach (var member in members)
                        {
                            if (member.State != 'Z')
                            {
                                if (cleanup.Elapsed >= TimeSpan.FromSeconds(2)) Signal(member, 9);
                                else if (signaled.Add((member.Pid, member.Start))) { Signal(member, 15); Signal(member, 18); }
                            }
                            else if (member.Pid != pid && member.Parent == Environment.ProcessId)
                            {
                                int reaped = Native.waitpid(member.Pid, out _, 1);
                                if (reaped < 0 && Marshal.GetLastPInvokeError() is not (4 or 10)) throw new IOException("Child reaping failed.");
                            }
                        }
                        emptyScans = members.All(m => m.Pid == pid) ? emptyScans + 1 : 0;
                        if (exited && emptyScans >= 2 && eof)
                        {
                            int reaped = Native.waitpid(pid, out _, 1);
                            if (reaped != pid) throw new IOException("Shell reaping failed.");
                            cleaned = true; break;
                        }
                        if (cleanup.Elapsed >= TimeSpan.FromSeconds(5)) throw new TimeoutException("PTY cleanup could not be confirmed.");
                    }
                    polls[0] = new() { Fd = eof ? -1 : master.Fd, Events = (short)(1 | (input is not null && cleanup is null ? 4 : 0)) };
                    polls[1] = new() { Fd = wake.Fd, Events = 1 };
                    int polled = Native.poll(polls, 2, 50);
                    if (polled < 0 && Marshal.GetLastPInvokeError() != 4) throw new IOException("PTY poll failed.");
                    if ((polls[1].Returned & 1) != 0) { ulong value; Native.read(wake.Fd, (byte*)&value, 8); }
                }
                catch (Exception error)
                {
                    failure ??= error;
                    lock (gate) stopping = true;
                    cleanup ??= Stopwatch.StartNew();
                    if (cleanup.Elapsed >= TimeSpan.FromSeconds(5)) throw;
                    Native.poll(null, 0, 50);
                }
            }
        }
        catch (Exception error) { failure = error; }
        finally
        {
            lock (gate)
            {
                closed = true;
                while (inputs.TryDequeue(out var input)) input.Done.TrySetException(failure ?? new IOException("PTY ended."));
                master.Dispose(); wake.Dispose();
            }
            exit.TrySetException(failure ?? new IOException("PTY exit status unavailable."));
            output.Writer.TryComplete(failure);
            if (!cleaned) completion.TrySetException(failure ?? new IOException("PTY cleanup failed."));
            else completion.TrySetResult();
        }
    }
}
