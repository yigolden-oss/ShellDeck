using System.Buffers.Binary;
using System.Text;
using ShellDeck.Terminal;

namespace ShellDeck.UnitTests;

public sealed class ShapedEnvelopeTests
{
    [Theory]
    [InlineData(0, 256)] [InlineData(251, 256)] [InlineData(252, 512)]
    [InlineData(507, 512)] [InlineData(508, 1024)] [InlineData(1019, 1024)]
    [InlineData(1020, 2048)] [InlineData(4092, 8192)] [InlineData(16379, 16384)] [InlineData(16384, 32768)]
    public void RoundTripsBoundaries(int length, int size)
    {
        byte[] payload = Enumerable.Repeat((byte)42, length).ToArray();
        var encoded = ShapedEnvelope.Encode(1, payload);
        Assert.Equal(size, encoded.Length);
        Assert.Equal((uint)length, BinaryPrimitives.ReadUInt32BigEndian(encoded.AsSpan(1)));
        var decoded = ShapedEnvelope.Decode(encoded);
        Assert.Equal(1, decoded.Kind); Assert.Equal(payload, decoded.Payload);
    }

    [Fact]
    public void MatchesClientJsonAndCoverFixture()
    {
        byte[] payload = Encoding.UTF8.GetBytes("{\"type\":\"ack\",\"bytes\":3}");
        var encoded = ShapedEnvelope.Encode(2, payload);
        Assert.Equal(new byte[] { 2, 0, 0, 0, 24 }, encoded[..5]);
        Assert.Equal(payload, ShapedEnvelope.Decode(encoded).Payload);
        Assert.Equal((byte)0, ShapedEnvelope.Decode(ShapedEnvelope.Encode(0, [])).Kind);
    }

    [Theory]
    [InlineData(3, 0)] [InlineData(0, 1)] [InlineData(1, 252)] [InlineData(1, 16385)] [InlineData(2, 1025)]
    public void RejectsInvalidKindLengthAndControlLimits(byte kind, uint length)
    {
        byte[] encoded = new byte[kind == 2 ? 2048 : 256]; encoded[0] = kind;
        BinaryPrimitives.WriteUInt32BigEndian(encoded.AsSpan(1), length);
        Assert.Throws<TerminalFailure>(() => ShapedEnvelope.Decode(encoded));
    }
    [Fact]
    public void RejectsInvalidSizesAndOversizedPayloads()
    {
        Assert.Throws<TerminalFailure>(() => ShapedEnvelope.Decode(new byte[255]));
        Assert.Throws<TerminalFailure>(() => ShapedEnvelope.Decode(new byte[512]));
        Assert.Throws<TerminalFailure>(() => ShapedEnvelope.Encode(1, new byte[16385]));
    }
}
