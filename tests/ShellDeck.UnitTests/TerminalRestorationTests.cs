using System.Text;
using System.Text.Json;
using Devolutions.Terminal.Core;
using ShellDeck.Terminal;

namespace ShellDeck.UnitTests;

public sealed class TerminalRestorationTests
{
    [Fact]
    public void SnapshotIsImmutableAndIncludesInactivePrimaryHistory()
    {
        using var engine = new TerminalEngine(10, 3, 4);
        engine.Feed("one\r\ntwo\r\nthree\r\nfour\u001b[?1049h\u001b[31mALT");
        var snapshot = engine.CreateRestorationSnapshot();
        engine.Feed("CHANGED\u001b[?1049l\r\nfive");
        Assert.True(snapshot.AlternateActive);
        Assert.Equal(1, snapshot.Primary.Content.HistoryCount);
        Assert.StartsWith("ALT", Text(snapshot.Alternate.Content.Lines[0]));
        Assert.StartsWith("two", Text(snapshot.Primary.Content.Lines[1]));
    }

    [Theory]
    [InlineData("\u001b[31\n", "\u001b[31")]
    [InlineData("\u001bP1$q\n", "\u001bP1$q")]
    [InlineData("\u001b]8;;https://example.com", "\u001b]8;;https://example.com")]
    [InlineData("\u001bPfoo\u001b[31", "\u001b[31")]
    public void ContinuationDoesNotRepeatDispatchedControls(string input, string expected)
    {
        using var engine = new TerminalEngine(10, 3);
        engine.Feed(input);
        Assert.Equal(expected, Encoding.UTF8.GetString(engine.CreateRestorationSnapshot().Continuation.Span));
    }

    [Fact]
    public void ContinuationOverflowRecoversAtGroundAndCancellation()
    {
        using var engine = new TerminalEngine(10, 3);
        engine.ConfigureRestorationLimits(8, 256);
        engine.Feed("\u001b]2;overlong");
        Assert.Throws<InvalidOperationException>(() => engine.CreateRestorationSnapshot());
        engine.Feed("\u0018");
        Assert.Empty(engine.CreateRestorationSnapshot().Continuation.ToArray());
        engine.Feed(new byte[] { 0xe9, 0x9b });
        Assert.Equal(new byte[] { 0xe9, 0x9b }, engine.CreateRestorationSnapshot().Continuation.ToArray());
        engine.Feed(new byte[] { 0xaa });
        Assert.Empty(engine.CreateRestorationSnapshot().Continuation.ToArray());
    }

    [Fact]
    public void LimitsAndUnsupportedStateFallBackWithoutLosingRawOutput()
    {
        var session = new TerminalSession(65536, 3, 10, DateTimeOffset.UtcNow) { State = "running" };
        session.Capture(Encoding.UTF8.GetBytes("\u001b]2;" + new string('a', 65536)));
        using var attachment = session.Attach(DateTimeOffset.UtcNow);
        var restore = TerminalSnapshotExporter.Export(attachment.Screen, attachment.Snapshot, attachment.Truncated);
        Assert.Equal("recent_output", restore.Kind);
        Assert.Equal(65536, restore.Bytes.Length);
        Assert.True(restore.HistoryTruncated);
        session.DisposeScreen();
    }

    [Fact]
    public void EmulatorCellLimitDisablesSnapshotsAndPreservesRawDrain()
    {
        using var screen = new ServerTerminal(3, 10, 0);
        screen.Feed(Encoding.UTF8.GetBytes("a" + new string('\u0301', 300)));
        Assert.Null(screen.Capture());
        screen.Feed(Encoding.UTF8.GetBytes("still draining"));
        Assert.Null(screen.Capture());
    }

    [Theory]
    [InlineData(-1)]
    [InlineData(10001)]
    public void InvalidScrollbackLimitsAreRejected(int lines) =>
        Assert.Throws<InvalidOperationException>(() => new TerminalSettings { ScrollbackLines = lines }.Validate());

