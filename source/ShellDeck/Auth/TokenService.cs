using System.Buffers.Text;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using ShellDeck.Configuration;
using ShellDeck.Contracts;
namespace ShellDeck.Auth;

// HMAC-cookie authentication, with process-local generation and absolute expiry.
internal sealed class TokenService(AuthSettings settings, TimeProvider clock)
{
    public const string Scheme = "ShellDeck";
    public string CookieName => settings.CookieName;
    internal object SyncRoot { get; } = new();
    internal event Action? Revoked;
    private readonly byte[] key = RandomNumberGenerator.GetBytes(32);
    private string generation = Guid.NewGuid().ToString("N");
    public string CreateToken()
    {
        long now = clock.GetUtcNow().ToUnixTimeSeconds();
        var payload = new TokenPayload(settings.Username, now, now + 8 * 3600, Volatile.Read(ref generation));
        string body = Base64Url.EncodeToString(JsonSerializer.SerializeToUtf8Bytes(payload, AppJsonContext.Default.TokenPayload));
        return body + "." + Base64Url.EncodeToString(HMACSHA256.HashData(key, Encoding.UTF8.GetBytes(body)));
    }
    public TokenPayload? Validate(string? token)
    {
        if (string.IsNullOrEmpty(token) || token.Length > 2048) return null;
        var parts = token.Split('.');
        if (parts.Length != 2) return null;
        try
        {
            byte[] signature = Base64Url.DecodeFromChars(parts[1]);
            byte[] expected = HMACSHA256.HashData(key, Encoding.UTF8.GetBytes(parts[0]));
            if (!CryptographicOperations.FixedTimeEquals(signature, expected)) return null;
            var payload = JsonSerializer.Deserialize(Base64Url.DecodeFromChars(parts[0]), AppJsonContext.Default.TokenPayload);
            long now = clock.GetUtcNow().ToUnixTimeSeconds();
            return payload is not null && payload.Sub == settings.Username
                && payload.Generation == Volatile.Read(ref generation) && payload.Iat <= now
                && payload.Exp > now && payload.Exp - payload.Iat == 8 * 3600 ? payload : null;
        }
        catch (FormatException) { return null; }
        catch (JsonException) { return null; }
    }
    public void RevokeAll()
    {
        lock (SyncRoot)
        {
            Interlocked.Exchange(ref generation, Guid.NewGuid().ToString("N"));
            Revoked?.Invoke();
        }
    }
    public CookieOptions CookieOptions() => new()
    {
        HttpOnly = true, Secure = settings.SecureCookies, SameSite = SameSiteMode.Strict, Path = "/"
    };
}
