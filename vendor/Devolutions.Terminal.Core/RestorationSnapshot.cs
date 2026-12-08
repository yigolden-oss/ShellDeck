// ShellDeck extensions; see PROVENANCE.md. These are not upstream rendering snapshots.
using System.Text;

namespace Devolutions.Terminal.Core;

public sealed record BufferRestorationSnapshot(
    TextBufferSnapshot Content, CellAttributes Attributes, bool Protection, string? Hyperlink,
    int SavedX, int SavedY, CellAttributes SavedAttributes, bool SavedProtection, string SavedCharacterSet,
    int ScrollTop, int ScrollBottom, int MarginLeft, int MarginRight,
    bool LeftRightMargins, bool OriginMode, bool ReverseWraparound, bool WrapPending,
    IReadOnlyList<int> TabStops, bool HistoryDiscarded);

public sealed record TerminalRestorationSnapshot(
    BufferRestorationSnapshot Primary, BufferRestorationSnapshot Alternate,
    bool AlternateActive, bool CursorVisible, bool CursorBlinking, int CursorStyle,
    bool ApplicationCursorKeys, bool ApplicationKeypad, bool BracketedPaste,
    TerminalMouseTrackingMode MouseMode, bool SgrMouse, bool FocusTracking,
    bool AutoWrap, bool InsertMode, bool NewLineMode, bool ReverseVideo,
    IReadOnlyList<uint> Palette, uint Foreground, uint Background, uint CursorColor,
    IReadOnlyList<string?> CharacterSets, int Gl, int Gr, int SingleShift,
    string? ActiveCharacterSetOverride, int ModifyOtherKeys, Rune? LastPrintedRune, ReadOnlyMemory<byte> Continuation);

public sealed partial class TextBuffer
{
    // Optional for embedders. The upstream desktop behavior remains unlimited.
    internal bool XtermCompatibility { get; set; }
    internal bool RestorationCursorSaved { get; set; }
    internal string SavedCharacterSet { get; set; } = "B";
    public int MaximumCellTextLength { get; set; } = int.MaxValue;
    public bool HistoryDiscarded { get; private set; }
    private void CheckCellTextLimit(string? text)
    {
        if ((text?.Length ?? 0) + 2 > MaximumCellTextLength)
            throw new InvalidOperationException("Terminal cell text limit exceeded.");
    }

    public BufferRestorationSnapshot CreateRestorationSnapshot(bool history)
    {
        if (_pendingPrepend is not null)
            throw new InvalidOperationException("An unfinished Unicode prepend cannot be restored.");
        return new(CreateSnapshot(history), CurrentAttributes, CurrentProtection, CurrentHyperlinkUri,
            SavedCursorX, Math.Clamp(SavedCursorY, 0, Rows - 1), SavedAttributes, SavedProtection, SavedCharacterSet,
            ScrollTop, ScrollBottom, MarginLeft, MarginRight, LeftRightMargins,
            OriginMode, ReverseWraparound, WrapPending, Array.AsReadOnly(GetTabStops()), HistoryDiscarded);
    }
}

public sealed partial class TerminalEngine
{
    public bool XtermCompatibility
    {
        set
        {
            _parser.XtermCompatibility = value;
            _primary.XtermCompatibility = _alternate.XtermCompatibility = value;
            _parser.ControlBoundary = value ? () => _hasLastPrintedRune = false : null;
        }
    }
    private string? _restoredCharacterSet;
    private void SaveRestorationCursor(TextBuffer buffer)
    {
        buffer.SaveCursor();
        buffer.RestorationCursorSaved = true;
        if (_parser.XtermCompatibility) buffer.SavedCharacterSet = _restoredCharacterSet ?? _gsets[_gl] ?? "B";
    }
    private void RestoreRestorationCursor(TextBuffer buffer)
    {
        buffer.RestoreCursor();
        if (_parser.XtermCompatibility) _restoredCharacterSet = buffer.SavedCharacterSet;
    }
    private static bool TryMapDecGraphics(Rune rune, out Rune mapped)
    {
        // DEC special graphics differs from VT52 at the scan-line characters.
        int scalar = rune.Value switch { 0x6f => 0x23ba, 0x70 => 0x23bb, 0x72 => 0x23bc, 0x73 => 0x23bd, _ => -1 };
        if (scalar >= 0) { mapped = new Rune(scalar); return true; }
        return TryMapVt52Graphics(rune, out mapped);
    }
    public void ConfigureRestorationLimits(int continuationBytes, int cellTextLength)
    {
        if (continuationBytes < 1 || cellTextLength < 2) throw new ArgumentOutOfRangeException();
        _parser.MaximumContinuationBytes = continuationBytes;
        _primary.MaximumCellTextLength = _alternate.MaximumCellTextLength = cellTextLength;
    }