    [Fact]
    public void ExportRealXtermComparisonFixtures()
    {
        // The separate Node probe consumes these actual C# exports. Backend tests
        // remain independent of npm, and the probe never duplicates exporter logic.
        var cases = new List<object>();
        void Add(string name, byte[] prefix, byte[] suffix, int rows = 5, int cols = 20)
        {
            using var screen = new ServerTerminal(rows, cols, 1000);
            screen.Feed(prefix);
            var captured = screen.Capture();
            Assert.NotNull(captured);
            var restoration = TerminalSnapshotExporter.Export(captured, [], false);
            Assert.Equal("snapshot", restoration.Kind);
            screen.Feed(suffix);
            var after = TerminalSnapshotExporter.Export(screen.Capture(), [], false);
            Assert.Equal("snapshot", after.Kind);
            cases.Add(new { name, rows, cols, prefix = Convert.ToBase64String(prefix), suffix = Convert.ToBase64String(suffix),
                restore = Convert.ToBase64String(restoration.Bytes), afterRestore = Convert.ToBase64String(after.Bytes) });
        }
        void TextCase(string name, string prefix, string suffix = "") => Add(name, Encoding.UTF8.GetBytes(prefix), Encoding.UTF8.GetBytes(suffix));
        TextCase("plain cursor and continuation", "hello\r\nworld\u001b[2;3H", "Z");
        TextCase("colors and active pen", "\u001b[1;3;38;2;12;34;56;48;5;17mcolor", "X\u001b[0mY");
        TextCase("alternate and saved primary", "prompt\u001b[?1049h\u001b[2;4H\u001b[32mALT", "!\u001b[?1049lEND");
        TextCase("primary after leaving alternate", "prompt\u001b[?1049hALT\u001b[?1049l", "END");
        TextCase("saved cursor and attributes", "\u001b[31mfirst\u001b7\u001b[3;4H\u001b[32mother", "\u001b8X");
        TextCase("scroll region origin and tabs", "top\r\nline2\r\nline3\r\nline4\u001b[2;4r\u001b[?6h\u001b[2;3H", "Z\r\nmore\t!");
        TextCase("soft wrapping and history", string.Concat(Enumerable.Range(0, 14).Select(i => $"line{i}:abcdefghijklmnop\r\n")), "last");
        TextCase("pending wrap", "12345678901234567890", "X");
        TextCase("wide and combining", "雪a\u0301\r\n界", "b\u0301");
        TextCase("DEC graphics", "\u001b(0lqqqk\r\nx   x", "\r\nmqqqj\u001b(B");
        TextCase("hyperlink and palette", "\u001b]4;1;rgb:11/22/33\u001b\\\u001b]8;;https://example.com\u001b\\\u001b[31mlink", "X\u001b]8;;\u001b\\");
        TextCase("input modes", "\u001b[?1h\u001b=\u001b[?2004h\u001b[?1002h\u001b[?1006h\u001b[?25lT", "\u001b[?25hX");
        TextCase("partial CSI with executed newline", "before\u001b[31\n", "mX");
        TextCase("partial OSC", "\u001b]8;;https://example.com", "\u001b\\link");
        TextCase("partial DCS with executed newline", "before\u001bP1$q\n", "m\u001b\\X");
        Add("partial UTF8", new byte[] { (byte)'A', 0xe9, 0x9b }, new byte[] { 0xaa, (byte)'B' });
        TextCase("REP after cursor movement", "AAAA\u001b[4;8H", "\u001b[3b");
        TextCase("erasure and insert editing", "\u001b[41mabcdefghij\u001b[1;3H\u001b[3P\u001b[2@\u001b[K", "EDIT\u001b[0m");
        TextCase("backspace and tabs", "abcdefgh\b\b\bXYZ\r\nA\tB\u001b[2;6H\u001bH", "\r\tQ");
        TextCase("disabled autowrap", "\u001b[?7l12345678901234567890", "X");
        TextCase("emoji", "😀🚀", "Z");
        TextCase("emoji graphemes", "👩‍🚀🇭🇰❤️", "Z");
        TextCase("REP immediately following print", "A", "\u001b[3b");
        TextCase("REP following grapheme", "a\u0301", "\u001b[3b");
        TextCase("combining across reconnect", "a", "\u0301");
        TextCase("grapheme across reconnect", "👩‍", "🚀");
        TextCase("saved DEC character set", "\u001b(0q\u001b7\u001b(Babc", "\u001b8q");
        TextCase("restored charset and later invocation", "\u001b(0q\u001b7\u001b(Babc\u001b8", "q\x0fq");
        TextCase("saved cursor across scrolling", "first\r\nsecond\u001b7\r\nline2\r\nline3\r\nline4\r\nline5\r\nline6", "\u001b8X");
        File.WriteAllText(Path.Combine(AppContext.BaseDirectory, "restoration-fixtures.json"), JsonSerializer.Serialize(cases));
    }
    private static string Text(TextBufferLineSnapshot line) => string.Concat(line.Cells.Select(cell => cell.Text));
}
