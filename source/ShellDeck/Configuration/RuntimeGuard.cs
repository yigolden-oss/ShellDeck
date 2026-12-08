using System.Net;
namespace ShellDeck.Configuration;

internal static class RuntimeGuard
{
    public static void ValidateListeners(IConfiguration configuration)
    {
        ValidateUrls(configuration["urls"] ?? "http://127.0.0.1:5128");
        foreach (var endpoint in configuration.GetSection("Kestrel:Endpoints").GetChildren())
            ValidateUrls(endpoint["Url"] ?? throw new InvalidOperationException("Configure a private Kestrel endpoint URL."));
    }
    internal static void ValidateUrls(string urls)
    {
        foreach (string url in urls.Split(';'))
        {
            if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || uri.Scheme != "http"
                || !(uri.Host == "localhost" || IPAddress.TryParse(uri.Host.Trim('[', ']'), out var ip) && IPAddress.IsLoopback(ip)))
                throw new InvalidOperationException("ShellDeck listeners must use HTTP on localhost or a loopback IP address. Terminate HTTPS at a reverse proxy.");
        }
    }
}
