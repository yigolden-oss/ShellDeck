using ShellDeck.Auth;
namespace ShellDeck.Configuration;

internal sealed class AuthSettings
{
    public string Username { get; set; } = "";
    public string PasswordHash { get; set; } = "";
    public bool SecureCookies { get; set; } = true;
    public string CookieName => SecureCookies ? "__Host-ShellDeck" : "ShellDeck";
    public string ExternalOrigin { get; set; } = "";

    public void Validate()
    {
        if (string.IsNullOrWhiteSpace(Username) || Username.Length > 128 || !PasswordHashing.IsValidHash(PasswordHash))
            throw new InvalidOperationException("Configure ShellDeck:Auth:Username and a valid PBKDF2 PasswordHash.");
        if (!Uri.TryCreate(ExternalOrigin, UriKind.Absolute, out var origin) || origin.Scheme is not ("http" or "https")
            || origin.AbsolutePath != "/" || origin.Query.Length != 0 || origin.Fragment.Length != 0
            || origin.UserInfo.Length != 0)
            throw new InvalidOperationException("Configure ShellDeck:Auth:ExternalOrigin as an HTTP or HTTPS origin.");
        ExternalOrigin = origin.GetLeftPart(UriPartial.Authority);
    }
}
