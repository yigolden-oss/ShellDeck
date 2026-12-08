using ShellDeck.Configuration;
using System.Net;
using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using ShellDeck.Auth;
using ShellDeck.Pty;
using ShellDeck.Terminal;
namespace ShellDeck.IntegrationTests;

public sealed class TerminalTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    public static bool NativeImagesAvailable
    {
        get { try { NativeImageClipboard.ValidateDependencies(); return true; } catch { return false; } }
    }
    [Fact(Skip = "Requires Xvfb and xclip on PATH.", SkipUnless = nameof(NativeImagesAvailable))]
    public async Task NativeImageUploadsRequireCurrentAttachmentAndPreserveClipboardAcrossReconnect()
    {
        await using var app = new Factory(nativeImages: true);
        using var http = await app.Http();
        string id = app.Create();
        byte[] png = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAIAAADZSiLoAAAAEElEQVR4nGP4z8AAQQxYWACPjgj4kWPEuQAAAABJRU5ErkJggg==");
        async Task<HttpResponseMessage> Upload(byte[] bytes, bool streamed = false)
        {
            using HttpContent content = streamed ? new UnknownLengthContent(bytes) : new ByteArrayContent(bytes);
            content.Headers.ContentType = new("image/png");
            return await http.PostAsync($"/api/terminals/{id}/clipboard/image", content, Ct);
        }
        using var socket = await app.Connect(id);
        string attachmentId = await AttachImage(socket);
        var lease = app.Manager.ClipboardAccess(app.Token, id, attachmentId);
        http.DefaultRequestHeaders.Add("X-Terminal-Attachment", lease.Attachment.Id);
        Assert.Equal(HttpStatusCode.NoContent, (await Upload(png)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Upload([1, 2, 3])).StatusCode);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, (await Upload(new byte[NativeImageClipboard.MaxBytes + 1])).StatusCode);
        // Valid-sized image data larger than the ordinary API limit reaches PNG validation.
        byte[] large = new byte[5000]; png.CopyTo(large, 0);
        Assert.Equal(HttpStatusCode.NoContent, (await Upload(large, streamed: true)).StatusCode);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, (await Upload(new byte[NativeImageClipboard.MaxBytes + 1], streamed: true)).StatusCode);
        await lease.Session.ImageUpload.WaitAsync(Ct);
        try { Assert.Equal(HttpStatusCode.Conflict, (await Upload(png)).StatusCode); }
        finally { lease.Session.ImageUpload.Release(); }
        http.DefaultRequestHeaders.Remove("X-CSRF-TOKEN");
        Assert.Equal(HttpStatusCode.BadRequest, (await Upload(png)).StatusCode);
        await app.Csrf(http);
        http.DefaultRequestHeaders.Remove("Cookie");
        Assert.Equal(HttpStatusCode.Unauthorized, (await Upload(png)).StatusCode);
        http.DefaultRequestHeaders.Add("Cookie", app.Cookie);
        http.DefaultRequestHeaders.Remove("Origin");
        Assert.Equal(HttpStatusCode.Forbidden, (await Upload(png)).StatusCode);
        http.DefaultRequestHeaders.Add("Origin", "https://localhost:8443");
        await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "refresh", Ct);
        await Detached(app);
        using var next = await app.Connect(id);
        string nextId = await AttachImage(next);
        Assert.Equal(HttpStatusCode.Conflict, (await Upload(png)).StatusCode);
        var nextLease = app.Manager.ClipboardAccess(app.Token, id, nextId);
        Assert.Same(lease.Clipboard, nextLease.Clipboard);
        Assert.NotEqual(lease.Attachment.Id, nextLease.Attachment.Id);
        http.DefaultRequestHeaders.Remove("X-Terminal-Attachment");
        http.DefaultRequestHeaders.Add("X-Terminal-Attachment", nextLease.Attachment.Id);
        Assert.Equal(HttpStatusCode.NoContent, (await Upload(png)).StatusCode);
        // A native clipboard upload does not itself type any input into the PTY.
        Assert.False(app.Fake.Last!.Input.Reader.TryRead(out _));
        using (var display = System.Diagnostics.Process.GetProcessById(lease.Clipboard.ProcessId))
        {
            Native.kill(display.Id, 15);
            await display.WaitForExitAsync(Ct);
        }
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await Upload(png)).StatusCode);
        await next.CloseAsync(WebSocketCloseStatus.NormalClosure, "done", Ct);
        await Detached(app);
        string authority = lease.Clipboard.Environment["XAUTHORITY"];
        await app.Manager.Delete(app.Token, id);
        Assert.False(File.Exists(authority));
    }
    [Fact]
    public async Task GuardsRejectBeforeAnyPtyLaunch()
    {
        await using var app = new Factory();
        using var http = app.CreateClient(new() { BaseAddress = new("https://localhost:8443") });
        Assert.Equal(HttpStatusCode.Unauthorized, (await http.GetAsync("/api/terminals", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await http.GetAsync("/api/terminals/missing/stream", Ct)).StatusCode);
        http.DefaultRequestHeaders.Add("Cookie", app.Cookie);
        Assert.Equal(HttpStatusCode.Forbidden, (await http.PostAsJsonAsync("/api/terminals", new { rows = 24, cols = 80 }, Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await http.DeleteAsync("/api/terminals/missing", Ct)).StatusCode);
        http.DefaultRequestHeaders.Add("Origin", "https://localhost:8443");
        Assert.Equal(HttpStatusCode.BadRequest, (await http.DeleteAsync("/api/terminals/missing", Ct)).StatusCode);
        foreach (string origin in new[] { "https://evil.example", "null", "", "https://localhost:8443, https://evil.example" })
            Assert.Contains("403", (await Assert.ThrowsAsync<InvalidOperationException>(() => app.Connect("missing", origin))).Message);
        Assert.Contains("400", (await Assert.ThrowsAsync<InvalidOperationException>(() => app.Connect("missing", protocol: false))).Message);
        Assert.Contains("404", (await Assert.ThrowsAsync<InvalidOperationException>(() => app.Connect("missing"))).Message);
        Assert.Equal(HttpStatusCode.NotFound, (await http.GetAsync("/api/terminal/stream", Ct)).StatusCode);
        Assert.Equal(0, app.Fake.Starts);
    }
    [Fact]
    public async Task InsecureCookieModeSupportsTerminalMutationsAndWebSocket()
    {
        await using var app = new Factory(secureCookies: false);
        using var http = await app.Http();
        var created = await http.PostAsJsonAsync("/api/terminals", new { rows = 24, cols = 80 }, Ct);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        using var json = JsonDocument.Parse(await created.Content.ReadAsStringAsync(Ct));
        string id = json.RootElement.GetProperty("id").GetString()!;
        Assert.Equal(HttpStatusCode.OK, (await http.PatchAsJsonAsync($"/api/terminals/{id}", new { title = "HTTP terminal" }, Ct)).StatusCode);
        using var socket = await app.Connect(id, "http://localhost:8443");
        await Send(socket, "{\"type\":\"attach\",\"rows\":24,\"cols\":80}");
        var ready = await Read(socket);
        Assert.Contains("ready", Encoding.UTF8.GetString(ready.Bytes));
        Assert.Equal(HttpStatusCode.NoContent, (await http.DeleteAsync($"/api/terminals/{id}", Ct)).StatusCode);
    }

    [Fact]
    public async Task HttpCreationListingDeletionAndLimits()
    {
        await using var app = new Factory(); using var http = await app.Http();
        Assert.Equal(HttpStatusCode.BadRequest, (await http.PostAsJsonAsync("/api/terminals", new { rows = 24, cols = 501 }, Ct)).StatusCode);
        var created = await http.PostAsJsonAsync("/api/terminals", new { rows = 24, cols = 80 }, Ct);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        using var json = JsonDocument.Parse(await created.Content.ReadAsStringAsync(Ct));
        string id = json.RootElement.GetProperty("id").GetString()!;
        Assert.Equal(HttpStatusCode.Conflict, (await http.PostAsJsonAsync("/api/terminals", new { rows = 24, cols = 80 }, Ct)).StatusCode);
        Assert.Contains(id, await http.GetStringAsync("/api/terminals", Ct));
        http.DefaultRequestHeaders.Remove("X-CSRF-TOKEN");
        Assert.Equal(HttpStatusCode.BadRequest, (await http.DeleteAsync($"/api/terminals/{id}", Ct)).StatusCode);
        Assert.False(app.Fake.Last!.StopRequested.Task.IsCompleted);
        await app.Csrf(http);
        Assert.Equal(HttpStatusCode.NoContent, (await http.DeleteAsync($"/api/terminals/{id}", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await http.DeleteAsync($"/api/terminals/{id}", Ct)).StatusCode);
        Assert.Equal("[]", await http.GetStringAsync("/api/terminals", Ct));
        app.Fake.FailStart = true;
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await http.PostAsJsonAsync("/api/terminals", new { rows = 24, cols = 80 }, Ct)).StatusCode);
        Assert.Empty(app.Manager.List());
    }
    [Fact]
    public async Task DetachedOutputReplaysBeforeLiveAndSamePtyReceivesInput()
    {
        await using var app = new Factory(); string id = app.Create(); var pty = app.Fake.Last!;
        pty.Emit("before");
        using (var socket = await app.Connect(id))
        {
            Assert.Equal("before", await Attach(socket));
            await socket.SendAsync(new byte[] { 0xe9 }, WebSocketMessageType.Binary, false, Ct);
            await socket.SendAsync(new byte[] { 0x9b, 0xaa }, WebSocketMessageType.Binary, true, Ct);
            Assert.Equal(new byte[] { 0xe9, 0x9b, 0xaa }, await pty.Input.Reader.ReadAsync(Ct));
            await Send(socket, "{\"type\":\"resize\",\"cols\":120,\"rows\":40}");
            Assert.Equal((40, 120), await pty.Sizes.Reader.ReadAsync(Ct));
            await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "refresh", Ct);
        }
        await Detached(app); Assert.False(pty.StopRequested.Task.IsCompleted);
        pty.Emit("detached");
        using var next = await app.Connect(id);
        Assert.Equal("beforedetached", await Attach(next));
        Assert.Equal(1, app.Fake.Starts);
        pty.Emit("live"); Assert.Equal("live", await Text(next));
        pty.Finish(7, "LAST_MARKER");
        Assert.Equal("LAST_MARKER", await Text(next));
        Assert.Contains("\"exitCode\":7", await Text(next));
        Assert.Equal(WebSocketMessageType.Close, (await Read(next)).Type);
        Assert.Equal(WebSocketCloseStatus.NormalClosure, next.CloseStatus);
        await Empty(app);
    }
    [Fact]
    public async Task ReplayFlowControlAndTruncationAreBounded()
    {
        await using var app = new Factory(); string id = app.Create();
        for (int i = 0; i < 100; i++) app.Fake.Last!.Emit(new string('x', 16384));
        using var socket = await app.Connect(id);
        await Send(socket, "{\"type\":\"attach\",\"cols\":80,\"rows\":24}");
        string ready = await Text(socket);
        using var metadata = JsonDocument.Parse(ready);
        int expected = metadata.RootElement.GetProperty("restoreBytes").GetInt32();
        Assert.Contains("\"restoreKind\":\"snapshot\"", ready);
        int count = 0;
        while (true)
        {
            var frame = await Read(socket);
            if (frame.Type == WebSocketMessageType.Text) { Assert.Contains("restore_complete", Encoding.UTF8.GetString(frame.Bytes)); break; }
            Assert.InRange(frame.Bytes.Length, 1, 16384); count += frame.Bytes.Length;
        }
        Assert.Equal(expected, count); Assert.InRange(count, 1, TerminalSnapshotExporter.MaximumBytes);
        Assert.False(app.Fake.Last!.StopRequested.Task.IsCompleted);
    }
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task DetachedFullScreenSnapshotSurvivesRawRingEvictionAndResize(bool shaped)
    {
        await using var app = new Factory(trafficShaping: shaped); string id = app.Create();
        var pty = app.Fake.Last!;
        pty.Emit("\u001b[?1049h\u001b[2J\u001b[HHEADER_KEPT");
        for (int i = 0; i < 6000; i++) pty.Emit($"\u001b[3;1Hcounter={i:D5}");
        using (var socket = await app.Connect(id, shaped: shaped))
        {
            string screen = await Attach(socket);
            Assert.Contains("HEADER_KEPT", screen); Assert.Contains("counter=05999", screen);
            await Send(socket, "{\"type\":\"resize\",\"rows\":40,\"cols\":120}");
            Assert.Equal((40, 120), await pty.Sizes.Reader.ReadAsync(Ct));
            await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "refresh", Ct);
        }
        await Detached(app);
        pty.Emit("\u001b[4;1HDETACHED_CHANGE");
        using var next = await app.Connect(id, shaped: shaped);
        string restored = await Attach(next);
        Assert.Contains("HEADER_KEPT", restored); Assert.Contains("DETACHED_CHANGE", restored);
        Assert.Equal(1, app.Fake.Starts); Assert.False(pty.StopRequested.Task.IsCompleted);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task UnrestorableParserStateUsesExplicitBoundedFallback(bool shaped)
    {
        await using var app = new Factory(trafficShaping: shaped); string id = app.Create();
        app.Fake.Last!.Emit("\u001b]2;" + new string('a', 65536));
        using var socket = await app.Connect(id, shaped: shaped);
        await Send(socket, "{\"type\":\"attach\",\"rows\":24,\"cols\":80}");
        string ready = await Text(socket);
        Assert.Contains("\"restoreKind\":\"recent_output\"", ready);
        Assert.Contains("\"restoreBytes\":65536", ready);
        int count = 0;
        while (true)
        {
            var frame = await Read(socket);
            if (frame.Type == WebSocketMessageType.Text)
            { Assert.Contains("restore_complete", Encoding.UTF8.GetString(frame.Bytes)); break; }
            count += frame.Bytes.Length;
        }
        Assert.Equal(65536, count); Assert.False(app.Fake.Last!.StopRequested.Task.IsCompleted);
    }
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CompetingAttachmentAndHandshakeTimeoutDoNotStopShell(bool shaped)
    {
        await using var app = new Factory(trafficShaping: shaped); string id = app.Create();
        using var socket = await app.Connect(id, shaped: shaped);
        Assert.Contains("409", (await Assert.ThrowsAsync<InvalidOperationException>(() => app.Connect(id, shaped: shaped))).Message);
        Assert.Contains("invalid_message", await Text(socket, 8));
        Assert.Equal(WebSocketMessageType.Close, (await Read(socket)).Type);
        await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "ack", Ct);
        await Detached(app);
        Assert.False(app.Fake.Last!.StopRequested.Task.IsCompleted);
        using var next = await app.Connect(id, shaped: shaped); await Attach(next);
    }
    [Theory]
    [InlineData("{\"type\":\"attach\",\"cols\":80,\"rows\":24}", 1008)]
    [InlineData("{\"type\":\"resize\",\"cols\":501,\"rows\":24}", 1008)]
    [InlineData("{\"type\":\"ack\",\"bytes\":1}", 1008)]
    public async Task InvalidControlsDetachWithoutTerminating(string control, int code)
    {
        await using var app = new Factory(); string id = app.Create(); using var socket = await app.Connect(id);
        await Attach(socket); await Send(socket, control);
        Assert.Contains("invalid_message", await Text(socket));
        Assert.Equal(WebSocketMessageType.Close, (await Read(socket)).Type);
        Assert.Equal((WebSocketCloseStatus)code, socket.CloseStatus);
        Assert.False(app.Fake.Last!.StopRequested.Task.IsCompleted);
    }
    [Fact]
    public async Task OversizedFragmentedInputNeverReachesPty()
    {
        await using var app = new Factory(); using var socket = await app.Connect(app.Create()); await Attach(socket);
        await socket.SendAsync(new byte[16384], WebSocketMessageType.Binary, false, Ct);
        await socket.SendAsync(new byte[1], WebSocketMessageType.Binary, true, Ct);
        Assert.Contains("message_too_large", await Text(socket));
        Assert.Equal(WebSocketMessageType.Close, (await Read(socket)).Type);
        Assert.Equal(WebSocketCloseStatus.MessageTooBig, socket.CloseStatus);
        Assert.False(app.Fake.Last!.Input.Reader.TryRead(out _));
    }
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task LogoutRevokesAccessButAllowsNewLoginToReattach(bool shaped)
    {
        await using var app = new Factory(trafficShaping: shaped); string id = app.Create();
        using var socket = await app.Connect(id, shaped: shaped); await Attach(socket);
        using var http = await app.Http();
        http.DefaultRequestHeaders.Remove("X-CSRF-TOKEN");
        Assert.Equal(HttpStatusCode.BadRequest, (await http.PostAsync("/api/auth/logout", null, Ct)).StatusCode);
        await app.Csrf(http);
        Assert.Equal(HttpStatusCode.NoContent, (await http.PostAsync("/api/auth/logout", null, Ct)).StatusCode);
        Assert.Contains("logged_out", await Text(socket));
        Assert.Equal(WebSocketMessageType.Close, (await Read(socket)).Type);
        await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "ack", Ct);
        Assert.False(app.Fake.Last!.StopRequested.Task.IsCompleted);
        Assert.Equal(HttpStatusCode.Unauthorized, (await http.GetAsync("/api/terminals", Ct)).StatusCode);
        await Detached(app); app.RefreshCookie();
        using var next = await app.Connect(id, shaped: shaped); await Attach(next); Assert.Equal(1, app.Fake.Starts);
    }
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task LogoutAlsoRevokesTheFinalOutputDrainAfterShellExit(bool shaped)
    {
        await using var app = new Factory(trafficShaping: shaped); string id = app.Create();
        using var socket = await app.Connect(id, shaped: shaped); await Attach(socket);
        app.Fake.Last!.Finish(0, "final output");
        Assert.Equal(WebSocketMessageType.Binary, (await Read(socket, ack: false)).Type);
        await Until(() => app.Manager.List() is [{ State: "closing" }]);
        Assert.Throws<TerminalBusyException>(() => app.Create());
        app.Services.GetRequiredService<TokenService>().RevokeAll();
        Assert.Contains("logged_out", await Text(socket));
        Assert.Equal(WebSocketMessageType.Close, (await Read(socket)).Type);
        await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "ack", Ct);
        await Empty(app);
    }
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ExpiryDetachesWithoutStoppingShell(bool shaped)
    {
        await using var app = new Factory(trafficShaping: shaped); string id = app.Create();
        app.Clock.Now += TimeSpan.FromHours(8) - TimeSpan.FromSeconds(1);
        using var socket = await app.Connect(id, shaped: shaped); await Attach(socket);
        Assert.Contains("auth_expired", await Text(socket, 4));
        Assert.Equal(WebSocketMessageType.Close, (await Read(socket)).Type);
        Assert.False(app.Fake.Last!.StopRequested.Task.IsCompleted);
    }
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task OutputPipelinesWithinCreditWindowAndExitWaitsForAcknowledgments(bool shaped)
    {
        await using var app = new Factory(trafficShaping: shaped); using var socket = await app.Connect(app.Create(), shaped: shaped); await Attach(socket);
        // A redraw larger than the window: four chunks must arrive without any ACK.
        string redraw = string.Concat(Enumerable.Range(0, 5).Select(i => new string((char)('A' + i), 16384)));
        app.Fake.Last!.Emit(redraw);
        for (int i = 0; i < 4; i++)
        {
            var chunk = await Read(socket, ack: false);
            Assert.Equal(WebSocketMessageType.Binary, chunk.Type);
            Assert.Equal(new string((char)('A' + i), 16384), Encoding.UTF8.GetString(chunk.Bytes));
        }
        var next = Read(socket, ack: false);
        await Task.Delay(100, Ct); // Hold acknowledgments to simulate a delayed client.
        Assert.False(next.IsCompleted);
        await Send(socket, "{\"type\":\"ack\",\"bytes\":16384}");
        Assert.Equal(new string('E', 16384), Encoding.UTF8.GetString((await next).Bytes));
        app.Fake.Last.Finish(0, "");
        var exit = Read(socket, ack: false);
        await Task.Delay(100, Ct);
        Assert.False(exit.IsCompleted);
        await Send(socket, "{\"type\":\"ack\",\"bytes\":65536}");
        Assert.Contains("\"type\":\"exit\"", Encoding.UTF8.GetString((await exit).Bytes));
    }
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RedrawContinuesWithDelayedAcknowledgments(bool shaped)
    {
        await using var app = new Factory(trafficShaping: shaped); using var socket = await app.Connect(app.Create(), shaped: shaped); await Attach(socket);
        string redraw = "\u001b[?1049h\u001b[2J\u001b[H" + new string('x', 65500) + "\u001b[?1049l";
        int pending = 0;
        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        var acknowledgments = AcknowledgeWithLatency();
        try
        {
            var elapsed = System.Diagnostics.Stopwatch.StartNew();
            app.Fake.Last!.Emit(redraw);
            var received = new StringBuilder();
            int frames = 0;
            double firstFrameMs = 0;
            while (received.Length < redraw.Length)
            {
                var chunk = await Read(socket, ack: false);
                Assert.Equal(WebSocketMessageType.Binary, chunk.Type);
                if (frames == 0) firstFrameMs = elapsed.Elapsed.TotalMilliseconds;
                received.Append(Encoding.UTF8.GetString(chunk.Bytes));
                Interlocked.Add(ref pending, chunk.Bytes.Length);
                frames++;
            }
            elapsed.Stop();
            Assert.Equal(redraw, received.ToString());
            TestContext.Current.TestOutputHelper!.WriteLine($"Redraw received: {frames} frames, {received.Length} bytes, {elapsed.Elapsed.TotalMilliseconds:F1} ms total, {elapsed.Elapsed.TotalMilliseconds - firstFrameMs:F1} ms first-to-last frame with 100 ms ACK delay.");
            await acknowledgments;
        }
        finally
        {
            await lifetime.CancelAsync();
            try { await acknowledgments; } catch (OperationCanceledException) when (lifetime.IsCancellationRequested) { }
        }
        async Task AcknowledgeWithLatency()
        {
            int total = 0;
            while (total < redraw.Length)
            {
                await Task.Delay(100, lifetime.Token);
                int bytes = Interlocked.Exchange(ref pending, 0);
                if (bytes == 0) continue;
                await Send(socket, $"{{\"type\":\"ack\",\"bytes\":{bytes}}}");
                total += bytes;
            }
        }
    }
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RestorationPipelinesButCompletionWaitsForAllAcknowledgments(bool shaped)
    {
        await using var app = new Factory(trafficShaping: shaped); string id = app.Create();
        app.Fake.Last!.Emit(string.Concat(Enumerable.Range(0, 300).Select(i => $"{i:D4} {new string('x', 65)}\r\n")));
        using var socket = await app.Connect(id, shaped: shaped);
        await Send(socket, "{\"type\":\"attach\",\"cols\":80,\"rows\":24}");
        using var ready = JsonDocument.Parse(await Text(socket));
        int bytes = ready.RootElement.GetProperty("restoreBytes").GetInt32();
        Assert.InRange(bytes, 16385, 65536);
        int received = 0;
        while (received < bytes)
        {
            var chunk = await Read(socket, ack: false);
            Assert.Equal(WebSocketMessageType.Binary, chunk.Type);
            received += chunk.Bytes.Length;
        }
        Assert.Equal(bytes, received);
        var complete = Read(socket, ack: false);
        await Send(socket, $"{{\"type\":\"ack\",\"bytes\":{bytes - 1}}}");
        await Task.Delay(100, Ct);
        Assert.False(complete.IsCompleted);
        await Send(socket, "{\"type\":\"ack\",\"bytes\":1}");
        Assert.Contains("restore_complete", Encoding.UTF8.GetString((await complete).Bytes));
    }
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SlowOutputClientIsDetachedButShellKeepsRunning(bool shaped)
    {
        await using var app = new Factory(trafficShaping: shaped); using var socket = await app.Connect(app.Create(), shaped: shaped); await Attach(socket);
        app.Fake.Last!.Emit("not acknowledged");
        Assert.Equal(WebSocketMessageType.Binary, (await Read(socket, ack: false)).Type);
        Assert.Contains("slow_client", await Text(socket, 8));
        Assert.Equal(WebSocketMessageType.Close, (await Read(socket)).Type);
        Assert.False(app.Fake.Last.StopRequested.Task.IsCompleted);
    }
    [Fact]
    public async Task ReceiveRemainsResponsiveDuringStalledInput()
    {
        await using var app = new Factory(); using var socket = await app.Connect(app.Create()); await Attach(socket);
        app.Fake.Last!.StallInput = true;
        await socket.SendAsync(new byte[] { 65 }, WebSocketMessageType.Binary, true, Ct);
        await app.Fake.Last.Input.Reader.ReadAsync(Ct);
        await Send(socket, "{\"type\":\"invalid\",\"cols\":80,\"rows\":24}");
        Assert.Contains("invalid_message", await Text(socket));
        Assert.False(app.Fake.Last.StopRequested.Task.IsCompleted);
        app.Fake.Last.Unstall.TrySetResult();
    }
    [Fact]
    public async Task CleanupRetainsCapacityUntilConfirmedAndFailureRemainsUnavailable()
    {
        await using var app = new Factory(); string id = app.Create(); var pty = app.Fake.Last!;
        pty.BlockCleanup = true;
        Task deleting = app.Manager.Delete(app.Token, id);
        await pty.StopRequested.Task.WaitAsync(TimeSpan.FromSeconds(3), Ct);
        Assert.Throws<TerminalBusyException>(() => app.Create());
        Assert.False(deleting.IsCompleted); pty.AllowCleanup(); await deleting;
        Assert.Empty(app.Manager.List());
        string next = app.Create(); app.Fake.Last!.FailCleanup = true;
        await Assert.ThrowsAsync<IOException>(() => app.Manager.Delete(app.Token, next));
        await Until(() => app.Manager.List()[0].State == "failed");
        Assert.Throws<TerminalBusyException>(() => app.Create());
    }
    [Fact]
    public async Task FiftyExitLogoutDeleteRacesHaveOneCleanupAndReleaseCapacity()
    {
        await using var app = new Factory();
        for (int i = 0; i < 50; i++)
        {
            app.RefreshCookie(); string id = app.Create(); var pty = app.Fake.Last!;
            Task exit = Task.Run(() => pty.Finish(0, "done"), Ct);
            Task logout = Task.Run(() => app.Services.GetRequiredService<TokenService>().RevokeAll(), Ct);
            try { await app.Manager.Delete(app.Token, id); } catch (UnauthorizedAccessException) { }
            await Task.WhenAll(exit, logout); await Empty(app);
        }
        Assert.Equal(50, app.Fake.Starts);
    }
    [Fact]
    public async Task ConcurrentCreationReservesOnlyOnePtyAndRevokedMutationsAreRejected()
    {
        await using var app = new Factory();
        var manager = app.Manager; string token = app.Token;
        async Task<string?> Create() => await Task.Run(() =>
        {
            try { return manager.Create(token, 24, 80).Id; }
            catch (TerminalBusyException) { return null; }
        }, Ct);
        var results = await Task.WhenAll(Create(), Create());
        string id = Assert.Single(results, id => id is not null)!;
        Assert.Equal(1, app.Fake.Starts);
        app.Services.GetRequiredService<TokenService>().RevokeAll();
        Assert.Throws<UnauthorizedAccessException>(() => manager.Create(token, 24, 80));
        Assert.Throws<UnauthorizedAccessException>(() => manager.Attach(token, id));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => manager.Delete(token, id));
        Assert.False(app.Fake.Last!.StopRequested.Task.IsCompleted);
    }
    [Fact]
    public async Task DetachCancelsPendingInputBeforeAnotherAttachmentCanWrite()
    {
        await using var app = new Factory(); string id = app.Create(); var pty = app.Fake.Last!;
        using var first = await app.Connect(id); await Attach(first); pty.StallInput = true;
        await first.SendAsync(new byte[] { 65 }, WebSocketMessageType.Binary, true, Ct);
        Assert.Equal(new byte[] { 65 }, await pty.Input.Reader.ReadAsync(Ct));
        await first.CloseAsync(WebSocketCloseStatus.NormalClosure, "detach", Ct);
        await Detached(app); Assert.False(pty.StopRequested.Task.IsCompleted);
        pty.StallInput = false;
        using var second = await app.Connect(id); await Attach(second);
        await second.SendAsync(new byte[] { 66 }, WebSocketMessageType.Binary, true, Ct);
        Assert.Equal(new byte[] { 66 }, await pty.Input.Reader.ReadAsync(Ct));
    }
    [Fact]
    public async Task ApplicationTitlesAreListedRestoredAndOverriddenByManualRename()
    {
        await using var app = new Factory();
        using var http = await app.Http();
        string id = app.Create(); var pty = app.Fake.Last!;
        pty.Emit("\u001b]2;Detached title 🐚\a");
        // Discard the OSC from the fallback ring without discarding session metadata.
        pty.Emit(new string('x', 70000));
        using (var list = JsonDocument.Parse(await http.GetStringAsync("/api/terminals", Ct)))
        {
            var info = list.RootElement[0];
            Assert.Equal("Detached title 🐚", info.GetProperty("title").GetString());
            Assert.Equal("Terminal 1", info.GetProperty("defaultTitle").GetString());
            Assert.False(info.GetProperty("isTitleCustom").GetBoolean());
        }
        using (var socket = await app.Connect(id))
        {
            await Send(socket, """{"type":"attach","rows":24,"cols":80}""");
            using var ready = JsonDocument.Parse(await Text(socket));
            Assert.Equal("Detached title 🐚", ready.RootElement.GetProperty("title").GetString());
            Assert.False(ready.RootElement.GetProperty("isTitleCustom").GetBoolean());
            while ((await Read(socket)).Type == WebSocketMessageType.Binary) { }
        }
        await Detached(app);
        Assert.Equal(HttpStatusCode.OK, (await http.PatchAsJsonAsync($"/api/terminals/{id}", new { title = "Pinned" }, Ct)).StatusCode);
        pty.Emit("\u001b]0;New automatic title\a");
        using var reconnected = await app.Connect(id);
        await Send(reconnected, """{"type":"attach","rows":24,"cols":80}""");
        using var restored = JsonDocument.Parse(await Text(reconnected));
        Assert.Equal("Pinned", restored.RootElement.GetProperty("title").GetString());
        Assert.True(restored.RootElement.GetProperty("isTitleCustom").GetBoolean());
        while ((await Read(reconnected)).Type == WebSocketMessageType.Binary) { }
    }

    [Fact]
    public async Task MultipleSessionsHaveIndependentReplayInputResizeAndDeletion()
    {
        await using var app = new Factory(2);
        string firstId = app.Create(); var firstPty = app.Fake.Last!;
        string secondId = app.Create(); var secondPty = app.Fake.Last!;
        firstPty.Emit("first"); secondPty.Emit("second");
        using var first = await app.Connect(firstId);
        using var second = await app.Connect(secondId);
        Assert.Equal("first", await Attach(first)); Assert.Equal("second", await Attach(second));
        Assert.Contains("409", (await Assert.ThrowsAsync<InvalidOperationException>(() => app.Connect(firstId))).Message);
        await first.SendAsync(new byte[] { 65 }, WebSocketMessageType.Binary, true, Ct);
        await second.SendAsync(new byte[] { 66 }, WebSocketMessageType.Binary, true, Ct);
        Assert.Equal(new byte[] { 65 }, await firstPty.Input.Reader.ReadAsync(Ct));
        Assert.Equal(new byte[] { 66 }, await secondPty.Input.Reader.ReadAsync(Ct));
        await Send(first, """{"type":"resize","rows":30,"cols":90}""");
        Assert.Equal((30, 90), await firstPty.Sizes.Reader.ReadAsync(Ct));
        Assert.False(secondPty.Sizes.Reader.TryRead(out _));
        var deletion = app.Manager.Delete(app.Token, firstId);
        await Read(first); await first.CloseAsync(WebSocketCloseStatus.NormalClosure, "done", Ct);
        await deletion;
        Assert.Equal(secondId, Assert.Single(app.Manager.List()).Id);
        Assert.False(secondPty.StopRequested.Task.IsCompleted);
        secondPty.Emit("still running"); Assert.Equal("still running", await Text(second));
    }
    [Fact]
    public async Task CapacityReservationAndFailedCleanupArePerSession()
    {
        await using var app = new Factory(3);
        app.Fake.FailStart = true;
        Assert.Throws<IOException>(() => app.Create());
        app.Fake.FailStart = false;
        string failed = app.Create(); var failedPty = app.Fake.Last!; failedPty.FailCleanup = true;
        await Assert.ThrowsAsync<IOException>(() => app.Manager.Delete(app.Token, failed));
        await Until(() => app.Manager.List().Any(info => info.State == "failed"));
        var token = app.Token;
        var results = await Task.WhenAll(Enumerable.Range(0, 8).Select(_ => Task.Run(() =>
        {
            try { return app.Manager.Create(token, 24, 80).Id; }
            catch (TerminalBusyException) { return null; }
        }, Ct)));
        Assert.Equal(2, results.Count(id => id is not null));
        Assert.Equal(3, app.Manager.List().Length);
        string healthy = results.First(id => id is not null)!;
        await app.Manager.Delete(token, healthy);
        Assert.NotEqual(healthy, app.Create());
        Assert.Contains(app.Manager.List(), info => info.Id == failed && info.State == "failed");
    }
    [Fact]
    public async Task RenameValidatesAndUsesMutationGuards()
    {
        await using var app = new Factory(2);
        string id = app.Create(); string other = app.Create();
        using var http = await app.Http();
        var renamed = await http.PatchAsJsonAsync($"/api/terminals/{id}", new { title = "  Build 雪  " }, Ct);
        Assert.Equal(HttpStatusCode.OK, renamed.StatusCode);
        Assert.Equal("Build 雪", app.Manager.List().Single(info => info.Id == id).Title);
        Assert.Equal("Terminal 2", app.Manager.List().Single(info => info.Id == other).Title);
        foreach (string? title in new string?[] { null, "", " ", "bad\nname", "\nname", new('x', 81) })
            Assert.Equal(HttpStatusCode.BadRequest, (await http.PatchAsJsonAsync($"/api/terminals/{id}", new { title }, Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await http.PatchAsJsonAsync("/api/terminals/missing", new { title = "Name" }, Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.UnsupportedMediaType, (await http.PatchAsync($"/api/terminals/{id}", new StringContent("title"), Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, (await http.PatchAsJsonAsync($"/api/terminals/{id}", new { title = new string('x', 5000) }, Ct)).StatusCode);
        http.DefaultRequestHeaders.Remove("X-CSRF-TOKEN");
        Assert.Equal(HttpStatusCode.BadRequest, (await http.PatchAsJsonAsync($"/api/terminals/{id}", new { title = "Rejected" }, Ct)).StatusCode);
        await app.Csrf(http); http.DefaultRequestHeaders.Remove("Origin");
        Assert.Equal(HttpStatusCode.Forbidden, (await http.PatchAsJsonAsync($"/api/terminals/{id}", new { title = "Rejected" }, Ct)).StatusCode);
        http.DefaultRequestHeaders.Add("Origin", "https://localhost:8443");
        app.Services.GetRequiredService<TokenService>().RevokeAll();
        Assert.Equal(HttpStatusCode.Unauthorized, (await http.PatchAsJsonAsync($"/api/terminals/{id}", new { title = "Rejected" }, Ct)).StatusCode);
        Assert.Equal("Build 雪", app.Manager.List().Single(info => info.Id == id).Title);
    }
    [Fact]
    public async Task LogoutDetachesEverySessionAndShutdownStillStopsAllAfterFailure()
    {
        await using var app = new Factory(3);
        string firstId = app.Create(); var firstPty = app.Fake.Last!;
        string secondId = app.Create(); var secondPty = app.Fake.Last!;
        using var first = await app.Connect(firstId); await Attach(first);
        using var second = await app.Connect(secondId); await Attach(second);
        app.Services.GetRequiredService<TokenService>().RevokeAll();
        Assert.Contains("logged_out", await Text(first)); Assert.Contains("logged_out", await Text(second));
        await first.CloseAsync(WebSocketCloseStatus.NormalClosure, "done", Ct);
        await second.CloseAsync(WebSocketCloseStatus.NormalClosure, "done", Ct);
        await Until(() => app.Manager.List().All(info => !info.Attached));
        Assert.Equal(2, app.Manager.List().Length);
        Assert.False(firstPty.StopRequested.Task.IsCompleted); Assert.False(secondPty.StopRequested.Task.IsCompleted);
        firstPty.FailCleanup = true;
        await app.Manager.StopAsync(Ct);
        Assert.True(firstPty.StopRequested.Task.IsCompleted); Assert.True(secondPty.StopRequested.Task.IsCompleted);
        Assert.Equal(firstId, Assert.Single(app.Manager.List()).Id);
        app.RefreshCookie();
        Assert.Throws<TerminalBusyException>(() => app.Create());
    }
    [Fact]
    public async Task RenameRejectsClosingSessionAndDeletionIsShared()
    {
        await using var app = new Factory(2);
        string id = app.Create(); var pty = app.Fake.Last!; pty.BlockCleanup = true;
        var first = app.Manager.Delete(app.Token, id);
        Assert.Same(first, app.Manager.Delete(app.Token, id));
        Assert.Throws<TerminalBusyException>(() => app.Manager.Rename(app.Token, id, "Name"));
        string other = app.Create();
        pty.AllowCleanup(); await first;
        Assert.Equal(other, Assert.Single(app.Manager.List()).Id);
    }
    [Fact]
    public async Task MultiSessionExitDeleteAndLogoutRaceKeepsUnrelatedShell()
    {
        await using var app = new Factory(3);
        for (int iteration = 0; iteration < 10; iteration++)
        {
            app.RefreshCookie();
            string first = app.Create(); var firstPty = app.Fake.Last!;
            string second = app.Create();
            string survivor = app.Create(); var survivorPty = app.Fake.Last!;
            string token = app.Token;
            await Task.WhenAll(
                Task.Run(() => firstPty.Finish(0, "final"), Ct),
                Task.Run(async () =>
                {
                    try { await app.Manager.Delete(token, second); }
                    catch (UnauthorizedAccessException) { }
                }, Ct),
                Task.Run(() => app.Services.GetRequiredService<TokenService>().RevokeAll(), Ct));
            app.RefreshCookie();
            await app.Manager.Delete(app.Token, second);
            await Until(() => app.Manager.List().All(info => info.Id != first));
            Assert.Equal(survivor, Assert.Single(app.Manager.List()).Id);
            Assert.False(survivorPty.StopRequested.Task.IsCompleted);
            await app.Manager.Delete(app.Token, survivor);
            Assert.Empty(app.Manager.List());
        }
    }
    [Fact]
    public async Task ShapedInputCoverFragmentationPasteAndResizePreservePtyBytes()
    {
        await using var app = new Factory(trafficShaping: true); string id = app.Create(); var pty = app.Fake.Last!;
        using var socket = await app.Connect(id, shaped: true);
        await socket.SendAsync(ShapedEnvelope.Encode(0, []), WebSocketMessageType.Binary, true, Ct);
        await Attach(socket);
        byte[] input = [0xe9, 0x9b, 0xaa, 3, 13, 27];
        var envelope = ShapedEnvelope.Encode(1, input);
        await socket.SendAsync(envelope[..3], WebSocketMessageType.Binary, false, Ct);
        await socket.SendAsync(envelope[3..], WebSocketMessageType.Binary, true, Ct);
        Assert.Equal(input, await pty.Input.Reader.ReadAsync(Ct));
        await socket.SendAsync(ShapedEnvelope.Encode(0, []), WebSocketMessageType.Binary, true, Ct);
        byte[] paste = Enumerable.Repeat((byte)'p', 16384).ToArray();
        await socket.SendAsync(ShapedEnvelope.Encode(1, paste), WebSocketMessageType.Binary, true, Ct);
        Assert.Equal(paste, await pty.Input.Reader.ReadAsync(Ct));
        await Send(socket, "{\"type\":\"resize\",\"cols\":120,\"rows\":40}");
        Assert.Equal((40, 120), await pty.Sizes.Reader.ReadAsync(Ct));
        pty.Emit("雪\u001b[31mred\u001b[0m");
        Assert.Equal("雪\u001b[31mred\u001b[0m", await Text(socket));
        Assert.False(pty.Input.Reader.TryRead(out _)); Assert.False(pty.StopRequested.Task.IsCompleted);
    }

    [Theory]
    [InlineData("kind", 1008)] [InlineData("length", 1008)] [InlineData("text", 1008)]
    [InlineData("control", 1008)] [InlineData("oversized", 1009)]
    public async Task MalformedShapedMessagesDetachBeforeReachingPty(string mode, int code)
    {
        await using var app = new Factory(trafficShaping: true); string id = app.Create();
        using var socket = await app.Connect(id, shaped: true); await Attach(socket);
        if (mode == "text") await socket.SendAsync("{}"u8.ToArray(), WebSocketMessageType.Text, true, Ct);
        else if (mode == "oversized")
        {
            await socket.SendAsync(new byte[32768], WebSocketMessageType.Binary, false, Ct);
            await socket.SendAsync(new byte[1], WebSocketMessageType.Binary, true, Ct);
        }
        else
        {
            byte[] envelope = mode == "control" ? ShapedEnvelope.Encode(2, new byte[1025]) : ShapedEnvelope.Encode(1, [65]);
            if (mode == "kind") envelope[0] = 3;
            if (mode == "length") System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(envelope.AsSpan(1), uint.MaxValue);
            await socket.SendAsync(envelope, WebSocketMessageType.Binary, true, Ct);
        }
        Assert.Contains(code == 1009 ? "message_too_large" : "invalid_message", await Text(socket));
        Assert.Equal(WebSocketMessageType.Close, (await Read(socket)).Type); Assert.Equal((WebSocketCloseStatus)code, socket.CloseStatus);
        Assert.False(app.Fake.Last!.Input.Reader.TryRead(out _)); Assert.False(app.Fake.Last.StopRequested.Task.IsCompleted);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ServerConfigurationSelectsAndEnforcesTransport(bool shaped)
    {
        await using var app = new Factory(trafficShaping: shaped); string id = app.Create();
        Assert.Contains("400", (await Assert.ThrowsAsync<InvalidOperationException>(() => app.Connect(id, shaped: !shaped))).Message);
        Assert.False(app.Manager.List().Single().Attached);
        using var socket = await app.Connect(id, shaped: !shaped, offerBoth: true);
        Assert.Equal(shaped ? ShapedEnvelope.Subprotocol : TerminalProtocol.Subprotocol, socket.SubProtocol);
        await Attach(socket);
    }

    private static Task Detached(Factory app) => Until(() => app.Manager.List() is [{ Attached: false }]);
    private static Task Empty(Factory app) => Until(() => app.Manager.List().Length == 0);
    private static async Task Until(Func<bool> predicate)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(Ct); deadline.CancelAfter(TimeSpan.FromSeconds(8));
        while (!predicate()) await Task.Delay(10, deadline.Token);
    }
    private static async Task<string> Attach(WebSocket socket)
    {
        if (socket.SubProtocol == ShapedEnvelope.Subprotocol)
            await Send(socket, "{\"type\":\"attach\",\"cols\":80,\"rows\":24}");
        else
        {
            await socket.SendAsync(Encoding.UTF8.GetBytes("{\"type\":\"attach\",\"cols\":"), WebSocketMessageType.Text, false, Ct);
            await socket.SendAsync(Encoding.UTF8.GetBytes("80,\"rows\":24}"), WebSocketMessageType.Text, true, Ct);
        }
        string ready = await Text(socket);
        Assert.Contains("ready", ready);
        using var metadata = JsonDocument.Parse(ready);
        using var display = new Devolutions.Terminal.Core.TerminalEngine(
            metadata.RootElement.GetProperty("cols").GetInt32(), metadata.RootElement.GetProperty("rows").GetInt32(), 1000);
        while (true)
        {
            var message = await Read(socket);
            if (message.Type == WebSocketMessageType.Text)
            {
                Assert.Contains("restore_complete", Encoding.UTF8.GetString(message.Bytes));
                return Devolutions.Terminal.Core.TerminalBufferExport.ToPlainText(display.Buffer.CreateSnapshot(true)).TrimEnd();
            }
            display.Feed(message.Bytes);
        }
    }
    private static async Task<string> AttachImage(WebSocket socket)
    {
        await Send(socket, "{\"type\":\"attach\",\"rows\":24,\"cols\":80}");
        using var ready = JsonDocument.Parse((await Read(socket)).Bytes);
        Assert.True(ready.RootElement.GetProperty("nativeImageClipboard").GetBoolean());
        string attachmentId = ready.RootElement.GetProperty("attachmentId").GetString()!;
        while (true)
        {
            var message = await Read(socket);
            if (message.Type == WebSocketMessageType.Text) break;
        }
        return attachmentId;
    }
    private static Task Send(WebSocket socket, string text) => socket.SubProtocol == ShapedEnvelope.Subprotocol
        ? socket.SendAsync(ShapedEnvelope.Encode(2, Encoding.UTF8.GetBytes(text)), WebSocketMessageType.Binary, true, Ct)
        : socket.SendAsync(Encoding.UTF8.GetBytes(text), WebSocketMessageType.Text, true, Ct);
    private static async Task<string> Text(WebSocket socket, int seconds = 5) => Encoding.UTF8.GetString((await Read(socket, seconds)).Bytes);
    private static async Task<(WebSocketMessageType Type, byte[] Bytes)> Read(WebSocket socket, int seconds = 5, bool ack = true)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(Ct); deadline.CancelAfter(TimeSpan.FromSeconds(seconds));
        (WebSocketMessageType Type, byte[] Bytes) result;
        if (socket.SubProtocol == ShapedEnvelope.Subprotocol)
        {
            while (true)
            {
                var wire = await ReadWire(socket, deadline.Token);
                if (wire.Type == WebSocketMessageType.Close) { result = wire; break; }
                Assert.Equal(WebSocketMessageType.Binary, wire.Type);
                var (kind, payload) = ShapedEnvelope.Decode(wire.Bytes, 16384);
                if (kind == 0) continue;
                result = (kind == 1 ? WebSocketMessageType.Binary : WebSocketMessageType.Text, payload); break;
            }
        }
        else result = await TerminalProtocol.ReceiveAsync(socket, deadline.Token);
        if (ack && result.Type == WebSocketMessageType.Binary) await Send(socket, $"{{\"type\":\"ack\",\"bytes\":{result.Bytes.Length}}}");
        return result;
    }
    private static async Task<(WebSocketMessageType Type, byte[] Bytes)> ReadWire(WebSocket socket, CancellationToken cancellation)
    {
        byte[] buffer = new byte[32769]; int count = 0;
        while (true)
        {
            var result = await socket.ReceiveAsync(buffer.AsMemory(count), cancellation);
            count += result.Count; Assert.InRange(count, 0, 32768);
            if (result.EndOfMessage || result.MessageType == WebSocketMessageType.Close)
                return (result.MessageType, buffer[..count]);
        }
    }
    private sealed class Factory(int maxSessions = 1, bool secureCookies = true, bool trafficShaping = false, bool nativeImages = false) : WebApplicationFactory<Program>
    {
        public FakeFactory Fake { get; } = new();
        public MutableClock Clock { get; } = new();
        private string? cookie;
        public TerminalSessions Manager => Services.GetRequiredService<TerminalSessions>();
        public void RefreshCookie() => cookie = null;
        public string Token => (cookie ??= Services.GetRequiredService<TokenService>().CreateToken());
        public string Cookie => Services.GetRequiredService<AuthSettings>().CookieName + "=" + Token;
        private string Origin => secureCookies ? "https://localhost:8443" : "http://localhost:8443";
        public string Create() => Manager.Create(Token, 24, 80).Id;
        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            builder.ConfigureAppConfiguration((_, configuration) => configuration.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["ShellDeck:Auth:Username"] = "owner", ["ShellDeck:Auth:PasswordHash"] = PasswordHashing.Hash("secret"),
                ["ShellDeck:Auth:ExternalOrigin"] = Origin,
                ["ShellDeck:Auth:SecureCookies"] = secureCookies.ToString(), ["ShellDeck:Terminal:ReplayBytes"] = "65536",
                ["ShellDeck:Terminal:MaxSessions"] = maxSessions.ToString(),
                ["ShellDeck:Terminal:TrafficShaping"] = trafficShaping.ToString(),
                ["ShellDeck:Terminal:NativeImageClipboard"] = nativeImages.ToString()
            }));
            builder.ConfigureServices(services => { services.RemoveAll<IPtyFactory>(); services.AddSingleton<IPtyFactory>(Fake); services.AddSingleton<TimeProvider>(Clock); });
        }
        public async Task<HttpClient> Http()
        {
            var http = CreateClient(new() { BaseAddress = new(Origin) });
            http.DefaultRequestHeaders.Add("Cookie", Cookie); http.DefaultRequestHeaders.Add("Origin", Origin);
            await Csrf(http); return http;
        }
        public async Task Csrf(HttpClient http)
        {
            using var csrf = JsonDocument.Parse(await http.GetStringAsync("/api/auth/csrf", Ct));
            http.DefaultRequestHeaders.Remove("X-CSRF-TOKEN");
            http.DefaultRequestHeaders.Add("X-CSRF-TOKEN", csrf.RootElement.GetProperty("token").GetString());
        }
        public Task<WebSocket> Connect(string id, string origin = "https://localhost:8443", bool protocol = true, bool shaped = false, bool offerBoth = false)
        {
            var client = Server.CreateWebSocketClient();
            if (protocol) client.SubProtocols.Add(shaped ? ShapedEnvelope.Subprotocol : TerminalProtocol.Subprotocol);
            if (offerBoth) client.SubProtocols.Add(shaped ? TerminalProtocol.Subprotocol : ShapedEnvelope.Subprotocol);
            string cookie = Cookie;
            client.ConfigureRequest = request => { request.Headers.Cookie = cookie; if (origin.Length > 0) request.Headers.Origin = origin; };
            return client.ConnectAsync(new($"{(secureCookies ? "wss" : "ws")}://localhost:8443/api/terminals/{id}/stream"), Ct);
        }
    }
    private sealed class UnknownLengthContent(byte[] bytes) : HttpContent
    {
        protected override bool TryComputeLength(out long length) { length = 0; return false; }
        protected override Task SerializeToStreamAsync(Stream stream, TransportContext? context) => stream.WriteAsync(bytes).AsTask();
    }
    private sealed class MutableClock : TimeProvider
    {
        public DateTimeOffset Now = DateTimeOffset.FromUnixTimeSeconds(DateTimeOffset.UtcNow.ToUnixTimeSeconds());
        public override DateTimeOffset GetUtcNow() => Now;
    }
    private sealed class FakeFactory : IPtyFactory
    {
        public int Starts;
        public bool FailStart;
        public FakePty? Last;
        public IPty Start(int rows, int cols, Action<byte[]> output, IReadOnlyDictionary<string, string>? environment = null)
        { Interlocked.Increment(ref Starts); if (FailStart) throw new IOException(); return Last = new(output); }
    }
    private sealed class FakePty(Action<byte[]> capture) : IPty
    {
        private readonly Channel<byte[]> output = Channel.CreateUnbounded<byte[]>();
        public Channel<byte[]> Input { get; } = Channel.CreateUnbounded<byte[]>();
        public Channel<(int, int)> Sizes { get; } = Channel.CreateUnbounded<(int, int)>();
        private readonly TaskCompletionSource<PtyExit> exit = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly TaskCompletionSource completion = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource StopRequested { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Unstall { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public bool BlockCleanup, StallInput, FailCleanup;
        public ChannelReader<byte[]> Output => output.Reader;
        public Task<PtyExit> Exit => exit.Task;
        public Task Completion => completion.Task;
        public Task WriteAsync(byte[] bytes, CancellationToken cancellation = default) { Input.Writer.TryWrite(bytes); return StallInput ? Unstall.Task.WaitAsync(cancellation) : Task.CompletedTask; }
        public void Resize(int rows, int cols) => Sizes.Writer.TryWrite((rows, cols));
        public void Emit(string text) => capture(Encoding.UTF8.GetBytes(text));
        public void Finish(int code, string text)
        { Emit(text); output.Writer.TryComplete(); exit.TrySetResult(new(code, null)); completion.TrySetResult(); }
        public void AllowCleanup() { output.Writer.TryComplete(); exit.TrySetResult(new(null, 15)); completion.TrySetResult(); }
        public Task StopAsync() { StopRequested.TrySetResult(); if (FailCleanup) completion.TrySetException(new IOException()); else if (!BlockCleanup) AllowCleanup(); return Completion; }
        public ValueTask DisposeAsync() => new(StopAsync());
    }
}
