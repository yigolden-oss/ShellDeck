using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using ShellDeck.Auth;
namespace ShellDeck.IntegrationTests;
public sealed class AuthFlowTests
{
    [Fact]
    public async Task LoginRequiresCsrfAndLogoutRevokesCopiedCookie()
    {
        await using var app = new Factory();
        using var client = app.Client();
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/auth/session", TestContext.Current.CancellationToken)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsJsonAsync("/api/auth/login", new { username = "owner", password = "secret" }, TestContext.Current.CancellationToken)).StatusCode);
        await SetCsrf(client);
        var login = await client.PostAsJsonAsync("/api/auth/login", new { username = "owner", password = "secret" }, TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NoContent, login.StatusCode);
        string cookie = login.Headers.GetValues("Set-Cookie").Single(c => c.StartsWith("__Host-ShellDeck" + "=", StringComparison.Ordinal));
        Assert.Contains("secure", cookie.ToLowerInvariant());
        Assert.Contains("httponly", cookie.ToLowerInvariant());
        Assert.Contains("samesite=strict", cookie.ToLowerInvariant());
        Assert.DoesNotContain("expires=", cookie.ToLowerInvariant());
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/auth/session", TestContext.Current.CancellationToken)).StatusCode);
        using var replay = app.Client();
        replay.DefaultRequestHeaders.Add("Cookie", cookie.Split(';')[0]);
        Assert.Equal(HttpStatusCode.OK, (await replay.GetAsync("/api/auth/session", TestContext.Current.CancellationToken)).StatusCode);
        client.DefaultRequestHeaders.Remove("X-CSRF-TOKEN");
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsync("/api/auth/logout", null, TestContext.Current.CancellationToken)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await replay.GetAsync("/api/auth/session", TestContext.Current.CancellationToken)).StatusCode);
        await SetCsrf(client);
        Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsync("/api/auth/logout", null, TestContext.Current.CancellationToken)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await replay.GetAsync("/api/auth/session", TestContext.Current.CancellationToken)).StatusCode);
    }
    [Fact]
    public async Task GuardsRejectOriginOversizeAndTooManyAttempts()
    {
        await using var app = new Factory();
        using var client = app.Client();
        await SetCsrf(client);
        client.DefaultRequestHeaders.Remove("Origin");
        Assert.Equal(HttpStatusCode.Forbidden, (await client.PostAsJsonAsync("/api/auth/login", new { password = "secret" }, TestContext.Current.CancellationToken)).StatusCode);
        client.DefaultRequestHeaders.Add("Origin", "https://localhost:8443");
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, (await client.PostAsJsonAsync("/api/auth/login", new { password = new string('x', 5000) }, TestContext.Current.CancellationToken)).StatusCode);
        // The chunked oversized login also consumed one of the five permits.
        for (int i = 0; i < 4; i++)
            Assert.Equal(HttpStatusCode.Unauthorized, (await client.PostAsJsonAsync("/api/auth/login", new { username = "owner", password = "wrong" }, TestContext.Current.CancellationToken)).StatusCode);
        var limited = await client.PostAsJsonAsync("/api/auth/login", new { username = "owner", password = "wrong" }, TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.TooManyRequests, limited.StatusCode);
        Assert.NotNull(limited.Headers.RetryAfter);
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/terminals/missing/stream", TestContext.Current.CancellationToken)).StatusCode);
    }
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task HttpBackendSupportsConfiguredCookieSecurityWithoutForwardedHeaders(bool secure)
    {
        await using var app = new Factory(secure);
        using var client = app.CreateClient(new WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri("http://localhost:5128"), HandleCookies = false, AllowAutoRedirect = false
        });
        string origin = secure ? "https://localhost:8443" : "http://localhost:8443";
        string authName = secure ? "__Host-ShellDeck" : "ShellDeck";
        string csrfName = secure ? "__Host-ShellDeck-Csrf" : "ShellDeck-Csrf";
        client.DefaultRequestHeaders.Add("Origin", origin);
        var csrf = await client.GetAsync("/api/auth/csrf", TestContext.Current.CancellationToken);
        csrf.EnsureSuccessStatusCode();
        string csrfCookie = csrf.Headers.GetValues("Set-Cookie").Single(c => c.StartsWith(csrfName + "=", StringComparison.Ordinal));
        Assert.Equal(secure, csrfCookie.ToLowerInvariant().Split(';').Any(part => part.Trim() == "secure"));
        using var json = JsonDocument.Parse(await csrf.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        client.DefaultRequestHeaders.Add("X-CSRF-TOKEN", json.RootElement.GetProperty("token").GetString());
        client.DefaultRequestHeaders.Add("Cookie", csrfCookie.Split(';')[0]);
        var login = await client.PostAsJsonAsync("/api/auth/login", new { username = "owner", password = "secret" }, TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NoContent, login.StatusCode);
        string authCookie = login.Headers.GetValues("Set-Cookie").Single(c => c.StartsWith(authName + "=", StringComparison.Ordinal));
        Assert.Equal(secure, authCookie.ToLowerInvariant().Split(';').Any(part => part.Trim() == "secure"));
        Assert.Contains("httponly", authCookie.ToLowerInvariant());
        Assert.Contains("samesite=strict", authCookie.ToLowerInvariant());
        client.DefaultRequestHeaders.Remove("Cookie");
        client.DefaultRequestHeaders.Add("Cookie", authCookie.Split(';')[0]);
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/auth/session", TestContext.Current.CancellationToken)).StatusCode);
        using var replay = app.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("http://localhost:5128"), HandleCookies = false });
        replay.DefaultRequestHeaders.Add("Cookie", authCookie.Split(';')[0]);
        var freshCsrf = await client.GetAsync("/api/auth/csrf", TestContext.Current.CancellationToken);
        freshCsrf.EnsureSuccessStatusCode();
        string freshCookie = freshCsrf.Headers.GetValues("Set-Cookie").Single(c => c.StartsWith(csrfName + "=", StringComparison.Ordinal));
        // Use the request token and cookie from the same bootstrap response.
        using var freshJson = JsonDocument.Parse(await freshCsrf.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        client.DefaultRequestHeaders.Remove("X-CSRF-TOKEN");
        client.DefaultRequestHeaders.Add("X-CSRF-TOKEN", freshJson.RootElement.GetProperty("token").GetString());
        client.DefaultRequestHeaders.Remove("Cookie");
        client.DefaultRequestHeaders.Add("Cookie", authCookie.Split(';')[0] + "; " + freshCookie.Split(';')[0]);
        var logout = await client.PostAsync("/api/auth/logout", null, TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NoContent, logout.StatusCode);
        string deleted = logout.Headers.GetValues("Set-Cookie").Single(c => c.StartsWith(authName + "=", StringComparison.Ordinal));
        Assert.Equal(secure, deleted.ToLowerInvariant().Split(';').Any(part => part.Trim() == "secure"));
        Assert.Equal(HttpStatusCode.Unauthorized, (await replay.GetAsync("/api/auth/session", TestContext.Current.CancellationToken)).StatusCode);
    }

    private static async Task SetCsrf(HttpClient client)
    {
        var response = await client.GetAsync("/api/auth/csrf", TestContext.Current.CancellationToken);
        response.EnsureSuccessStatusCode();
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        client.DefaultRequestHeaders.Remove("X-CSRF-TOKEN");
        client.DefaultRequestHeaders.Add("X-CSRF-TOKEN", json.RootElement.GetProperty("token").GetString());
    }
    private sealed class Factory(bool secureCookies = true) : WebApplicationFactory<Program>
    {
        private static readonly string Hash = PasswordHashing.Hash("secret");
        protected override void ConfigureWebHost(IWebHostBuilder builder) => builder.ConfigureAppConfiguration((_, configuration) =>
            configuration.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["ShellDeck:Auth:Username"] = "owner", ["ShellDeck:Auth:PasswordHash"] = Hash,
                ["ShellDeck:Auth:ExternalOrigin"] = secureCookies ? "https://localhost:8443" : "http://localhost:8443",
                ["ShellDeck:Auth:SecureCookies"] = secureCookies.ToString()
            }));
        public HttpClient Client()
        {
            var client = CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost:8443"), AllowAutoRedirect = false });
            client.DefaultRequestHeaders.Add("Origin", "https://localhost:8443");
            return client;
        }
    }
}
