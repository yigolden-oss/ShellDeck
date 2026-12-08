using System.Text;
using ShellDeck.Terminal;

namespace ShellDeck.UnitTests;

public sealed class TerminalTitleTests
{
    [Theory]
    [InlineData(0, "\a")]
    [InlineData(0, "\u001b\\")]
    [InlineData(2, "\a")]
    [InlineData(2, "\u001b\\")]
    public void TitleSequencesSurviveEveryByteBoundaryAndDiscardedOutput(int command, string terminator)
    {
        var session = new TerminalSession(8, 24, 80, DateTimeOffset.UtcNow) { State = "running", DefaultTitle = "Terminal 1" };
        try
        {
            Assert.Equal("Terminal 1", session.Info().Title);
            foreach (byte b in Encoding.UTF8.GetBytes($"\u001b]{command};  Build 🐚  {terminator}")) session.Capture([b]);
            session.Capture(Encoding.UTF8.GetBytes("discard the original title output"));
            using var attachment = session.Attach(DateTimeOffset.UtcNow);
            Assert.Equal("Build 🐚", attachment.TitleInfo!.Title);
            Assert.Equal("Terminal 1", attachment.TitleInfo.DefaultTitle);
            Assert.False(attachment.TitleInfo.IsTitleCustom);
            session.Capture(Encoding.UTF8.GetBytes("\u001b]2;Next\a"));
            Assert.Equal("Next", session.Info().Title);
            Assert.Equal("Build 🐚", attachment.TitleInfo.Title);
        }
        finally { session.DisposeScreen(); }
    }

    [Fact]
    public void IconLabelsDoNotRenameAndEmptyTitlesUseFallbackWhileManualNamesWin()
    {
        var session = new TerminalSession(1024, 24, 80, DateTimeOffset.UtcNow) { State = "running", DefaultTitle = "Terminal 1" };
        try
        {
            session.Capture(Encoding.UTF8.GetBytes("\u001b]2;Build\a\u001b]1;Icon\a"));
            Assert.Equal("Build", session.Info().Title);
            session.Capture(Encoding.UTF8.GetBytes("\u001b]2;  \a"));
            Assert.Equal("Terminal 1", session.Info().Title);
            session.CustomTitle = "My shell";
            session.Capture(Encoding.UTF8.GetBytes("\u001b]0;Application\a"));
            using var attachment = session.Attach(DateTimeOffset.UtcNow);
            Assert.Equal("My shell", attachment.TitleInfo!.Title);
            Assert.True(attachment.TitleInfo.IsTitleCustom);
        }
        finally { session.DisposeScreen(); }
    }

    [Theory]
    [InlineData("\ufeff \nBuild\u007f\u009f\t \u2029", "Build")]
    [InlineData("<script>alert(1)</script>", "<script>alert(1)</script>")]
    [InlineData("\u0085\t\n", "")]
    public void NormalizationMatchesBrowser(string input, string expected) => Assert.Equal(expected, TerminalTitle.Normalize(input));

    [Fact]
    public void LimitsUtf16LengthWithoutSplittingSurrogatePairs()
    {
        Assert.Equal(new string('a', 79), TerminalTitle.Normalize(new string('a', 79) + "🐚tail"));
        Assert.Equal(new string('a', 78) + "🐚", TerminalTitle.Normalize(new string('a', 78) + "🐚tail"));
    }
}