    public TerminalRestorationSnapshot CreateRestorationSnapshot()
    {
        if (!AnsiMode || _images.Count != 0 || _drcsGlyphs.Count != 0 || MacroCount != 0
            || _kittyKeyboardFlags != KittyKeyboardFlags.None || _win32InputMode)
            throw new InvalidOperationException("Terminal uses unsupported restoration features.");
        return new(_primary.CreateRestorationSnapshot(true), _alternate.CreateRestorationSnapshot(false),
            AlternateBufferActive, CursorVisible, CursorBlinking, CursorStyle,
            ApplicationCursorKeys, ApplicationKeypad, BracketedPaste, MouseTrackingMode,
            SgrMouse, FocusTracking, AutoWrap, InsertMode, NewLineMode, ReverseVideo,
            Array.AsReadOnly(Enumerable.Range(0, 256).Select(_scheme.Resolve).ToArray()),
            _scheme.Foreground, _scheme.Background, _scheme.Cursor,
            Array.AsReadOnly((string?[])_gsets.Clone()), _gl, _gr, _singleShift,
            _restoredCharacterSet, _modifyOtherKeys, _hasLastPrintedRune ? _lastPrintedRune : null,
            _parser.CreateRestorationContinuation());
    }
}

public sealed partial class VtParser
{
    public bool XtermCompatibility { get; set; }
    public Action? ControlBoundary { get; set; }
    private readonly List<byte> _continuation = [];
    private bool _continuationOverflow;
    public int MaximumContinuationBytes { get; set; } = 65536;

    public ReadOnlyMemory<byte> CreateRestorationContinuation()
    {
        if (_continuationOverflow)
            throw new InvalidOperationException("Terminal continuation limit exceeded.");
        return _continuation.ToArray();
    }

    private void TrackContinuation(byte value)
    {
        // String payload controls are data. Other C0 controls have already
        // executed against the screen and must not execute again on restoration.
        bool stringData = _state is State.OscString or State.OscEscape or State.ApcString
            or State.ApcEscape or State.StringIgnore or State.StringEscape;
        bool freshEscape = value == 0x1b && !stringData
            && _state is not (State.DcsEntry or State.DcsParam or State.DcsIntermediate
                or State.DcsPassthrough or State.DcsEscape or State.DcsIgnore);
        bool retryUtf8 = _state == State.Ground && _utf8Needed > 0 && (value & 0xc0) != 0x80;
        bool retryDcs = _state == State.DcsEscape && value != (byte)'\\' && value is not (0x18 or 0x1a);
        if (freshEscape || retryUtf8 || retryDcs)
        {
            _continuation.Clear(); _continuationOverflow = false;
            if (retryDcs) _continuation.Add(0x1b);
        }
        if (value is 0x18 or 0x1a || (!stringData && value < 0x20 && value != 0x1b)
            || (!stringData && value == 0x7f)) return;
        if (_continuationOverflow) return;
        bool normalize = _state == State.Ground && _utf8Needed == 0 && value is 0x90 or 0x9b or 0x9d or 0x9f;
        if (_continuation.Count + (normalize ? 2 : 1) > MaximumContinuationBytes)
        {
            _continuation.Clear(); _continuationOverflow = true; return;
        }
        if (normalize)
        {
            _continuation.Add(0x1b);
            _continuation.Add(value switch { 0x90 => (byte)'P', 0x9b => (byte)'[', 0x9d => (byte)']', _ => (byte)'_' });
        }
        else _continuation.Add(value);
    }
}
