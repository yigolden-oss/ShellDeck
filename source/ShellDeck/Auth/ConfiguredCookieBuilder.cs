namespace ShellDeck.Auth;

// Cookie transport security belongs to the external origin, not the HTTP backend hop.
internal sealed class ConfiguredCookieBuilder : CookieBuilder
{
    private readonly bool secure;

    public ConfiguredCookieBuilder(bool secure)
    {
        this.secure = secure;
        // Antiforgery must not require HTTPS on the private backend connection.
        SecurePolicy = CookieSecurePolicy.None;
    }

    public override CookieOptions Build(HttpContext context, DateTimeOffset expiresFrom)
    {
        var options = base.Build(context, expiresFrom);
        options.Secure = secure;
        return options;
    }
}
