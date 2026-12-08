using System.Diagnostics;
using System.Text;
using ShellDeck.Pty;
using ShellDeck.Terminal;
using ShellDeck.Configuration;
namespace ShellDeck.UnitTests;

[Collection("Linux PTY")]
public sealed class PtyTests
{
    private static PtySettings Settings() => new() { WorkingDirectory = "/tmp" };
    private static async Task<string> Until(IPty pty, string marker)
    {
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(8));
        var bytes = new List<byte>();
        while (true)
        {
            bytes.AddRange(await pty.Output.ReadAsync(deadline.Token));
            string text = Encoding.UTF8.GetString(bytes.ToArray());
            if (text.Contains(marker, StringComparison.Ordinal)) return text;
        }
    }
    private static Task Send(IPty pty, string text) => pty.WriteAsync(Encoding.UTF8.GetBytes(text), TestContext.Current.CancellationToken);
    [Fact]
    public async Task RealTerminalSupportsResizeUnicodeSignalsAndFinalOutput()
    {
        await using var pty = new LinuxPty(Settings(), 24, 80);
        await Send(pty, "stty -echo; printf '\\nREADY\\n'\n"); await Until(pty, "\r\nREADY\r\n");
        await Send(pty, "tty; test -t 0 && test -t 1 && test -t 2 && echo TTY_OK; stty size; echo FIRST_DONE\n");
        string first = await Until(pty, "FIRST_DONE\r\n");
        Assert.Contains("/dev/pts/", first); Assert.Contains("TTY_OK", first); Assert.Contains("24 80", first);
        await Send(pty, "trap 'echo WINCH_OK' WINCH; echo TRAP_READY\n"); await Until(pty, "TRAP_READY\r\n");
        pty.Resize(40, 120);
        await Until(pty, "WINCH_OK\r\n");
        await Send(pty, "stty size; printf '\\033[31m雪é\\033[0m\\n'; echo SECOND_DONE\n");
        string second = await Until(pty, "SECOND_DONE\r\n");
        Assert.Contains("40 120", second); Assert.Contains("\x1b[31m雪é\x1b[0m", second);
        await Send(pty, "echo SLEEP_READY; sleep 30\n"); await Until(pty, "SLEEP_READY\r\n");
        await Task.Delay(100, TestContext.Current.CancellationToken);
        await pty.WriteAsync([3], TestContext.Current.CancellationToken); await Send(pty, "echo INT_OK\n"); await Until(pty, "INT_OK\r\n");
        await Send(pty, "printf 'FINAL_MARKER\\n'; exit 7\n");
        await Until(pty, "FINAL_MARKER\r\n");
        Assert.Equal(new PtyExit(7, null), await pty.Exit.WaitAsync(TimeSpan.FromSeconds(8), TestContext.Current.CancellationToken));
        await pty.Completion.WaitAsync(TimeSpan.FromSeconds(8), TestContext.Current.CancellationToken);
        Assert.False(Directory.Exists($"/proc/{pty.ProcessId}"));
    }
    [Fact]
    public async Task CleanupKillsForegroundBackgroundAndStoppedJobsWithoutReapingOtherChildren()
    {
        using var unrelated = Process.Start(new ProcessStartInfo("/bin/sh") { ArgumentList = { "-c", "sleep 1; exit 23" } })!;
        await using var pty = new LinuxPty(Settings(), 24, 80);
        await Send(pty, "stty -echo; echo READY\n"); await Until(pty, "READY\r\n");
        await Send(pty, "bash -c 'trap \"\" HUP TERM; echo BG_READY; while :; do sleep 1; done' &\n"); await Until(pty, "BG_READY\r\n");
        await Send(pty, "sleep 60 & kill -STOP $!; echo STOP_READY\n"); await Until(pty, "STOP_READY\r\n");
        await Send(pty, "bash -c 'trap \"\" HUP TERM; echo FG_READY; while :; do sleep 1; done'\n"); await Until(pty, "FG_READY\r\n");
        await Task.WhenAll(pty.StopAsync(), pty.StopAsync()).WaitAsync(TimeSpan.FromSeconds(8), TestContext.Current.CancellationToken);
        await unrelated.WaitForExitAsync(TestContext.Current.CancellationToken);
        Assert.Equal(23, unrelated.ExitCode);
        Assert.False(Directory.Exists($"/proc/{pty.ProcessId}"));
    }
    [Fact]
    public async Task RepeatedCyclesAndFailedSpawnDoNotLeakDescriptors()
    {
        // Warm runtime facilities and thread infrastructure before measuring.
        await Cycle();
        var invalid = Settings(); invalid.Executable = "/etc/passwd";
        Assert.ThrowsAny<Exception>(() => new LinuxPty(invalid, 24, 80));
        int before = Directory.GetFiles("/proc/self/fd").Length;
        for (int i = 0; i < 50; i++) await Cycle();
        for (int i = 0; i < 10; i++) Assert.ThrowsAny<Exception>(() => new LinuxPty(invalid, 24, 80));
        int after = Directory.GetFiles("/proc/self/fd").Length;
        Assert.Equal(before, after);
    }
    private static async Task Cycle()
    {
        await using var pty = new LinuxPty(Settings(), 24, 80);
        await Send(pty, "exit 0\n");
        await pty.Completion.WaitAsync(TimeSpan.FromSeconds(8), TestContext.Current.CancellationToken);
        Assert.Equal(0, (await pty.Exit).ExitCode);
    }
    [Fact]
    public async Task ShellDoesNotInheritHostSecretsOrOpenDescriptors()
    {
        string path = Path.GetTempFileName();
        string? previous = Environment.GetEnvironmentVariable("SHELLDECK_TEST_SECRET");
        Environment.SetEnvironmentVariable("SHELLDECK_TEST_SECRET", "must-not-inherit");
        try
        {
            using var descriptor = new OwnedFd(Native.open(path, 2)); // Deliberately lacks CLOEXEC.
            Assert.False(descriptor.IsInvalid);
            await using var pty = new LinuxPty(Settings(), 24, 80);
            await Send(pty, "stty -echo; echo READY\n"); await Until(pty, "READY\r\n");
            await Send(pty, "printenv SHELLDECK_TEST_SECRET; ls -l /proc/$$/fd; echo ENV_DONE\n");
            string output = await Until(pty, "ENV_DONE\r\n");
            Assert.DoesNotContain("must-not-inherit", output); Assert.DoesNotContain(path, output);
        }
        finally { Environment.SetEnvironmentVariable("SHELLDECK_TEST_SECRET", previous); File.Delete(path); }
    }
    [Fact]
    public async Task OutputFloodIsBoundedAndCleansUp()
    {
        await using var pty = new LinuxPty(Settings(), 24, 80);
        await Send(pty, "yes output\n");
        await pty.Completion.WaitAsync(TimeSpan.FromSeconds(8), TestContext.Current.CancellationToken);
        int bytes = 0;
        while (pty.Output.TryRead(out var chunk)) bytes += chunk.Length;
        Assert.True(bytes <= 15 * 16384);
        await Assert.ThrowsAnyAsync<Exception>(() => pty.Output.Completion);
        Assert.False(Directory.Exists($"/proc/{pty.ProcessId}"));
    }
    [Fact]
    public async Task CancellationDrainsPendingInputWithoutStoppingPty()
    {
        await using var pty = new LinuxPty(Settings(), 24, 80);
        await Send(pty, "stty -echo -icanon; echo INPUT_READY; sleep 60\n");
        await Until(pty, "INPUT_READY\r\n");
        using var cancellation = new CancellationTokenSource(TimeSpan.FromMilliseconds(200));
        await Assert.ThrowsAnyAsync<OperationCanceledException>(async () =>
        { for (int i = 0; i < 64; i++) await pty.WriteAsync(new byte[16384], cancellation.Token); });
        Assert.False(pty.Completion.IsCompleted);
        await pty.StopAsync();
    }
    [Fact]
    public async Task DetachedFloodUsesBoundedReplayAndKeepsShellAlive()
    {
        var session = new TerminalSession(65536, 24, 80, DateTimeOffset.UtcNow) { State = "running" };
        await using var pty = new LinuxPty(Settings(), 24, 80, session.Capture);
        await Send(pty, "yes detached-output\n");
        await Task.Delay(1500, TestContext.Current.CancellationToken);
        Assert.False(pty.Completion.IsCompleted);
        using var attachment = session.Attach(DateTimeOffset.UtcNow);
        Assert.Equal(65536, attachment.Snapshot.Length); Assert.True(attachment.Truncated);
        // Even a non-reading attachment must not terminate the PTY.
        using var overflowDeadline = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        overflowDeadline.CancelAfter(TimeSpan.FromSeconds(5));
        while (!attachment.Cancel.IsCancellationRequested) await Task.Delay(10, overflowDeadline.Token);
        Assert.True(attachment.Cancel.IsCancellationRequested); Assert.False(pty.Completion.IsCompleted);
        await pty.StopAsync();
        Assert.False(Directory.Exists($"/proc/{pty.ProcessId}"));
    }
    [Theory]
    [InlineData("{\"type\":\"resize\",\"cols\":80,\"rows\":24,\"extra\":1}")]
    [InlineData("{\"type\":\"start\",\"cols\":0,\"rows\":24}")]
    [InlineData("{\"type\":\"start\",\"cols\":80,\"rows\":24,\"rows\":25}")]
    [InlineData("[]")]
    public void InvalidControlsAreRejected(string json) => Assert.Throws<TerminalFailure>(() => TerminalProtocol.Parse(Encoding.UTF8.GetBytes(json)));
    [Theory]
    [InlineData("http://0.0.0.0:5128")]
    [InlineData("http://*:5128")]
    [InlineData("http://127.0.0.1:5128;http://[::]:5129")]
    public void PublicListenersAreRejected(string urls) => Assert.Throws<InvalidOperationException>(() => RuntimeGuard.ValidateUrls(urls));
}
[CollectionDefinition("Linux PTY", DisableParallelization = true)]
public sealed class LinuxPtyCollection { }
