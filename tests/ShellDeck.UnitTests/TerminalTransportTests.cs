using System.Net.WebSockets;
using System.Threading.Channels;
using ShellDeck.Terminal;

namespace ShellDeck.UnitTests;

public sealed class TerminalTransportTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task ScheduledWriterPreservesOrderAndSuppressesCoverAfterActivity()
    {
        var clock = new ManualClock(); using var socket = new Socket();
        await using var transport = new TerminalTransport(socket, true, clock);
        var first = transport.SendAsync(new byte[] { 1, 2 }, WebSocketMessageType.Binary, Ct);
        var control = transport.SendAsync("{}"u8.ToArray(), WebSocketMessageType.Text, Ct);
        var last = transport.SendAsync(new byte[] { 3 }, WebSocketMessageType.Binary, Ct);
        clock.Advance(24); Assert.False(first.IsCompleted); Assert.Empty(socket.Sent);
        clock.Advance(1); await Task.WhenAll(first, control, last).WaitAsync(TimeSpan.FromSeconds(2), Ct);
        Assert.Equal(new byte[] { 1, 2, 1 }, socket.Sent.Select(bytes => bytes[0]));
        clock.Advance(249); await YieldWriter(); Assert.Equal(3, socket.Sent.Count);
        clock.Advance(1); await Until(() => socket.Sent.Count == 4);
        Assert.Equal(256, socket.Sent[3].Length); Assert.Equal((byte)0, ShapedEnvelope.Decode(socket.Sent[3]).Kind);
        await transport.StopAsync(); clock.Advance(1000); await YieldWriter(); Assert.Equal(4, socket.Sent.Count);
    }

    [Fact]
    public async Task WireBudgetIsBoundedAndStopDiscardsQueuedInput()
    {
        var clock = new ManualClock(); using var socket = new Socket();
        await using var transport = new TerminalTransport(socket, true, clock);
        var pending = Enumerable.Range(0, 8).Select(_ => transport.SendAsync(new byte[16384], WebSocketMessageType.Binary, Ct)).ToArray();
        var error = await Assert.ThrowsAsync<TerminalFailure>(() => transport.SendAsync(new byte[] { 1 }, WebSocketMessageType.Binary, Ct));
        Assert.Equal("slow_client", error.Code);
        await transport.StopAsync();
        foreach (var task in pending) await Assert.ThrowsAnyAsync<OperationCanceledException>(() => task);
        clock.Advance(1000); await YieldWriter(); Assert.Empty(socket.Sent);
    }

    [Fact]
    public async Task CoverFailureIsObservableAndFutureSendsFail()
    {
        var clock = new ManualClock(); using var socket = new Socket { FailSend = true };
        await using var transport = new TerminalTransport(socket, true, clock);
        clock.Advance(250);
        await Assert.ThrowsAsync<IOException>(() => transport.Failure.WaitAsync(TimeSpan.FromSeconds(2), Ct));
        await Assert.ThrowsAsync<TerminalFailure>(() => transport.SendAsync(new byte[] { 1 }, WebSocketMessageType.Binary, Ct));
    }

    [Fact]
    public async Task ReceiverSkipsCoverAndReassemblesFragmentedLogicalData()
    {
        var clock = new ManualClock(); using var socket = new Socket();
        await using var transport = new TerminalTransport(socket, true, clock);
        socket.Incoming.Writer.TryWrite((ShapedEnvelope.Encode(0, []), WebSocketMessageType.Binary, true));
        var envelope = ShapedEnvelope.Encode(1, [0xe9, 0x9b, 0xaa]);
        socket.Incoming.Writer.TryWrite((envelope[..2], WebSocketMessageType.Binary, false));
        socket.Incoming.Writer.TryWrite((envelope[2..], WebSocketMessageType.Binary, true));
        var result = await transport.ReceiveAsync(Ct);
        Assert.Equal(WebSocketMessageType.Binary, result.Type); Assert.Equal(new byte[] { 0xe9, 0x9b, 0xaa }, result.Bytes);
    }

    private static async Task YieldWriter() { for (int i = 0; i < 10; i++) await Task.Yield(); }
    private static async Task Until(Func<bool> condition)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(Ct); deadline.CancelAfter(TimeSpan.FromSeconds(2));
        while (!condition()) await Task.Delay(1, deadline.Token);
    }

    private sealed class Socket : WebSocket
    {
        public List<byte[]> Sent { get; } = [];
        public Channel<(byte[] Bytes, WebSocketMessageType Type, bool End)> Incoming { get; } = Channel.CreateUnbounded<(byte[], WebSocketMessageType, bool)>();
        public bool FailSend;
        public override WebSocketCloseStatus? CloseStatus => null;
        public override string? CloseStatusDescription => null;
        public override WebSocketState State => WebSocketState.Open;
        public override string? SubProtocol => ShapedEnvelope.Subprotocol;
        public override void Abort() { }
        public override void Dispose() { }
        public override Task CloseAsync(WebSocketCloseStatus status, string? description, CancellationToken cancellation) => Task.CompletedTask;
        public override Task CloseOutputAsync(WebSocketCloseStatus status, string? description, CancellationToken cancellation) => Task.CompletedTask;
        public override Task SendAsync(ArraySegment<byte> buffer, WebSocketMessageType type, bool endOfMessage, CancellationToken cancellation)
        {
            cancellation.ThrowIfCancellationRequested();
            if (FailSend) throw new IOException("send failed");
            Assert.Equal(WebSocketMessageType.Binary, type); Assert.True(endOfMessage);
            Sent.Add(buffer.ToArray()); return Task.CompletedTask;
        }
        public override async Task<WebSocketReceiveResult> ReceiveAsync(ArraySegment<byte> buffer, CancellationToken cancellation)
        {
            var item = await Incoming.Reader.ReadAsync(cancellation); item.Bytes.CopyTo(buffer.AsSpan());
            return new(item.Bytes.Length, item.Type, item.End);
        }
    }

    private sealed class ManualClock : TimeProvider
    {
        private long now;
        private readonly List<ManualTimer> timers = [];
        public override long TimestampFrequency => 1000;
        public override long GetTimestamp() => now;
        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            var timer = new ManualTimer(this, callback, state); timer.Change(dueTime, period); timers.Add(timer); return timer;
        }
        public void Advance(int milliseconds)
        {
            now += milliseconds;
            foreach (var timer in timers.ToArray()) timer.Fire(now);
        }
        private sealed class ManualTimer(ManualClock clock, TimerCallback callback, object? state) : ITimer
        {
            private long next = long.MaxValue, interval;
            public bool Change(TimeSpan dueTime, TimeSpan period)
            { next = dueTime == Timeout.InfiniteTimeSpan ? long.MaxValue : clock.now + (long)dueTime.TotalMilliseconds; interval = (long)period.TotalMilliseconds; return true; }
            public void Fire(long now)
            {
                if (now < next) return;
                next = interval > 0 ? next + ((now - next) / interval + 1) * interval : long.MaxValue;
                callback(state);
            }
            public void Dispose() => next = long.MaxValue;
            public ValueTask DisposeAsync() { Dispose(); return ValueTask.CompletedTask; }
        }
    }
}
