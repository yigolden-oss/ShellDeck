using System.Text;
using ShellDeck.Terminal;
namespace ShellDeck.UnitTests;
public sealed class TerminalActivityTests
{
    [Theory]
    [InlineData("\a")]
    [InlineData("\u001b\\")]
    public void ActivitySurvivesFragmentationAndDetachedOutput(string end)
    {
        var session = new TerminalSession(8, 24, 80, DateTimeOffset.UtcNow) { State = "running" };
        try
        {
            Assert.Equal("unknown", session.Info().Activity);
            void Feed(string marker) { foreach (byte b in Encoding.UTF8.GetBytes("\u001b]133;" + marker + end)) session.Capture([b]); }
            Feed("A"); Assert.Equal("idle", session.Info().Activity);
            Feed("C"); Assert.Equal("busy", session.Info().Activity);
            using var attachment = session.Attach(DateTimeOffset.UtcNow);
            Assert.Equal("busy", attachment.TitleInfo!.Activity);
            Feed("D;1"); Assert.Equal("idle", session.Info().Activity);
            var queued = new List<TerminalOutput>();
            while (attachment.Output.TryRead(out var output)) queued.Add(output);
            Assert.NotEmpty(queued);
            Assert.Equal("idle", queued[^1].Activity);
            Assert.Contains(queued, output => output.Activity == "busy");
            Assert.Equal("busy", attachment.TitleInfo.Activity);
            Feed("Corrupt"); Assert.Equal("idle", session.Info().Activity);
        }
        finally { session.DisposeScreen(); }
    }
}
