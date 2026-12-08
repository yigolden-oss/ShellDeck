using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.RateLimiting;
using ShellDeck.Auth;
using ShellDeck.Configuration;
using ShellDeck.Contracts;
using ShellDeck.Pty;
using ShellDeck.Terminal;
using ShellDeck.ServiceDefaults;
namespace ShellDeck;
public sealed class Program
{
    public static async Task Main(string[] args)
    {
        if (args is ["hash-password"])
        {
            // Read from stdin, never argv or a logged configuration value.
            string password = Console.ReadLine() ?? "";
            Console.WriteLine(PasswordHashing.Hash(password));
            return;
        }
        var builder = WebApplication.CreateSlimBuilder(args);
        builder.Services.AddSystemd();
        if (string.IsNullOrEmpty(builder.Configuration["urls"]))
            builder.WebHost.UseUrls("http://127.0.0.1:5128");
        builder.Services.AddSingleton(services =>
        {
            var settings = services.GetRequiredService<IConfiguration>()
                .GetSection("ShellDeck:Auth").Get<AuthSettings>() ?? new();
            settings.Validate();
            return settings;
        });
        builder.Services.AddSingleton(services =>
        {
            var pty = services.GetRequiredService<IConfiguration>().GetSection("ShellDeck:Shell").Get<PtySettings>() ?? new();
            pty.Validate();
            return pty;
        });
        builder.Services.AddSingleton<IPtyFactory, LinuxPtyFactory>();
        builder.Services.AddSingleton(services =>
        {
            var settings = services.GetRequiredService<IConfiguration>().GetSection("ShellDeck:Terminal").Get<TerminalSettings>() ?? new();
            settings.Validate(); return settings;
        });
        builder.Services.AddSingleton<TerminalSessions>();
        builder.Services.AddHostedService(services => services.GetRequiredService<TerminalSessions>());
        builder.Services.Configure<HostOptions>(o => o.ShutdownTimeout = TimeSpan.FromSeconds(15));
        builder.Services.AddSingleton(TimeProvider.System);
        builder.Services.AddSingleton<TokenService>();
        builder.AddServiceDefaults();
        builder.Services.ConfigureHttpJsonOptions(o => o.SerializerOptions.TypeInfoResolver = AppJsonContext.Default);
        builder.Services.AddAuthentication(TokenService.Scheme)
            .AddScheme<ShellDeckAuthOptions, ShellDeckAuthHandler>(TokenService.Scheme, _ => { });
        builder.Services.AddTransient<ShellDeckAuthHandler>();
        builder.Services.AddAuthorization();
        builder.Services.AddAntiforgery();
        builder.Services.AddOptions<AntiforgeryOptions>().Configure<AuthSettings>((o, settings) =>
        {
            o.HeaderName = "X-CSRF-TOKEN";
            o.Cookie = new ConfiguredCookieBuilder(settings.SecureCookies)
            {
                Name = settings.SecureCookies ? "__Host-ShellDeck-Csrf" : "ShellDeck-Csrf",
                HttpOnly = true, SameSite = SameSiteMode.Strict, Path = "/"
            };
        });
        builder.Services.AddRateLimiter(o =>
        {
            o.RejectionStatusCode = 429;
            o.OnRejected = (context, _) =>
            {
                context.HttpContext.Response.Headers.RetryAfter = "60";
                return ValueTask.CompletedTask;
            };
            o.AddFixedWindowLimiter("login", limiter =>
            {
                limiter.PermitLimit = 5; limiter.Window = TimeSpan.FromMinutes(1); limiter.QueueLimit = 0;
            });
        });
        var app = builder.Build();
        var settings = app.Services.GetRequiredService<AuthSettings>();
        app.Services.GetRequiredService<PtySettings>();
        app.Services.GetRequiredService<TerminalSettings>();
        RuntimeGuard.ValidateListeners(app.Configuration);
        app.UseWebSockets(new WebSocketOptions
        {
            // Allow heartbeat scheduling margin while meeting the 35-second detection target.
            KeepAliveInterval = TimeSpan.FromSeconds(10),
            KeepAliveTimeout = TimeSpan.FromSeconds(15)
        });
        app.Use(async (context, next) =>
        {
            if (context.Request.Path.StartsWithSegments("/api"))
            {
                context.Response.Headers.CacheControl = "no-store";
                if (HttpMethods.IsPost(context.Request.Method) || (HttpMethods.IsDelete(context.Request.Method) || HttpMethods.IsPatch(context.Request.Method)))
                {
                    if (context.Request.Headers.Origin.Count != 1
                        || context.Request.Headers.Origin[0] != settings.ExternalOrigin)
                    { context.Response.StatusCode = 403; return; }
                    long bodyLimit = HttpMethods.IsPost(context.Request.Method)
                        && context.Request.Path.StartsWithSegments("/api/terminals", out var remaining)
                        && remaining.Value is { } suffix && suffix.Split('/') is ["", var terminalId, "clipboard", "image"]
                        && terminalId.Length > 0 ? NativeImageClipboard.MaxBytes : 4096;
                    if (context.Request.ContentLength > bodyLimit) { context.Response.StatusCode = 413; return; }
                    var limit = context.Features.Get<IHttpMaxRequestBodySizeFeature>();
                    if (limit is { IsReadOnly: false }) limit.MaxRequestBodySize = bodyLimit;
                }
            }
            try { await next(context); }
            catch (BadHttpRequestException e) { context.Response.StatusCode = e.StatusCode; }
        });
        app.UseAuthentication();
        app.UseAuthorization();
        app.UseRateLimiter();
        app.Use(async (context, next) =>
        {
            if (context.Request.Path.StartsWithSegments("/api") && (HttpMethods.IsPost(context.Request.Method) || (HttpMethods.IsDelete(context.Request.Method) || HttpMethods.IsPatch(context.Request.Method))))
            {
                try { await context.RequestServices.GetRequiredService<IAntiforgery>().ValidateRequestAsync(context); }
                catch (AntiforgeryValidationException) { context.Response.StatusCode = 400; return; }
            }
            await next(context);
        });
        app.MapStaticAssets();
        app.MapDefaultEndpoints();
        app.MapAuthEndpoints();
        app.MapTerminalEndpoints();
        // Reserve API space: missing terminal endpoints must never return the SPA shell.
        app.Map("/api/{**path}", () => Results.NotFound());
        // Static assets carry their cache policy from the build manifest; the shell itself is
        // always revalidated so browsers discover new deployments and show the update prompt.
        app.MapFallbackToFile("index.html", new StaticFileOptions
        {
            OnPrepareResponse = context => context.Context.Response.Headers.CacheControl = "no-cache",
        });
        await app.RunAsync();
    }
}
