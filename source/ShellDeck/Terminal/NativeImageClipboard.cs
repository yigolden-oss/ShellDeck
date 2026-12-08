using System.Buffers.Binary;
using System.Diagnostics;
using System.Security.Cryptography;
namespace ShellDeck.Terminal;

// A terminal owns its display and selection owner independently of browser attachments.
internal sealed class NativeImageClipboard : IAsyncDisposable
{
    public const int MaxBytes = 10 * 1024 * 1024;
    public const int MaxPixels = 16_000_000;
    private readonly string directory, authority, xclip;
    private readonly Process display;
    private readonly SemaphoreSlim gate = new(1, 1);
    private readonly CancellationTokenSource lifetime = new();
    private Process? owner;
    private bool disposed;
    private Task monitor = Task.CompletedTask;
    private byte[] authentication = [];
    public void MonitorText(Func<Action<string>?> capture) => monitor = NativeTextClipboard.Watch(this, authentication, capture, lifetime.Token);
    public string Display { get; }
    internal int ProcessId => display.Id;
    public bool Available => !lifetime.IsCancellationRequested && !display.HasExited;
    public IReadOnlyDictionary<string, string> Environment => new Dictionary<string, string>
        { ["DISPLAY"] = Display, ["XAUTHORITY"] = authority };

    public static string Executable(string name)
    {
        if (!OperatingSystem.IsLinux()) throw new PlatformNotSupportedException("Native image clipboard requires Linux.");
        foreach (var path in (System.Environment.GetEnvironmentVariable("PATH") ?? "/usr/local/bin:/usr/bin:/bin").Split(':'))
        {
            if (!Path.IsPathFullyQualified(path)) continue;
            string file = Path.Combine(path, name);
            if (File.Exists(file) && (File.GetUnixFileMode(file) & (UnixFileMode.UserExecute | UnixFileMode.GroupExecute | UnixFileMode.OtherExecute)) != 0) return file;
        }
        throw new InvalidOperationException($"Native image clipboard requires {name} on PATH.");
    }
    public static void ValidateDependencies()
    {
        Executable("Xvfb"); Executable("xclip");
        foreach (string library in new[] { "libX11.so.6", "libXfixes.so.3" })
        {
            nint handle = System.Runtime.InteropServices.NativeLibrary.Load(library);
            System.Runtime.InteropServices.NativeLibrary.Free(handle);
        }
    }

