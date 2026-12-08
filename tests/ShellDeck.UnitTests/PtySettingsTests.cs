using ShellDeck.Pty;

namespace ShellDeck.UnitTests;

public sealed class PtySettingsTests
{
    [Theory]
    [InlineData(null)]
    [InlineData("")]
    public void MissingOrEmptySettingsUseExistingDefaults(string? value)
    {
        var settings = new PtySettings { Executable = value, WorkingDirectory = value,
            Arguments = value is null ? null : [] };

        Assert.Equal("/bin/bash", settings.EffectiveExecutable);
        Assert.Equal(new[] { "--noprofile", "--norc", "-i" }, settings.EffectiveArguments);
        Assert.Equal(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), settings.EffectiveWorkingDirectory);
    }

    [Fact]
    public void PropertiesDefaultToNull()
    {
        var settings = new PtySettings();
        Assert.Null(settings.Executable);
        Assert.Null(settings.Arguments);
        Assert.Null(settings.WorkingDirectory);
    }

    [Fact]
    public void ExplicitSettingsArePreserved()
    {
        var settings = new PtySettings { Executable = "/bin/sh", Arguments = ["-i", ""], WorkingDirectory = "/tmp" };
        Assert.Equal("/bin/sh", settings.EffectiveExecutable);
        Assert.Equal(new[] { "-i", "" }, settings.EffectiveArguments);
        Assert.Equal("/tmp", settings.EffectiveWorkingDirectory);
    }
}
