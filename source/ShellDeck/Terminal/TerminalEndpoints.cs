using System.Net.WebSockets;
using System.Text.Json;
using ShellDeck.Auth;
using ShellDeck.Configuration;
using ShellDeck.Contracts;
using ShellDeck.Pty;
namespace ShellDeck.Terminal;

internal static class TerminalEndpoints
{
    public static void MapTerminalEndpoints(this WebApplication app)
    {
        app.MapGet("/api/terminals", (TerminalSessions sessions) => Results.Json(sessions.List(), AppJsonContext.Default.TerminalInfoArray)).RequireAuthorization();
        app.MapPost("/api/terminals", async (HttpContext context, TerminalSessions sessions, AuthSettings settings) =>
        {
            if (!context.Request.HasJsonContentType()) return Results.StatusCode(415);
            byte[] body = new byte[4097]; int count = 0;
            while (count < body.Length)
            {
                int read = await context.Request.Body.ReadAsync(body.AsMemory(count), context.RequestAborted);
                if (read == 0) break;
                count += read;
            }
            if (count > 4096) return Results.StatusCode(413);
            try
            {
                var request = JsonSerializer.Deserialize(body.AsSpan(0, count), AppJsonContext.Default.CreateTerminal);
                if (request is null) return Results.BadRequest();
                var result = sessions.Create(context.Request.Cookies[settings.CookieName], request.Rows, request.Cols);
                return Results.Json(result, AppJsonContext.Default.TerminalInfo, statusCode: 201);
            }
            catch (JsonException) { return Results.BadRequest(); }
            catch (ArgumentOutOfRangeException) { return Results.BadRequest(); }
            catch (UnauthorizedAccessException) { return Results.Unauthorized(); }
            catch (TerminalBusyException) { return Results.Conflict(); }
            catch { return Results.StatusCode(503); }
        }).RequireAuthorization();
        app.MapPatch("/api/terminals/{id}", async (string id, HttpContext context, TerminalSessions sessions, AuthSettings settings) =>
        {
            if (!context.Request.HasJsonContentType()) return Results.StatusCode(415);
            byte[] body = new byte[4097]; int count = 0;
            while (count < body.Length)
            {
                int read = await context.Request.Body.ReadAsync(body.AsMemory(count), context.RequestAborted);
                if (read == 0) break;
                count += read;
            }
            if (count > 4096) return Results.StatusCode(413);
            try
            {
                var request = JsonSerializer.Deserialize(body.AsSpan(0, count), AppJsonContext.Default.RenameTerminal);
                if (request is null) return Results.BadRequest();
                return Results.Json(sessions.Rename(context.Request.Cookies[settings.CookieName], id, request.Title), AppJsonContext.Default.TerminalInfo);
            }
            catch (JsonException) { return Results.BadRequest(); }
            catch (ArgumentException) { return Results.BadRequest(); }
            catch (UnauthorizedAccessException) { return Results.Unauthorized(); }
            catch (TerminalMissingException) { return Results.NotFound(); }
            catch (TerminalBusyException) { return Results.Conflict(); }
        }).RequireAuthorization();
        app.MapDelete("/api/terminals/{id}", async (string id, HttpContext context, TerminalSessions sessions, AuthSettings settings) =>
        {
            try { await sessions.Delete(context.Request.Cookies[settings.CookieName], id); return Results.NoContent(); }
            catch (UnauthorizedAccessException) { return Results.Unauthorized(); }
            catch { return Results.StatusCode(503); }
        }).RequireAuthorization();
        app.MapPost("/api/terminals/{id}/clipboard/image", UploadImage).RequireAuthorization();
        app.MapGet("/api/terminals/{id}/stream", RunAsync).RequireAuthorization();
    }
    private static async Task<IResult> UploadImage(string id, HttpContext context, TerminalSessions sessions, AuthSettings settings)
    {
        if (context.Request.ContentType != "image/png") return Results.StatusCode(415);
        string? cookie = context.Request.Cookies[settings.CookieName];
        string attachmentId = context.Request.Headers["X-Terminal-Attachment"].ToString();
        SemaphoreSlim? upload = null;
        CancellationToken attachmentCancellation = default;
        try
        {
            var lease = sessions.ClipboardAccess(cookie, id, attachmentId);
            if (!await lease.Session.ImageUpload.WaitAsync(0, context.RequestAborted)) return Results.Conflict();
            upload = lease.Session.ImageUpload;
            attachmentCancellation = lease.Cancellation;
            using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted, lease.Cancellation);
            cancellation.CancelAfter(TimeSpan.FromSeconds(15));
            using var body = new MemoryStream();
            byte[] buffer = new byte[16384];
            while (true)
            {
                int read = await context.Request.Body.ReadAsync(buffer, cancellation.Token);
                if (read == 0) break;
                if (body.Length + read > NativeImageClipboard.MaxBytes) return Results.StatusCode(413);
                body.Write(buffer, 0, read);
            }
            byte[] png = body.ToArray();
            if (!NativeImageClipboard.ValidPng(png)) return Results.BadRequest();
            bool Valid()
            {
                try { return sessions.ClipboardAccess(cookie, id, attachmentId).Attachment == lease.Attachment; }
                catch (Exception error) when (error is UnauthorizedAccessException or TerminalMissingException or TerminalBusyException or IOException) { return false; }
            }
            await lease.Clipboard.Publish(png, Valid, cancellation.Token);
            return Results.NoContent();
        }
        catch (UnauthorizedAccessException) { return Results.Unauthorized(); }
        catch (TerminalMissingException) { return Results.NotFound(); }
        catch (TerminalBusyException) { return Results.Conflict(); }
        catch (IOException) { return Results.StatusCode(503); }
        catch (OperationCanceledException) { return Results.StatusCode(context.RequestAborted.IsCancellationRequested || attachmentCancellation.IsCancellationRequested ? 409 : 503); }
        finally { upload?.Release(); }
    }
    private static async Task RunAsync(string id, HttpContext context, AuthSettings settings, TokenService tokens,
        TerminalSessions sessions, IHostApplicationLifetime lifetime, TimeProvider clock, TerminalSettings terminalSettings)
    {
        if (context.Request.Headers.Origin.Count != 1 || context.Request.Headers.Origin[0] != settings.ExternalOrigin)
        { context.Response.StatusCode = 403; return; }
        bool shaped = terminalSettings.TrafficShaping;
        string subprotocol = shaped ? ShapedEnvelope.Subprotocol : TerminalProtocol.Subprotocol;
        if (!context.WebSockets.IsWebSocketRequest || !context.WebSockets.WebSocketRequestedProtocols.Contains(subprotocol))
        { context.Response.StatusCode = 400; return; }
        string? cookie = context.Request.Cookies[settings.CookieName];
        TerminalSession session; TerminalAttachment attachment;
        try { (session, attachment) = sessions.Attach(cookie, id); }
        catch (UnauthorizedAccessException) { context.Response.StatusCode = 401; return; }
        catch (TerminalMissingException) { context.Response.StatusCode = 404; return; }
        catch (TerminalBusyException) { context.Response.StatusCode = 409; return; }
        WebSocket? socket = null;
        TerminalTransport? transport = null;
        using var expiry = new CancellationTokenSource();
        using var events = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted,
            lifetime.ApplicationStopping, attachment.Cancel.Token, expiry.Token);
        using var cancellation = new CancellationTokenSource();
        using var senderCancellation = CancellationTokenSource.CreateLinkedTokenSource(events.Token);
        Task[] pumps = [];
        Task<(WebSocketMessageType Type, byte[] Bytes)>? initialReceive = null;
        string? error = null;
        var close = WebSocketCloseStatus.NormalClosure;
        try
        {
            var ticket = tokens.Validate(cookie) ?? throw new UnauthorizedAccessException();
            expiry.CancelAfter(TimeSpan.FromMilliseconds(Math.Max(1, ticket.Exp * 1000 - clock.GetUtcNow().ToUnixTimeMilliseconds())));
            socket = await context.WebSockets.AcceptWebSocketAsync(subprotocol);
            transport = new TerminalTransport(socket, shaped, clock);
            initialReceive = transport.ReceiveAsync(cancellation.Token);
            (WebSocketMessageType Type, byte[] Bytes) first;
            try
            {
                var completed = await Task.WhenAny(initialReceive, transport.Failure).WaitAsync(TimeSpan.FromSeconds(5), events.Token);
                if (completed == transport.Failure) await transport.Failure;
                first = await initialReceive;
            }
            catch (TimeoutException) { throw TerminalProtocol.Invalid(); }
            if (first.Type == WebSocketMessageType.Close) return;
            if (first.Type != WebSocketMessageType.Text || TerminalProtocol.Parse(first.Bytes).Type != "attach") throw TerminalProtocol.Invalid();
            // The client replays at stored dimensions before requesting its current size.
            var input = new TerminalInputQueue();
            var receive = Receive(transport, sessions, session, attachment, cookie, input, cancellation.Token);
            var write = Write(sessions, session, attachment, cookie, input, cancellation.Token);
            var send = SendOutput(transport, session, attachment, senderCancellation.Token);
            pumps = [receive, write, send];
            await await Task.WhenAny([.. pumps, transport.Failure, Task.Delay(Timeout.Infinite, events.Token)]);
        }
        catch (TerminalFailure failure) { error = failure.Code; close = failure.Status; }
        catch (UnauthorizedAccessException) { error = "logged_out"; close = WebSocketCloseStatus.PolicyViolation; }
        catch (OperationCanceledException)
        {
            if (lifetime.ApplicationStopping.IsCancellationRequested) close = WebSocketCloseStatus.EndpointUnavailable;
            else if (expiry.IsCancellationRequested) { error = "auth_expired"; close = WebSocketCloseStatus.PolicyViolation; }
            else if (attachment.Error is { } reason && reason != "ended")
            { error = reason; close = reason == "slow_client" ? WebSocketCloseStatus.InternalServerError : WebSocketCloseStatus.PolicyViolation; }
        }
        catch (Exception) { error = "pty_io_failed"; close = WebSocketCloseStatus.InternalServerError; }
        finally
        {
            attachment.Abort(error ?? "ended");
            await senderCancellation.CancelAsync();
            if (pumps.Length > 0) { try { await pumps[2]; } catch { } }
            if (socket is { State: WebSocketState.Open or WebSocketState.CloseReceived })
            {
                using var closing = new CancellationTokenSource(TimeSpan.FromSeconds(2));
                try
                {
                    if (error is not null && transport is not null) await SendControl(transport, new("error", Code: error), closing.Token);
                    if (transport is not null) await transport.StopAsync();
                    await socket.CloseOutputAsync(close, error ?? "ended", closing.Token);
                    Task? receiver = pumps.Length > 0 ? pumps[0] : initialReceive;
                    if (receiver is not null && !receiver.IsCompleted)
                    { try { await receiver.WaitAsync(closing.Token); } catch (Exception) when (!closing.IsCancellationRequested) { } }
                    if (socket.State == WebSocketState.CloseSent) await socket.CloseAsync(close, error ?? "ended", closing.Token);
                }
                catch { socket.Abort(); }
            }
            await cancellation.CancelAsync();
            if (initialReceive is not null) { try { await initialReceive; } catch { } }
            try { await Task.WhenAll(pumps); } catch { }
            if (transport is not null) await transport.DisposeAsync();
            socket?.Dispose();
            sessions.Detach(session, attachment);
        }
    }
    private static async Task Receive(TerminalTransport socket, TerminalSessions sessions, TerminalSession session, TerminalAttachment attachment,
        string? cookie, TerminalInputQueue input, CancellationToken cancellation)
    {
        try
        {
            while (true)
            {
                var message = await socket.ReceiveAsync(cancellation);
                if (message.Type == WebSocketMessageType.Close) return;
                if (message.Type == WebSocketMessageType.Binary)
                {
                    if (!Volatile.Read(ref attachment.ReplayComplete)) throw TerminalProtocol.Invalid();
                    sessions.Access(cookie, session, attachment, _ => true);
                    if (!input.TryWrite(message.Bytes)) throw new TerminalFailure("slow_client", WebSocketCloseStatus.InternalServerError);
                }
                else
                {
                    var control = TerminalProtocol.Parse(message.Bytes);
                    if (control.Type == "ack") { attachment.Ack(control.Bytes); continue; }
                    if (control.Type != "resize" || !Volatile.Read(ref attachment.ReplayComplete)) throw TerminalProtocol.Invalid();
                    sessions.Access(cookie, session, attachment, pty =>
                    { session.Resize(control.Rows, control.Cols); return true; });
                }
            }
        }
        finally { input.Complete(); }
    }
    private static async Task Write(TerminalSessions sessions, TerminalSession session, TerminalAttachment attachment,
        string? cookie, TerminalInputQueue input, CancellationToken cancellation)
    {
        await foreach (byte[] bytes in input.Reader.ReadAllAsync(cancellation))
        {
            try
            {
                cancellation.ThrowIfCancellationRequested();
                // Finish already-submitted native input before releasing the attachment lease.
                using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation, attachment.Cancel.Token);
                deadline.CancelAfter(TimeSpan.FromSeconds(5));
                await sessions.Access(cookie, session, attachment, pty => pty.WriteAsync(bytes, deadline.Token));
            }
            finally { input.Release(bytes); }
        }
        await Task.Delay(Timeout.Infinite, cancellation);
    }
    private static async Task SendOutput(TerminalTransport socket, TerminalSession session, TerminalAttachment attachment, CancellationToken cancellation)
    {
        using var outputLifetime = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        var watch = LimitExitDrain();
        var acknowledgments = LimitAcknowledgmentStall();
        try
        {
            var restoration = TerminalSnapshotExporter.Export(attachment.Screen, attachment.Snapshot, attachment.Truncated);
            await SendControl(socket, new("ready", Rows: attachment.Rows, Cols: attachment.Cols,
                RestoreBytes: restoration.Bytes.Length, RestoreKind: restoration.Kind,
                HistoryTruncated: restoration.HistoryTruncated, ScrollbackLines: attachment.ScrollbackLines,
                Activity: attachment.TitleInfo?.Activity, Title: attachment.TitleInfo?.Title, DefaultTitle: attachment.TitleInfo?.DefaultTitle,
                IsTitleCustom: attachment.TitleInfo?.IsTitleCustom,
                NativeImageClipboard: session.Clipboard?.Available == true, AttachmentId: attachment.Id), outputLifetime.Token);
            await SendBytes(restoration.Bytes);
            await attachment.Credit(0, outputLifetime.Token);
            Volatile.Write(ref attachment.ReplayComplete, true);
            await SendControl(socket, new("restore_complete"), outputLifetime.Token);
            string? lastActivity = attachment.TitleInfo?.Activity;
            await foreach (var item in attachment.Output.ReadAllAsync(outputLifetime.Token))
            {
                var bytes = item.Bytes;
                if (item.Activity != lastActivity)
                {
                    await SendControl(socket, new("activity", Activity: item.Activity), outputLifetime.Token);
                    lastActivity = item.Activity;
                }
                if (!socket.Shaped)
                {
                    try { await SendBytes(bytes); }
                    finally { attachment.Release(bytes.Length); }
                    continue;
                }
                // Collect output accumulated during the preceding send tick. Controls remain
                // outside this batch, so restoration and exit ordering cannot change.
                var batch = new List<byte[]> { bytes };
                int total = bytes.Length;
                while (total < 16384 && attachment.Output.TryPeek(out var peek) && peek.Activity == lastActivity && attachment.Output.TryRead(out var next))
                { batch.Add(next.Bytes); total += next.Bytes.Length; }
                try
                {
                    byte[] combined = new byte[total]; int offset = 0;
                    foreach (var part in batch) { part.CopyTo(combined, offset); offset += part.Length; }
                    await SendBytes(combined);
                }
                finally { foreach (var part in batch) attachment.Release(part.Length); }
            }
            await attachment.Credit(0, outputLifetime.Token);
            var status = await session.Pty.Exit.WaitAsync(outputLifetime.Token);
            await SendControl(socket, new("exit", ExitCode: status.ExitCode, Signal: status.Signal), outputLifetime.Token);
        }
        catch (OperationCanceledException) when (!cancellation.IsCancellationRequested)
        { throw new TerminalFailure("slow_client", WebSocketCloseStatus.InternalServerError); }
        finally
        {
            await outputLifetime.CancelAsync();
            try { await Task.WhenAll(watch, acknowledgments); } catch { }
        }
        async Task LimitAcknowledgmentStall()
        {
            await attachment.WaitForAcknowledgmentTimeout(outputLifetime.Token);
            await outputLifetime.CancelAsync();
        }
        async Task LimitExitDrain()
        {
            await session.Pty.Exit.WaitAsync(outputLifetime.Token);
            outputLifetime.CancelAfter(TimeSpan.FromSeconds(5));
        }
        async Task SendBytes(byte[] bytes)
        {
            // Queue up to one logical credit window before waiting for the wire writer.
            // This permits bulk output to flush in one tick rather than delaying every chunk.
            var pending = new List<Task>(4);
            try
            {
                for (int offset = 0; offset < bytes.Length; offset += 16384)
                {
                    var chunk = bytes.AsMemory(offset, Math.Min(16384, bytes.Length - offset));
                    await attachment.Credit(chunk.Length, outputLifetime.Token);
                    if (!socket.Shaped) { await SendChunk(chunk); continue; }
                    pending.Add(SendChunk(chunk));
                    if (pending.Count == 4) { await Task.WhenAll(pending); pending.Clear(); }
                }
            }
            finally { await Task.WhenAll(pending); }
        }
        async Task SendChunk(ReadOnlyMemory<byte> chunk)
        {
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(outputLifetime.Token);
            deadline.CancelAfter(TimeSpan.FromSeconds(5));
            try { await socket.SendAsync(chunk, WebSocketMessageType.Binary, deadline.Token); }
            catch (OperationCanceledException) when (!outputLifetime.IsCancellationRequested)
            { throw new TerminalFailure("slow_client", WebSocketCloseStatus.InternalServerError); }
        }
    }
    private static async Task SendControl(TerminalTransport socket, TerminalEvent value, CancellationToken cancellation)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(TimeSpan.FromSeconds(5));
        await socket.SendAsync(JsonSerializer.SerializeToUtf8Bytes(value, AppJsonContext.Default.TerminalEvent).AsMemory(),
            WebSocketMessageType.Text, deadline.Token);
    }
}