    public NativeImageClipboard()
    {
        if (!OperatingSystem.IsLinux()) throw new PlatformNotSupportedException("Native image clipboard requires Linux.");
        xclip = Executable("xclip");
        directory = Path.Combine(Path.GetTempPath(), "shelldeck-clipboard-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(directory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        authority = Path.Combine(directory, "Xauthority");
        byte[] cookie = RandomNumberGenerator.GetBytes(16);
        authentication = cookie;
        Process? server = null;
        try
        {
            WriteAuthority("", cookie);
            server = Start(Executable("Xvfb"), ["-screen", "0", "1x1x24", "-nolisten", "tcp", "-auth", authority, "-displayfd", "1"]);
            string? number = server.StandardOutput.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(5)).GetAwaiter().GetResult();
            if (!int.TryParse(number, out int value) || value < 0 || server.HasExited) throw new IOException("Private clipboard display failed to start.");
            Display = ":" + value;
            WriteAuthority(value.ToString(System.Globalization.CultureInfo.InvariantCulture), cookie);
            display = server;
        }
        catch
        {
            try { if (server is not null) Stop(server); }
            finally
            {
                try { Directory.Delete(directory, true); }
                finally { lifetime.Dispose(); gate.Dispose(); }
            }
            throw;
        }
    }
    private void WriteAuthority(string number, byte[] cookie)
    {
        if (!OperatingSystem.IsLinux()) throw new PlatformNotSupportedException();
        // FamilyWild avoids a hostname dependency. The random cookie is unique to this display.
        using var stream = new FileStream(authority, FileMode.Create, FileAccess.Write, FileShare.Read);
        File.SetUnixFileMode(authority, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        void Field(byte[] bytes)
        {
            Span<byte> length = stackalloc byte[2];
            BinaryPrimitives.WriteUInt16BigEndian(length, checked((ushort)bytes.Length));
            stream.Write(length); stream.Write(bytes);
        }
        stream.Write([0xff, 0xff]);
        Field([]); Field(System.Text.Encoding.ASCII.GetBytes(number));
        Field("MIT-MAGIC-COOKIE-1"u8.ToArray()); Field(cookie);
    }
    private Process Start(string executable, string[] arguments)
    {
        var info = new ProcessStartInfo(executable) { RedirectStandardInput = true, RedirectStandardOutput = true,
            RedirectStandardError = true, UseShellExecute = false };
        info.Environment.Clear();
        info.Environment["PATH"] = "/usr/local/bin:/usr/bin:/bin";
        info.Environment["LANG"] = "C.UTF-8";
        info.Environment["XAUTHORITY"] = authority;
        if (Display is not null) info.Environment["DISPLAY"] = Display;
        foreach (string argument in arguments) info.ArgumentList.Add(argument);
        Process process;
        try { process = Process.Start(info) ?? throw new IOException("Clipboard process failed to start."); }
        catch (System.ComponentModel.Win32Exception error) { throw new IOException("Clipboard process failed to start.", error); }
        // Do not retain helper diagnostics, which could contain clipboard data. Drain bounded chunks.
        _ = Drain(process.StandardError);
        return process;
    }
    private static async Task Drain(StreamReader reader)
    {
        try { char[] buffer = new char[1024]; while (await reader.ReadAsync(buffer) != 0) { } }
        catch (Exception error) when (error is IOException or ObjectDisposedException) { }
    }
    private static void Stop(Process process)
    {
        try
        {
            if (!process.HasExited)
            {
                // SIGTERM lets Xvfb remove its Unix socket and display lock before exit.
                int fd = Pty.Native.syscall(434, process.Id, 0);
                if (fd >= 0)
                {
                    using var handle = new Pty.OwnedFd(fd);
                    Pty.Native.signal_pidfd(424, fd, 15, 0, 0);
                }
                if (!process.WaitForExit(1000)) process.Kill(entireProcessTree: true);
            }
            if (!process.WaitForExit(2000)) throw new IOException("Clipboard process cleanup could not be confirmed.");
        }
        catch (Exception error) when (error is System.ComponentModel.Win32Exception or InvalidOperationException)
        { throw new IOException("Clipboard process cleanup failed.", error); }
        finally { process.Dispose(); }
    }
    public static bool ValidPng(ReadOnlySpan<byte> bytes)
    {
        if (bytes.Length is < 33 or > MaxBytes || !bytes[..8].SequenceEqual(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 })
            || BinaryPrimitives.ReadUInt32BigEndian(bytes[8..]) != 13 || !bytes.Slice(12, 4).SequenceEqual("IHDR"u8)) return false;
        uint width = BinaryPrimitives.ReadUInt32BigEndian(bytes[16..]), height = BinaryPrimitives.ReadUInt32BigEndian(bytes[20..]);
        return width is > 0 and <= 8192 && height is > 0 and <= 8192 && (ulong)width * height <= MaxPixels;
    }
    public async Task Publish(byte[] png, Func<bool> valid, CancellationToken cancellation)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation, lifetime.Token);
        deadline.CancelAfter(TimeSpan.FromSeconds(5));
        if (!await gate.WaitAsync(0, deadline.Token)) throw new TerminalBusyException();
        Process? next = null;
        try
        {
            if (!Available) throw new IOException("Private clipboard display is unavailable.");
            if (!valid()) throw new TerminalBusyException();
            // Retire the old selection before probing, so identical images cannot satisfy
            // the readiness check through the previous owner.
            var previous = owner; owner = null;
            if (previous is not null) Stop(previous);
            deadline.Token.ThrowIfCancellationRequested();
            if (!valid()) throw new TerminalBusyException();
            next = Start(xclip, ["-selection", "clipboard", "-target", "image/png", "-in", "-quiet", "-loops", "0"]);
            await next.StandardInput.BaseStream.WriteAsync(png, deadline.Token);
            next.StandardInput.Close();
            _ = Drain(next.StandardOutput);
            // Selection ownership is asynchronous. Read back the bounded bytes to verify readiness.
            while (true)
            {
                deadline.Token.ThrowIfCancellationRequested();
                if (!valid()) throw new TerminalBusyException();
                if (next.HasExited || !Available) throw new IOException("Clipboard owner failed.");
                using var reader = Start(xclip, ["-selection", "clipboard", "-target", "image/png", "-out"]);
                try
                {
                    byte[] result = new byte[png.Length + 1]; int count = 0;
                    while (count < result.Length)
                    {
                        int read = await reader.StandardOutput.BaseStream.ReadAsync(result.AsMemory(count), deadline.Token);
                        if (read == 0) break;
                        count += read;
                    }
                    await reader.WaitForExitAsync(deadline.Token);
                    if (reader.ExitCode == 0 && count == png.Length && result.AsSpan(0, count).SequenceEqual(png)) break;
                }
                finally { Stop(reader); }
                await Task.Delay(25, deadline.Token);
            }
            if (!valid()) throw new TerminalBusyException();
            owner = next; next = null;
        }
        finally
        {
            try { if (next is not null) Stop(next); }
            finally { gate.Release(); }
        }
    }
    public async ValueTask DisposeAsync()
    {
        await lifetime.CancelAsync();
        try { await monitor; } catch (OperationCanceledException) { }
        await gate.WaitAsync();
        try
        {
            if (disposed) return;
            disposed = true;
            Exception? failure = null;
            void Cleanup(Action action)
            {
                try { action(); }
                catch (Exception error) when (error is IOException or System.ComponentModel.Win32Exception or InvalidOperationException or UnauthorizedAccessException) { failure ??= error; }
            }
            if (owner is not null) Cleanup(() => Stop(owner));
            Cleanup(() => Stop(display));
            Cleanup(() => Directory.Delete(directory, true));
            if (failure is not null) throw new IOException("Clipboard cleanup could not be confirmed.", failure);
        }
        finally { gate.Release(); }
    }
}
