using System.Net.WebSockets;
using System.Text.Json;
namespace ShellDeck.Terminal;

internal sealed class TerminalFailure(string code, WebSocketCloseStatus status) : Exception(code)
{
    public string Code { get; } = code;
    public WebSocketCloseStatus Status { get; } = status;
}
internal static class TerminalProtocol
{
    public const string Subprotocol = "shelldeck.terminal.v3";
    public static (string Type, int Rows, int Cols, int Bytes) Parse(ReadOnlyMemory<byte> bytes)
    {
        try
        {
            using var document = JsonDocument.Parse(bytes);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object) throw Invalid();
            var names = new HashSet<string>();
            foreach (var property in root.EnumerateObject())
                if (property.Name is not ("type" or "rows" or "cols" or "bytes") || !names.Add(property.Name)) throw Invalid();
            if (root.TryGetProperty("type", out var kind) && kind.ValueKind == JsonValueKind.String && kind.GetString() == "ack")
            {
                if (names.Count != 2 || !root.TryGetProperty("bytes", out var value) || !value.TryGetInt32(out int acknowledgedBytes) || acknowledgedBytes is < 1 or > 65536)
                    throw Invalid();
                return ("ack", 0, 0, acknowledgedBytes);
            }
            if (names.Count != 3 || !root.TryGetProperty("type", out var type) || type.ValueKind != JsonValueKind.String
                || type.GetString() is not ("attach" or "resize")
                || !root.GetProperty("rows").TryGetInt32(out int rows) || !root.GetProperty("cols").TryGetInt32(out int cols)
                || rows is < 1 or > 200 || cols is < 2 or > 500) throw Invalid();
            return (type.GetString()!, rows, cols, 0);
        }
        catch (Exception error) when (error is JsonException or InvalidOperationException or KeyNotFoundException)
        { throw Invalid(); }
    }
    public static TerminalFailure Invalid() => new("invalid_message", WebSocketCloseStatus.PolicyViolation);
    public static async Task<(WebSocketMessageType Type, byte[] Bytes)> ReceiveAsync(WebSocket socket, CancellationToken cancellation)
    {
        byte[] buffer = new byte[1025]; int count = 0;
        WebSocketMessageType? type = null;
        while (true)
        {
            var result = await socket.ReceiveAsync(buffer.AsMemory(count), cancellation);
            if (result.MessageType == WebSocketMessageType.Close) return (result.MessageType, []);
            if (type.HasValue && type != result.MessageType) throw Invalid();
            type = result.MessageType; count += result.Count;
            int limit = type == WebSocketMessageType.Text ? 1024 : 16384;
            if (count > limit) throw new TerminalFailure("message_too_large", WebSocketCloseStatus.MessageTooBig);
            if (result.EndOfMessage) return (result.MessageType, buffer[..count]);
            // Expand only for binary input. Text never allocates beyond its limit plus a sentinel.
            if (type == WebSocketMessageType.Binary && buffer.Length == 1025) Array.Resize(ref buffer, 16385);
        }
    }
}
