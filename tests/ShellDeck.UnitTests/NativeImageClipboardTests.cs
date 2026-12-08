using System.Buffers.Binary;
using System.Diagnostics;
using ShellDeck.Terminal;
namespace ShellDeck.UnitTests;

public sealed class NativeImageClipboardTests
{
    internal static readonly byte[] Png = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAIAAADZSiLoAAAAEElEQVR4nGP4z8AAQQxYWACPjgj4kWPEuQAAAABJRU5ErkJggg==");
    public static bool NativeAvailable
    {
        get { try { NativeImageClipboard.ValidateDependencies(); return true; } catch { return false; } }
    }
    [Fact]
    public void PngLimitsRejectBadHeadersAndExcessiveDimensions()
    {
        Assert.True(NativeImageClipboard.ValidPng(Png));
        Assert.False(NativeImageClipboard.ValidPng([]));
        Assert.False(NativeImageClipboard.ValidPng(Png[..32]));
        byte[] invalid = (byte[])Png.Clone(); invalid[0] = 0;
        Assert.False(NativeImageClipboard.ValidPng(invalid));
        foreach (var size in new[] { (0u, 1u), (8193u, 1u), (1u, 8193u), (5000u, 5000u) })
        {
            invalid = (byte[])Png.Clone();
            BinaryPrimitives.WriteUInt32BigEndian(invalid.AsSpan(16), size.Item1);
            BinaryPrimitives.WriteUInt32BigEndian(invalid.AsSpan(20), size.Item2);
            Assert.False(NativeImageClipboard.ValidPng(invalid));
        }
        Assert.False(NativeImageClipboard.ValidPng(new byte[NativeImageClipboard.MaxBytes + 1]));
    }
    [Fact(Skip = "Requires Xvfb and xclip on PATH.", SkipUnless = nameof(NativeAvailable))]
    public async Task PrivateSelectionsReplaceIndependentlyAndCleanUp()
    {
        var first = new NativeImageClipboard();
        await using var second = new NativeImageClipboard();
        string auth = first.Environment["XAUTHORITY"];
        string display = first.Display;
        try
        {
            Assert.NotEqual(first.Display, second.Display);
            await first.Publish(Png, () => true, TestContext.Current.CancellationToken);
            Assert.Equal(Png, await Read(first));
            byte[] another = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAIAAADZSiLoAAAAD0lEQVR4nGNg+M8ARVhYAIaXCPjDmz7KAAAAAElFTkSuQmCC");
            await second.Publish(another, () => true, TestContext.Current.CancellationToken);
            Assert.Equal(Png, await Read(first));
            Assert.Equal(another, await Read(second));
            await first.Publish(another, () => true, TestContext.Current.CancellationToken);
            Assert.Equal(another, await Read(first));
            await Assert.ThrowsAsync<TerminalBusyException>(() => first.Publish(Png, () => false, TestContext.Current.CancellationToken));
            Assert.Equal(another, await Read(first));
            int checks = 0;
            await Assert.ThrowsAsync<TerminalBusyException>(() => first.Publish(Png, () => ++checks <= 2, TestContext.Current.CancellationToken));
            // Failed publication must release its gate so the next upload and disposal can proceed.
            await first.Publish(Png, () => true, TestContext.Current.CancellationToken);
            Assert.Equal(Png, await Read(first));
        }
        finally { await first.DisposeAsync(); }
        Assert.False(File.Exists(auth));
        Assert.False(first.Available);
        Assert.False(File.Exists("/tmp/.X11-unix/X" + display[1..]));
    }
    [Fact(Skip = "Requires Xvfb and xclip on PATH.", SkipUnless = nameof(NativeAvailable))]
    public async Task NativeClipboardIsReadableFromSpawnedShellEnvironment()
    {
        await using var clipboard = new NativeImageClipboard();
        await clipboard.Publish(Png, () => true, TestContext.Current.CancellationToken);
        await using var pty = new ShellDeck.Pty.LinuxPty(new() { WorkingDirectory = "/tmp" }, 24, 80, environment: clipboard.Environment);
        // Use an absolute helper path so this check also works with test-only extracted dependencies.
        await pty.WriteAsync(System.Text.Encoding.UTF8.GetBytes("'" + NativeImageClipboard.Executable("xclip") + "' -selection clipboard -target image/png -out | base64 -w0; echo IMAGE_END\n"), TestContext.Current.CancellationToken);
        var output = new System.Text.StringBuilder();
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(5));
        while (!output.ToString().Contains(Convert.ToBase64String(Png) + "IMAGE_END", StringComparison.Ordinal))
            output.Append(System.Text.Encoding.UTF8.GetString(await pty.Output.ReadAsync(timeout.Token)));
    }
    [Fact(Skip = "Requires Xvfb and xclip on PATH.", SkipUnless = nameof(NativeAvailable))]
    public async Task DisplayFailureDisablesPublishingAndStillCleansAuthenticationFiles()
    {
        var clipboard = new NativeImageClipboard();
        string authority = clipboard.Environment["XAUTHORITY"];
        try
        {
            using var process = Process.GetProcessById(clipboard.ProcessId);
            ShellDeck.Pty.Native.kill(process.Id, 15);
            await process.WaitForExitAsync(TestContext.Current.CancellationToken);
            Assert.False(clipboard.Available);
            await Assert.ThrowsAsync<IOException>(() => clipboard.Publish(Png, () => true, TestContext.Current.CancellationToken));
        }
        finally { await clipboard.DisposeAsync(); }
        Assert.False(File.Exists(authority));
    }
    [Fact(Skip = "Requires Xvfb and xclip on PATH.", SkipUnless = nameof(NativeAvailable))]
    public async Task NativeTextIsForwardedAsUnicode()
    {
        await using var clipboard = new NativeImageClipboard();
        var copied = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        clipboard.MonitorText(() => text => copied.TrySetResult(text));
        // Allow the dedicated monitor to subscribe before publishing a selection.
        await Task.Delay(250, TestContext.Current.CancellationToken);
        var info = new ProcessStartInfo(NativeImageClipboard.Executable("xclip"))
            { RedirectStandardInput = true, RedirectStandardError = true };
        foreach (var pair in clipboard.Environment) info.Environment[pair.Key] = pair.Value;
        foreach (var argument in new[] { "-selection", "clipboard", "-target", "UTF8_STRING", "-in", "-quiet" }) info.ArgumentList.Add(argument);
        using var owner = Process.Start(info)!;
        try
        {
            await owner.StandardInput.WriteAsync("hello 雪\nsecond line");
            owner.StandardInput.Close();
            Assert.Equal("hello 雪\nsecond line", await copied.Task.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken));
        }
        finally { if (!owner.HasExited) owner.Kill(); await owner.WaitForExitAsync(TestContext.Current.CancellationToken); }
    }

    private static async Task<byte[]> Read(NativeImageClipboard clipboard)
    {
        var info = new ProcessStartInfo(NativeImageClipboard.Executable("xclip")) { RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (var item in clipboard.Environment) info.Environment[item.Key] = item.Value;
        foreach (string argument in new[] { "-selection", "clipboard", "-target", "image/png", "-out" }) info.ArgumentList.Add(argument);
        using var process = Process.Start(info)!;
        using var bytes = new MemoryStream();
        await process.StandardOutput.BaseStream.CopyToAsync(bytes, TestContext.Current.CancellationToken);
        await process.WaitForExitAsync(TestContext.Current.CancellationToken);
        Assert.Equal(0, process.ExitCode);
        return bytes.ToArray();
    }
}
