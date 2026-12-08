using System.Net.WebSockets;
using System.Threading.Channels;

namespace ShellDeck.Terminal;

// The single writer owns both real traffic and cover traffic. Logical sends finish only
// after reaching the socket, keeping existing acknowledgment and teardown semantics.
internal sealed class TerminalTransport : IAsyncDisposable
{
    private sealed record Pending(byte[] Envelope, TaskCompletionSource Completion, CancellationToken Cancellation);
    private readonly WebSocket socket;
    private readonly bool shaped;
    private readonly TimeProvider clock;
    private readonly Channel<Pending> queue = Channel.CreateBounded<Pending>(new BoundedChannelOptions(256)
        { SingleReader = true, FullMode = BoundedChannelFullMode.Wait });
    private readonly CancellationTokenSource lifetime = new();
    private readonly Task writer;
    private int queuedBytes;
    private readonly TaskCompletionSource failureSignal = new(TaskCreationOptions.RunContinuationsAsynchronously);
    public Task Failure => failureSignal.Task;
    public bool Shaped => shaped;

    public TerminalTransport(WebSocket socket, bool shaped, TimeProvider clock)
    {
        this.socket = socket; this.shaped = shaped; this.clock = clock;
        writer = shaped ? RunWriter() : Task.CompletedTask;
    }

    public async Task SendAsync(ReadOnlyMemory<byte> bytes, WebSocketMessageType type, CancellationToken cancellation)
    {
        if (!shaped) { await socket.SendAsync(bytes, type, true, cancellation); return; }
        var envelope = ShapedEnvelope.Encode(type == WebSocketMessageType.Binary ? (byte)1 : (byte)2, bytes.Span);
        int total = Interlocked.Add(ref queuedBytes, envelope.Length);
        var completion = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        if (total > 256 * 1024 || !queue.Writer.TryWrite(new(envelope, completion, cancellation)))
        {
            Interlocked.Add(ref queuedBytes, -envelope.Length);
            throw new TerminalFailure("slow_client", WebSocketCloseStatus.InternalServerError);
        }
        await completion.Task.WaitAsync(cancellation);
    }

    public async Task<(WebSocketMessageType Type, byte[] Bytes)> ReceiveAsync(CancellationToken cancellation)
    {
        if (!shaped) return await TerminalProtocol.ReceiveAsync(socket, cancellation);
        byte[] buffer = new byte[32769];
        while (true)
        {
            int count = 0;
            while (true)
            {
                var result = await socket.ReceiveAsync(buffer.AsMemory(count), cancellation);
                if (result.MessageType == WebSocketMessageType.Close) return (WebSocketMessageType.Close, []);
                if (result.MessageType != WebSocketMessageType.Binary) throw TerminalProtocol.Invalid();
                count += result.Count;
                if (count > 32768) throw new TerminalFailure("message_too_large", WebSocketCloseStatus.MessageTooBig);
                if (result.EndOfMessage) break;
            }
            var (kind, payload) = ShapedEnvelope.Decode(buffer.AsSpan(0, count));
            if (kind == 0) continue;
            return (kind == 1 ? WebSocketMessageType.Binary : WebSocketMessageType.Text, payload);
        }
    }

    private async Task RunWriter()
    {
        Exception failure = new OperationCanceledException();
        using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(25), clock);
        long lastSent = clock.GetTimestamp();
        try
        {
            while (await timer.WaitForNextTickAsync(lifetime.Token))
            {
                bool sent = false;
                while (queue.Reader.TryRead(out var item))
                {
                    try
                    {
                        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token, item.Cancellation);
                        deadline.CancelAfter(TimeSpan.FromSeconds(5));
                        await socket.SendAsync(item.Envelope.AsMemory(), WebSocketMessageType.Binary, true, deadline.Token);
                        lastSent = clock.GetTimestamp(); sent = true;
                        item.Completion.TrySetResult();
                    }
                    catch (Exception error) { item.Completion.TrySetException(error); throw; }
                    finally { Interlocked.Add(ref queuedBytes, -item.Envelope.Length); }
                }
                if (!sent && socket.State == WebSocketState.Open && clock.GetElapsedTime(lastSent) >= TimeSpan.FromMilliseconds(250))
                {
                    using var deadline = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);
                    deadline.CancelAfter(TimeSpan.FromSeconds(5));
                    await socket.SendAsync(ShapedEnvelope.Encode(0, []).AsMemory(), WebSocketMessageType.Binary, true, deadline.Token);
                    lastSent = clock.GetTimestamp();
                }
            }
        }
        catch (Exception error)
        {
            failure = error;
            if (!lifetime.IsCancellationRequested) failureSignal.TrySetException(error);
        }
        finally
        {
            queue.Writer.TryComplete(failure);
            while (queue.Reader.TryRead(out var pending))
            { Interlocked.Add(ref queuedBytes, -pending.Envelope.Length); pending.Completion.TrySetException(failure); }
        }
    }

    // Stop cover traffic before the endpoint writes a close frame.
    public async Task StopAsync()
    {
        await lifetime.CancelAsync();
        await writer;
        // The failure may race endpoint teardown before its monitor wins WhenAny.
        if (failureSignal.Task.IsFaulted) _ = failureSignal.Task.Exception;
    }
    public async ValueTask DisposeAsync() { await StopAsync(); lifetime.Dispose(); }
}
