using System.Runtime.InteropServices;
namespace ShellDeck.Pty;

internal sealed class PtySettings
{
    public bool ShellIntegration { get; set; } = true;
    public string? Executable { get; set; }
    public string[]? Arguments { get; set; }
    public string? WorkingDirectory { get; set; }
    internal string EffectiveExecutable => string.IsNullOrEmpty(Executable) ? "/bin/bash" : Executable;
    internal string[] EffectiveArguments => Arguments is null or { Length: 0 } ? (Path.GetFileName(EffectiveExecutable) == "bash" ? ["--noprofile", "--norc", "-i"] : ["-i"]) : Arguments;
    internal string EffectiveWorkingDirectory => string.IsNullOrEmpty(WorkingDirectory)
        ? Environment.GetFolderPath(Environment.SpecialFolder.UserProfile) : WorkingDirectory;
    public void Validate()
    {
        if (!OperatingSystem.IsLinux() || RuntimeInformation.ProcessArchitecture != Architecture.X64)
            throw new InvalidOperationException("Terminal support requires Linux x64 with glibc.");
        try
        {
            if (Marshal.PtrToStringUTF8(Native.gnu_get_libc_version()) is not { } version || new Version(version) < new Version(2, 34))
                throw new InvalidOperationException("Terminal support requires glibc 2.34 or newer.");
        }
        catch (DllNotFoundException) { throw new InvalidOperationException("Terminal support requires glibc."); }
        int capabilityFd = Native.syscall(434, Environment.ProcessId, 0);
        if (capabilityFd < 0) throw new InvalidOperationException("Terminal support requires usable Linux pidfds.");
        using (var handle = new OwnedFd(capabilityFd))
            if (Native.signal_pidfd(424, capabilityFd, 0, 0, 0) < 0)
                throw new InvalidOperationException("Terminal support requires pidfd signaling.");
        if (Native.geteuid() == 0) throw new InvalidOperationException("ShellDeck must run as a non-root user.");
        if (!Path.IsPathFullyQualified(EffectiveExecutable) || !File.Exists(EffectiveExecutable) || !Directory.Exists(EffectiveWorkingDirectory)
            || EffectiveArguments.Any(a => a is null || a.Contains('\0')))
            throw new InvalidOperationException("Configure an absolute shell executable, arguments and existing working directory.");
    }
}

internal sealed class PtyOutputOverloadException() : IOException("PTY output queue is full.");

internal readonly record struct PtyExit(int? ExitCode, int? Signal);
internal interface IPty : IAsyncDisposable
{
    System.Threading.Channels.ChannelReader<byte[]> Output { get; }
    Task<PtyExit> Exit { get; }
    Task Completion { get; }
    Task WriteAsync(byte[] bytes, CancellationToken cancellation = default);
    void Resize(int rows, int cols);
    Task StopAsync();
}
internal interface IPtyFactory { IPty Start(int rows, int cols, Action<byte[]> output, IReadOnlyDictionary<string, string>? environment = null); }
internal sealed class LinuxPtyFactory(PtySettings settings) : IPtyFactory
{
    public IPty Start(int rows, int cols, Action<byte[]> output, IReadOnlyDictionary<string, string>? environment = null) => new LinuxPty(settings, rows, cols, output, environment);
}
