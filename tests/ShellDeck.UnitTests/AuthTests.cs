using Microsoft.Extensions.Configuration;
using ShellDeck.Auth;
using ShellDeck.Configuration;
namespace ShellDeck.UnitTests;
public sealed class AuthTests
{
    [Fact]
    public void HashesVerifyAndRejectInvalidInput()
    {
        string hash = PasswordHashing.Hash("correct horse");
        Assert.True(PasswordHashing.Verify("correct horse", hash));
        Assert.False(PasswordHashing.Verify("wrong", hash));
        Assert.False(PasswordHashing.IsValidHash("plaintext"));
        Assert.False(PasswordHashing.IsValidHash(hash.Replace("1000000", "1")));
        Assert.False(PasswordHashing.IsValidHash(hash.Replace("1000000", "2147483647")));
    }
    [Fact]
    public void TokensRejectTamperingExpiryRevocationAndRestart()
    {
        var clock = new Clock();
        var settings = new AuthSettings { Username = "owner" };
        var tokens = new TokenService(settings, clock);
        string token = tokens.CreateToken();
        Assert.NotNull(tokens.Validate(token));
        Assert.Null(tokens.Validate("A" + token));
        Assert.Null(tokens.Validate("invalid"));
        Assert.Null(new TokenService(settings, clock).Validate(token));
        clock.Now = clock.Now.AddHours(8);
        Assert.Null(tokens.Validate(token));
        string fresh = tokens.CreateToken();
        tokens.RevokeAll();
        Assert.Null(tokens.Validate(fresh));
        Assert.NotNull(tokens.Validate(tokens.CreateToken()));
    }
    [Fact]
    public void StartupRejectsMissingCredentialsAndInvalidOrigin()
    {
        Assert.Throws<InvalidOperationException>(() => new AuthSettings().Validate());
        var settings = new AuthSettings { Username = "owner", PasswordHash = PasswordHashing.Hash("secret"), ExternalOrigin = "ftp://localhost" };
        Assert.Throws<InvalidOperationException>(settings.Validate);
        settings.ExternalOrigin = "https://localhost:8443";
        settings.Validate();
        settings.ExternalOrigin = "http://localhost:5173";
        settings.Validate();
        Assert.True(settings.SecureCookies);
    }
    [Theory]
    [InlineData("http://localhost:5128")]
    [InlineData("http://127.0.0.1:5128;http://[::1]:5129")]
    public void HttpLoopbackListenersAreAccepted(string urls) => RuntimeGuard.ValidateUrls(urls);

    [Theory]
    [InlineData("https://localhost:5128")]
    [InlineData("http://127.0.0.1:5128;https://127.0.0.1:5129")]
    public void HttpsListenersAreRejected(string urls) =>
        Assert.Throws<InvalidOperationException>(() => RuntimeGuard.ValidateUrls(urls));

    [Fact]
    public void ConfiguredKestrelHttpsEndpointIsRejected()
    {
        var configuration = new Microsoft.Extensions.Configuration.ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["urls"] = "http://127.0.0.1:5128",
                ["Kestrel:Endpoints:Private:Url"] = "https://localhost:5129"
            }).Build();
        Assert.Throws<InvalidOperationException>(() => RuntimeGuard.ValidateListeners(configuration));
    }
    private sealed class Clock : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = DateTimeOffset.Parse("2026-01-01T00:00:00Z");
        public override DateTimeOffset GetUtcNow() => Now;
    }
}
