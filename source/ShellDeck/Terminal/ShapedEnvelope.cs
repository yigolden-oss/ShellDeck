using System.Buffers.Binary;
using System.Security.Cryptography;

namespace ShellDeck.Terminal;

internal static class ShapedEnvelope
{
    public const string Subprotocol = "shelldeck.terminal.v4.shaped";
    public static readonly int[] Buckets = [256, 512, 1024, 2048, 4096, 8192, 16384, 32768];

    public static byte[] Encode(byte kind, ReadOnlySpan<byte> payload)
    {
        if (kind > 2 || (kind == 0 && !payload.IsEmpty) || payload.Length > 16384) throw TerminalProtocol.Invalid();
        int required = payload.Length + 5;
        int size = Buckets.First(size => size >= required);
        byte[] envelope = new byte[size];
        RandomNumberGenerator.Fill(envelope);
        envelope[0] = kind;
        BinaryPrimitives.WriteUInt32BigEndian(envelope.AsSpan(1), (uint)payload.Length);
        payload.CopyTo(envelope.AsSpan(5));
        return envelope;
    }

    public static (byte Kind, byte[] Payload) Decode(ReadOnlySpan<byte> envelope, int controlLimit = 1024)
    {
        if (!Buckets.Contains(envelope.Length)) throw TerminalProtocol.Invalid();
        byte kind = envelope[0];
        uint length = BinaryPrimitives.ReadUInt32BigEndian(envelope[1..]);
        if (kind > 2 || length > envelope.Length - 5 || length > (kind == 2 ? controlLimit : 16384)
            || kind == 0 && length != 0 || Buckets.First(size => size >= length + 5) != envelope.Length)
            throw TerminalProtocol.Invalid();
        return (kind, envelope.Slice(5, (int)length).ToArray());
    }
}
