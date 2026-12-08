using System.Security.Claims;
using System.Text.Encodings.Web;
using System.Globalization;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.Options;
namespace ShellDeck.Auth;

internal sealed class ShellDeckAuthOptions : AuthenticationSchemeOptions { }
internal sealed class ShellDeckAuthHandler(
    IOptionsMonitor<ShellDeckAuthOptions> options, ILoggerFactory logger, UrlEncoder encoder, TokenService tokens)
    : AuthenticationHandler<ShellDeckAuthOptions>(options, logger, encoder), IAuthenticationSignInHandler, IAuthenticationSignOutHandler
{
    protected override Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        var payload = tokens.Validate(Request.Cookies[tokens.CookieName]);
        if (payload is null) return Task.FromResult(AuthenticateResult.NoResult());
        var identity = new ClaimsIdentity([
            new Claim(ClaimTypes.NameIdentifier, payload.Sub),
            new Claim("exp", payload.Exp.ToString(CultureInfo.InvariantCulture))], Scheme.Name);
        return Task.FromResult(AuthenticateResult.Success(new AuthenticationTicket(new ClaimsPrincipal(identity), Scheme.Name)));
    }
    public Task SignInAsync(ClaimsPrincipal principal, AuthenticationProperties? properties)
    {
        Response.Cookies.Append(tokens.CookieName, tokens.CreateToken(), tokens.CookieOptions());
        return Task.CompletedTask;
    }
    public Task SignOutAsync(AuthenticationProperties? properties)
    {
        tokens.RevokeAll();
        Response.Cookies.Delete(tokens.CookieName, tokens.CookieOptions());
        return Task.CompletedTask;
    }
    protected override Task HandleChallengeAsync(AuthenticationProperties? properties)
    { Response.StatusCode = 401; return Task.CompletedTask; }
    protected override Task HandleForbiddenAsync(AuthenticationProperties? properties)
    { Response.StatusCode = 403; return Task.CompletedTask; }
}
