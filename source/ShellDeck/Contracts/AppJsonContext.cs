using System.Text.Json.Serialization;
using ShellDeck.Terminal;
namespace ShellDeck.Contracts;
internal sealed record LoginRequest(string? Username, string? Password);
internal sealed record SessionResponse(bool Authenticated, long ExpiresAt);
internal sealed record CsrfResponse(string Token);
internal sealed record TokenPayload(string Sub, long Iat, long Exp, string Generation);
internal sealed record TerminalEvent(string Type, int? ExitCode = null, int? Signal = null, string? Code = null, int? Rows = null, int? Cols = null, int? RestoreBytes = null, string? RestoreKind = null, bool? HistoryTruncated = null, int? ScrollbackLines = null,
    string? Title = null, string? DefaultTitle = null, bool? IsTitleCustom = null, bool? NativeImageClipboard = null, string? AttachmentId = null, string? Activity = null);
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(LoginRequest))]
[JsonSerializable(typeof(SessionResponse))]
[JsonSerializable(typeof(CsrfResponse))]
[JsonSerializable(typeof(TokenPayload))]
[JsonSerializable(typeof(TerminalEvent))]
[JsonSerializable(typeof(TerminalInfo))]
[JsonSerializable(typeof(TerminalInfo[]))]
[JsonSerializable(typeof(CreateTerminal))]
[JsonSerializable(typeof(RenameTerminal))]
internal partial class AppJsonContext : JsonSerializerContext { }
