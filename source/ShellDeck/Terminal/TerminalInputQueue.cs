using System.Threading.Channels;
namespace ShellDeck.Terminal;

// Include the write currently in progress in both budgets. Many tiny keystrokes
// must not be mistaken for a large paste, or create unbounded queue metadata.
internal sealed class TerminalInputQueue
{
    private readonly Channel<byte[]> channel = Channel.CreateUnbounded<byte[]>(new UnboundedChannelOptions { SingleReader = true, SingleWriter = true });
    private int bytes, messages;
    public ChannelReader<byte[]> Reader => channel.Reader;
    public bool TryWrite(byte[] value)
    {
        int count = Interlocked.Increment(ref messages);
        int total = Interlocked.Add(ref bytes, value.Length);
        if (count <= 1024 && total <= 65536 && channel.Writer.TryWrite(value)) return true;
        Release(value); return false;
    }
    public void Release(byte[] value) { Interlocked.Add(ref bytes, -value.Length); Interlocked.Decrement(ref messages); }
    public void Complete() => channel.Writer.TryComplete();
}
