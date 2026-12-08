using System.Globalization;
using System.Security.Claims;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authentication;
using ShellDeck.Configuration;
using ShellDeck.Contracts;
namespace ShellDeck.Auth;
internal static class AuthEndpoints
{
    public static void MapAuthEndpoints(this WebApplication app)
    {
        app.MapGet("/api/auth/csrf", (HttpContext context, IAntiforgery antiforgery) =>
            Results.Json(new CsrfResponse(antiforgery.GetAndStoreTokens(context).RequestToken!), AppJsonContext.Default.CsrfResponse));
        app.MapPost("/api/auth/login", async (HttpContext context, AuthSettings settings) =>
        {
            if (!context.Request.HasJsonContentType()) return Results.StatusCode(415);
            // Enforce the limit even for chunked bodies and hosts without Kestrel's limit feature.
            byte[] body = new byte[4097];
            int count = 0;
            while (count < body.Length)
            {
                int read = await context.Request.Body.ReadAsync(body.AsMemory(count), context.RequestAborted);
                if (read == 0) break;
                count += read;
            }
            if (count > 4096) return Results.StatusCode(413);
            LoginRequest? request;
            try { request = System.Text.Json.JsonSerializer.Deserialize(body.AsSpan(0, count), AppJsonContext.Default.LoginRequest); }
            catch (System.Text.Json.JsonException) { return Results.BadRequest(); }
            if (request is null) return Results.BadRequest();
            // Do the password work even for an incorrect username.
            bool valid = PasswordHashing.Verify(request.Password, settings.PasswordHash);
            if (!valid || request.Username != settings.Username) return Results.Unauthorized();
            await context.SignInAsync(TokenService.Scheme, new ClaimsPrincipal(new ClaimsIdentity(
                [new Claim(ClaimTypes.NameIdentifier, settings.Username)], TokenService.Scheme)));
            return Results.NoContent();
        }).RequireRateLimiting("login");
        app.MapGet("/api/auth/session", (HttpContext context) => Results.Json(
            new SessionResponse(true, long.Parse(context.User.FindFirst("exp")!.Value, CultureInfo.InvariantCulture)),
            AppJsonContext.Default.SessionResponse)).RequireAuthorization();
        app.MapPost("/api/auth/logout", async (HttpContext context) =>
        {
            await context.SignOutAsync(TokenService.Scheme);
            return Results.NoContent();
        }).RequireAuthorization();
    }
}
