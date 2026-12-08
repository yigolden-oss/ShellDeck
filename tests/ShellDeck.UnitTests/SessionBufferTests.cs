using System.Text;
using ShellDeck.Terminal;
namespace ShellDeck.UnitTests;

public sealed class SessionBufferTests
{
    [Fact]
    public void WraparoundSnapshotAndLiveBoundaryPreserveByteOrder()
    {
        var session = new TerminalSession(5, 24, 80, DateTimeOffset.UtcNow) { State = "running" };
        session.Capture(Encoding.UTF8.GetBytes("abcdefg"));
        using var attachment = session.Attach(DateTimeOffset.UtcNow);
        session.Capture(Encoding.UTF8.GetBytes("hij"));
        Assert.Equal("cdefg", Encoding.UTF8.GetString(attachment.Snapshot));
        Assert.True(attachment.Truncated);
        Assert.True(attachment.Output.TryRead(out var live));
        Assert.Equal("hij", Encoding.UTF8.GetString(live.Bytes));
        Assert.False(attachment.Output.TryRead(out _));
    }
    [Fact]
    public async Task ConcurrentCaptureAndAttachHaveNoMissingOrRepeatedBytes()
    {
        var session = new TerminalSession(4096, 24, 80, DateTimeOffset.UtcNow) { State = "running" };
        var producer = Task.Run(() => { for (int i = 0; i < 1000; i++) session.Capture(BitConverter.GetBytes(i)); }, TestContext.Current.CancellationToken);
        using var attachment = session.Attach(DateTimeOffset.UtcNow);
        await producer;
        var bytes = new List<byte>(attachment.Snapshot);
        while (attachment.Output.TryRead(out var live)) bytes.AddRange(live.Bytes);
        Assert.Equal(4000, bytes.Count);
        for (int i = 0; i < 1000; i++) Assert.Equal(i, BitConverter.ToInt32(bytes.ToArray(), i * 4));
    }
    [Fact]
    public void SlowAttachmentOverflowDoesNotInterruptCapture()
    {
        var session = new TerminalSession(65536, 24, 80, DateTimeOffset.UtcNow) { State = "running" };
        using var attachment = session.Attach(DateTimeOffset.UtcNow);
        for (int i = 0; i < 100; i++) session.Capture(new byte[16384]);
        Assert.True(attachment.Cancel.IsCancellationRequested); Assert.Equal("slow_client", attachment.Error);
        int queued = 0;
        while (attachment.Output.TryRead(out var bytes)) queued += bytes.Bytes.Length;
        Assert.Equal(256 * 1024, queued);
        session.Attachment = null;
        using var next = session.Attach(DateTimeOffset.UtcNow);
        Assert.Equal(65536, next.Snapshot.Length);
    }
    [Fact]
    public async Task CreditsRejectUnsentBytesAndWakeAfterAcknowledgment()
    {
        using var attachment = new TerminalAttachment([], false, 24, 80);
        Assert.Throws<TerminalFailure>(() => attachment.Ack(1));
        await attachment.Credit(65536, TestContext.Current.CancellationToken);
        var waiting = attachment.Credit(1, TestContext.Current.CancellationToken);
        Assert.False(waiting.IsCompleted);
        attachment.Ack(1); await waiting;
        Assert.Throws<TerminalFailure>(() => attachment.Ack(65537));
        attachment.Ack(65536);
        await attachment.Credit(0, TestContext.Current.CancellationToken);
    }
    [Fact]
    public async Task AcknowledgmentProgressRenewsDeadlineAndDrainedWindowDisarmsIt()
    {
        using var attachment = new TerminalAttachment([], false, 24, 80);
        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        var watchdog = attachment.WaitForAcknowledgmentTimeout(lifetime.Token);
        await attachment.Credit(2, lifetime.Token);
        await Task.Delay(3000, lifetime.Token);
        attachment.Ack(1);
        await Task.Delay(2500, lifetime.Token);
        Assert.False(watchdog.IsCompleted); // Beyond the initial five-second deadline.
        attachment.Ack(1);
        await Task.Delay(3000, lifetime.Token);
        Assert.False(watchdog.IsCompleted); // Beyond the renewed deadline, with no debt.
        await lifetime.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => watchdog);
    }
    [Fact]
    public async Task MoreOutputDoesNotRenewAcknowledgmentDeadline()
    {
        using var attachment = new TerminalAttachment([], false, 24, 80);
        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        var watchdog = attachment.WaitForAcknowledgmentTimeout(lifetime.Token);
        await attachment.Credit(1, lifetime.Token);
        await Task.Delay(3000, lifetime.Token);
        await attachment.Credit(1, lifetime.Token);
        await watchdog.WaitAsync(TimeSpan.FromSeconds(3), lifetime.Token);
    }
    [Theory]
    [InlineData(0)]
    [InlineData(33)]
    public void InvalidSessionLimitsFailValidation(int limit) =>
        Assert.Throws<InvalidOperationException>(() => new TerminalSettings { MaxSessions = limit }.Validate());

    [Theory]
    [InlineData(65535)]
    [InlineData(8388609)]
    public void InvalidReplayLimitsFailValidation(int capacity) => Assert.Throws<InvalidOperationException>(() => new TerminalSettings { ReplayBytes = capacity }.Validate());
}
