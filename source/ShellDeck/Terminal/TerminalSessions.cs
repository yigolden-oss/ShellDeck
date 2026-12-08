using System.Security.Cryptography;
using System.Threading.Channels;
using ShellDeck.Auth;
using ShellDeck.Pty;
namespace ShellDeck.Terminal;

internal sealed class TerminalSettings
{
    public bool TrafficShaping { get; set; }
    public bool NativeImageClipboard { get; set; }
    public int MaxSessions { get; set; } = 8;
    public int ReplayBytes { get; set; } = 1024 * 1024;
    public int ScrollbackLines { get; set; } = 1000;
    public void Validate()
    {
        if (NativeImageClipboard) Terminal.NativeImageClipboard.ValidateDependencies();
        if (MaxSessions is < 1 or > 32) throw new InvalidOperationException("MaxSessions must be between 1 and 32.");
        if (ReplayBytes is < 65536 or > 8388608) throw new InvalidOperationException("ReplayBytes must be between 64 KiB and 8 MiB.");
        if (ScrollbackLines is < 0 or > 10000) throw new InvalidOperationException("ScrollbackLines must be between 0 and 10000.");
    }
}
internal sealed record TerminalInfo(string Id, string Title, string State, bool Attached, DateTimeOffset CreatedAt,
    DateTimeOffset? LastConnectedAt, int Rows, int Cols, string DefaultTitle, bool IsTitleCustom, string Activity = "unknown");
internal sealed record RenameTerminal(string? Title);
internal sealed record CreateTerminal(int Rows, int Cols);

// Native output only takes this short lock, never a transport or authentication lock.
internal sealed class TerminalSession(int capacity, int rows, int cols, DateTimeOffset created, int scrollbackLines = 1000)
{
    public object Gate { get; } = new();
    public string Id { get; } = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));
    public string DefaultTitle = "";
    public string? CustomTitle;
    public string State = "starting";
    public IPty Pty = null!;
    public NativeImageClipboard? Clipboard;
    public SemaphoreSlim ImageUpload { get; } = new(1, 1);
    public Task Cleanup = Task.CompletedTask;
    public Task? StopTask;
    public TerminalAttachment? Attachment;
    public int Rows = rows, Cols = cols;
    public DateTimeOffset? LastConnectedAt;
    private readonly byte[] ring = new byte[capacity];
    private int next, count;
    private bool truncated;
    private readonly ServerTerminal screen = new(rows, cols, scrollbackLines);
    public TerminalInfo Info()
    {
        lock (Gate) return new(Id, CustomTitle ?? (screen.ApplicationTitle.Length > 0 ? screen.ApplicationTitle : DefaultTitle),
            State, Attachment is not null, created, LastConnectedAt, Rows, Cols, DefaultTitle, CustomTitle is not null, State == "running" ? screen.Activity : "unknown");
    }
    public void Capture(byte[] bytes)
    {
        lock (Gate)
        {
            screen.Feed(bytes);
            if (bytes.Length > ring.Length - count) truncated = true;
            ReadOnlySpan<byte> tail = bytes.AsSpan(Math.Max(0, bytes.Length - ring.Length));
            int first = Math.Min(tail.Length, ring.Length - next);
            tail[..first].CopyTo(ring.AsSpan(next));
            tail[first..].CopyTo(ring);
            next = (next + tail.Length) % ring.Length;
            count = Math.Min(ring.Length, count + tail.Length);
            Attachment?.Offer(bytes, screen.Activity);
        }
    }
    public TerminalAttachment Attach(DateTimeOffset now)
    {
        lock (Gate)
        {
            if (State != "running" || Attachment is not null) throw new TerminalBusyException();
            byte[] snapshot = new byte[count];
            int start = (next - count + ring.Length) % ring.Length;
            int first = Math.Min(count, ring.Length - start);
            ring.AsSpan(start, first).CopyTo(snapshot);
            ring.AsSpan(0, count - first).CopyTo(snapshot.AsSpan(first));
            LastConnectedAt = now;
            return Attachment = new(snapshot, truncated, Rows, Cols) { Screen = screen.Capture(), ScrollbackLines = scrollbackLines, TitleInfo = Info() };
        }
    }
    public void Resize(int rows, int cols)
    {
        // Caller holds Gate via Access; native output takes the same gate.
        Pty.Resize(rows, cols);
        screen.Resize(rows, cols);
        Rows = rows; Cols = cols;
    }
    public void DisposeScreen() { lock (Gate) screen.Dispose(); }
}
internal sealed class TerminalBusyException : Exception;
internal sealed class TerminalMissingException : Exception;
internal sealed record TerminalOutput(byte[] Bytes, string Activity);
internal sealed class TerminalAttachment(byte[] snapshot, bool truncated, int rows, int cols) : IDisposable
{
    private readonly object gate = new();
    private readonly Channel<TerminalOutput> output = Channel.CreateUnbounded<TerminalOutput>(new() { SingleReader = true, SingleWriter = false });
    private readonly SemaphoreSlim acknowledged = new(0, 1);
    private readonly CancellationTokenSource acknowledgmentTimeout = new();
    private int queued, outstanding;
    public byte[] Snapshot { get; } = snapshot;
    public Devolutions.Terminal.Core.TerminalRestorationSnapshot? Screen { get; init; }
    public int ScrollbackLines { get; init; } = 1000;
    public TerminalInfo? TitleInfo { get; init; }
    public bool Truncated { get; } = truncated;
    public int Rows { get; } = rows;
    public int Cols { get; } = cols;
    public bool ReplayComplete;
    public string Id { get; } = Guid.NewGuid().ToString("N");
    public TaskCompletionSource Finished { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    public CancellationTokenSource Cancel { get; } = new();
    public string? Error;
    public ChannelReader<TerminalOutput> Output => output.Reader;
    public void Offer(byte[] bytes, string activity)
    {
        lock (gate)
        {
            if (Cancel.IsCancellationRequested) return;
            if (queued + bytes.Length > 256 * 1024) { Abort("slow_client"); return; }
            queued += bytes.Length; output.Writer.TryWrite(new(bytes, activity));
        }
    }
    public void Release(int bytes) { lock (gate) queued -= bytes; }
    public void Complete(Exception? error = null) => output.Writer.TryComplete(error);
    public void Abort(string reason) { Error = reason; Cancel.Cancel(); }
    public void Ack(int bytes)
    {
        lock (gate)
        {
            if (bytes <= 0 || bytes > outstanding) throw TerminalProtocol.Invalid();
            outstanding -= bytes;
            acknowledgmentTimeout.CancelAfter(outstanding == 0 ? Timeout.InfiniteTimeSpan : TimeSpan.FromSeconds(5));
            if (acknowledged.CurrentCount == 0) acknowledged.Release();
        }
    }
    public async Task Credit(int bytes, CancellationToken cancellation)
    {
        while (true)
        {
            cancellation.ThrowIfCancellationRequested();
            lock (gate)
            {
                if (bytes == 0 ? outstanding == 0 : outstanding + bytes <= 65536)
                {
                    // New output must not extend the deadline for unacknowledged bytes.
                    if (outstanding == 0 && bytes > 0) acknowledgmentTimeout.CancelAfter(TimeSpan.FromSeconds(5));
                    outstanding += bytes;
                    return;
                }
            }
            await acknowledged.WaitAsync(cancellation);
        }
    }
    public async Task WaitForAcknowledgmentTimeout(CancellationToken cancellation)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation, acknowledgmentTimeout.Token);
        try { await Task.Delay(Timeout.Infinite, deadline.Token); }
        catch (OperationCanceledException) when (!cancellation.IsCancellationRequested && acknowledgmentTimeout.IsCancellationRequested) { }
    }
    public void Dispose() { acknowledgmentTimeout.Dispose(); Cancel.Dispose(); acknowledged.Dispose(); }
}

internal sealed class TerminalSessions : IHostedService
{
    private readonly TokenService tokens;
    private readonly IPtyFactory factory;
    private readonly TerminalSettings settings;
    private readonly TimeProvider clock;
    private readonly ILogger<TerminalSessions> logger;
    private readonly Dictionary<string, TerminalSession> sessions = new();
    private long nextTitle;
    private bool stopping;
    public TerminalSessions(TokenService tokens, IPtyFactory factory, TerminalSettings settings, TimeProvider clock, ILogger<TerminalSessions> logger)
    {
        this.tokens = tokens; this.factory = factory; this.settings = settings; this.clock = clock; this.logger = logger;
        tokens.Revoked += Revoke;
    }
    private void Revoke() { lock (tokens.SyncRoot) foreach (var session in sessions.Values) lock (session.Gate) session.Attachment?.Abort("logged_out"); }
    public void Authorize(string? cookie) { if (tokens.Validate(cookie) is null) throw new UnauthorizedAccessException(); }
    public TerminalInfo[] List() { lock (tokens.SyncRoot) return sessions.Values.Select(session => session.Info()).OrderBy(info => info.CreatedAt).ThenBy(info => info.Id, StringComparer.Ordinal).ToArray(); }
    public TerminalInfo Create(string? cookie, int rows, int cols)
    {
        LinuxPty.ValidateSize(rows, cols);
        lock (tokens.SyncRoot)
        {
            Authorize(cookie);
            if (stopping || sessions.Count >= settings.MaxSessions) throw new TerminalBusyException();
            var session = new TerminalSession(settings.ReplayBytes, rows, cols, clock.GetUtcNow(), settings.ScrollbackLines);
            session.DefaultTitle = $"Terminal {++nextTitle}";
            sessions.Add(session.Id, session);
            try
            {
                if (settings.NativeImageClipboard) session.Clipboard = new NativeImageClipboard();
                session.Clipboard?.MonitorText(() =>
                {
                    lock (session.Gate)
                    {
                        var target = session.Attachment;
                        if (session.State != "running" || target is null || !Volatile.Read(ref target.ReplayComplete)) return null;
                        return text =>
                        {
                            lock (session.Gate)
                                if (session.State == "running" && ReferenceEquals(session.Attachment, target))
                                    target.Offer(System.Text.Encoding.ASCII.GetBytes("\x1b]52;c;" + Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes(text)) + "\x07"), session.Info().Activity);
                        };
                    }
                });
                session.Pty = factory.Start(rows, cols, session.Capture, session.Clipboard?.Environment);
            }
            catch
            {
                sessions.Remove(session.Id); session.DisposeScreen();
                session.Clipboard?.DisposeAsync().AsTask().GetAwaiter().GetResult();
                throw;
            }
            session.State = "running";
            session.Cleanup = Observe(session);
            return session.Info();
        }
    }
    private async Task Observe(TerminalSession session)
    {
        // Ensure the cleanup task is installed before an already-exited PTY is observed.
        await Task.Yield();
        Exception? failure = null;
        bool cleaned = false;
        try { await session.Pty.Completion; cleaned = true; await session.Pty.Output.Completion; }
        catch (Exception error) { failure = error; }
        TerminalAttachment? attachment;
        lock (tokens.SyncRoot)
        lock (session.Gate)
        {
            session.State = cleaned ? "closing" : "failed";
            attachment = session.Attachment;
            attachment?.Complete(failure);
            if (!cleaned) logger.LogError("Terminal cleanup unconfirmed; capacity remains unavailable.");
        }
        // Keep final output subject to logout and retain capacity until the attachment finishes.
        // The endpoint enforces final-drain and close-handshake deadlines.
        if (attachment is not null) await attachment.Finished.Task;
        if (session.Clipboard is not null)
        {
            try { await session.Clipboard.DisposeAsync(); }
            catch
            {
                lock (session.Gate) session.State = "failed";
                logger.LogError("Terminal clipboard cleanup unconfirmed; capacity remains unavailable.");
                session.DisposeScreen();
                throw;
            }
        }
        session.DisposeScreen();
        lock (tokens.SyncRoot) if (cleaned && sessions.GetValueOrDefault(session.Id) == session) sessions.Remove(session.Id);
    }

    public (TerminalSession Session, TerminalAttachment Attachment) Attach(string? cookie, string id)
    {
        lock (tokens.SyncRoot)
        {
            Authorize(cookie);
            if (!sessions.TryGetValue(id, out var session)) throw new TerminalMissingException();
            return (session, session.Attach(clock.GetUtcNow()));
        }
    }
    public void Detach(TerminalSession session, TerminalAttachment attachment)
    {
        lock (session.Gate) if (session.Attachment == attachment) session.Attachment = null;
        attachment.Finished.TrySetResult();
        attachment.Dispose();
    }
    public T Access<T>(string? cookie, TerminalSession session, TerminalAttachment attachment, Func<IPty, T> action)
    {
        lock (tokens.SyncRoot)
        lock (session.Gate)
        {
            Authorize(cookie);
            if (sessions.GetValueOrDefault(session.Id) != session || session.Attachment != attachment || attachment.Cancel.IsCancellationRequested || session.State != "running")
                throw new OperationCanceledException();
            return action(session.Pty);
        }
    }
    public (TerminalSession Session, TerminalAttachment Attachment, NativeImageClipboard Clipboard, CancellationToken Cancellation) ClipboardAccess(string? cookie, string id, string attachmentId)
    {
        lock (tokens.SyncRoot)
        {
            Authorize(cookie);
            if (!sessions.TryGetValue(id, out var session)) throw new TerminalMissingException();
            lock (session.Gate)
            {
                var attachment = session.Attachment;
                if (session.State != "running" || attachment is null || attachment.Id != attachmentId
                    || attachment.Cancel.IsCancellationRequested || !Volatile.Read(ref attachment.ReplayComplete)) throw new TerminalBusyException();
                if (session.Clipboard is not { Available: true } clipboard) throw new IOException("Native clipboard unavailable.");
                return (session, attachment, clipboard, attachment.Cancel.Token);
            }
        }
    }
    public TerminalInfo Rename(string? cookie, string id, string? title)
    {
        if (title is not null && title.Any(char.IsControl)) throw new ArgumentException("Invalid terminal title.");
        title = title?.Trim();
        if (string.IsNullOrEmpty(title) || title.Length > 80 || title.Any(char.IsControl))
            throw new ArgumentException("Invalid terminal title.");
        lock (tokens.SyncRoot)
        {
            Authorize(cookie);
            if (!sessions.TryGetValue(id, out var session)) throw new TerminalMissingException();
            lock (session.Gate)
            {
                if (session.State != "running") throw new TerminalBusyException();
                session.CustomTitle = title;
                return session.Info();
            }
        }
    }
    public Task Delete(string? cookie, string id)
    {
        lock (tokens.SyncRoot)
        {
            Authorize(cookie);
            return sessions.TryGetValue(id, out var session) ? Stop(session) : Task.CompletedTask;
        }
    }
    private static Task Stop(TerminalSession session)
    {
        lock (session.Gate)
        {
            if (session.State == "failed") return Task.FromException(new IOException("Cleanup unconfirmed."));
            if (session.StopTask is not null) return session.StopTask;
            session.State = "closing";
            session.Attachment?.Abort("ended");
            return session.StopTask = Finish();
        }
        async Task Finish() { await session.Pty.StopAsync(); await session.Cleanup; }
    }
    public Task StartAsync(CancellationToken cancellationToken) => Task.CompletedTask;
    public async Task StopAsync(CancellationToken cancellationToken)
    {
        Task cleanup;
        lock (tokens.SyncRoot)
        {
            stopping = true; tokens.Revoked -= Revoke;
            cleanup = Task.WhenAll(sessions.Values.Select(Stop).ToArray());
        }
        try { await cleanup.WaitAsync(cancellationToken); }
        catch { logger.LogError("Terminal shutdown cleanup unconfirmed."); }
    }
}
