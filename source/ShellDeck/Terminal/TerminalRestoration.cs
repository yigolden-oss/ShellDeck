using System.Text;
using Devolutions.Terminal.Core;

namespace ShellDeck.Terminal;

// Called only under the session gate. No callbacks write to the PTY: the browser
// remains the query responder, so a second emulator cannot duplicate replies.
internal sealed class ServerTerminal : IDisposable
{
    private TerminalEngine? engine;
    public string Activity { get; private set; } = "unknown";
    public string ApplicationTitle { get; private set; } = "";
    public ServerTerminal(int rows, int cols, int scrollbackLines)
    {
        engine = Create(rows, cols, scrollbackLines);
        engine.ShellMarker += (_, marker) => Activity = marker == 'C' ? "busy" : "idle";
        engine.TitleChanged += (_, title) => ApplicationTitle = TerminalTitle.Normalize(title);
    }
    private static TerminalEngine Create(int rows, int cols, int history)
    {
        var result = new TerminalEngine(cols, rows, history);
        result.XtermCompatibility = true;
        result.ConfigureOptionalFeatures(false, false, false);
        result.ConfigureRestorationLimits(65536, 256);
        // Match xterm's default palette and ShellDeck's current theme.
        result.Scheme = new ColorScheme { Foreground = 0xffe2e8f0, Background = 0xff020617,
            Cursor = 0xffffffff, Table = [0xff000000, 0xffcd0000, 0xff00cd00, 0xffcdcd00,
                0xff0000ee, 0xffcd00cd, 0xff00cdcd, 0xffe5e5e5, 0xff7f7f7f, 0xffff0000,
                0xff00ff00, 0xffffff00, 0xff5c5cff, 0xffff00ff, 0xff00ffff, 0xffffffff] };
        return result;
    }
    public void Feed(byte[] bytes)
    {
        try { engine?.Feed(bytes); }
        catch (Exception error) when (error is not OutOfMemoryException) { Dispose(); }
    }
    public void Resize(int rows, int cols)
    {
        try { engine?.Resize(cols, rows); }
        catch (Exception error) when (error is not OutOfMemoryException) { Dispose(); }
    }
    public TerminalRestorationSnapshot? Capture()
    {
        try { return engine?.CreateRestorationSnapshot(); }
        catch (InvalidOperationException) { return null; }
    }
    public void Dispose() { Activity = "unknown"; engine?.Dispose(); engine = null; }
}

internal sealed record TerminalRestore(byte[] Bytes, string Kind, bool HistoryTruncated);

internal static class TerminalSnapshotExporter
{
    public const int MaximumBytes = 32 * 1024 * 1024;

    public static TerminalRestore Export(TerminalRestorationSnapshot? snapshot, byte[] recent, bool truncated)
    {
        if (snapshot is not null)
        {
            int history = snapshot.Primary.Content.HistoryCount;
            while (true)
            {
                try { return new(Encode(snapshot, history), "snapshot", snapshot.Primary.HistoryDiscarded || history < snapshot.Primary.Content.HistoryCount); }
                catch (SnapshotTooLargeException) when (history > 0) { history /= 2; }
                catch (InvalidOperationException) { break; }
            }
        }
        return new(recent, "recent_output", truncated);
    }

    // The exporter owns its bounded byte stream; it never mutates the captured state.
    internal static byte[] Encode(TerminalRestorationSnapshot state, int history)
    {
        if (state.InsertMode && state.LastPrintedRune is not null)
            throw new InvalidOperationException("Cannot repaint printable state in insert mode.");
        using var output = new VtWriter();
        output.Write("\u001bc");
        for (int i = 0; i < state.Palette.Count; i++)
            output.Write($"\u001b]4;{i};{ColorScheme.FormatXtermColor(state.Palette[i])}\u001b\\");
        output.Write($"\u001b]10;{ColorScheme.FormatXtermColor(state.Foreground)}\u001b\\");
        output.Write($"\u001b]11;{ColorScheme.FormatXtermColor(state.Background)}\u001b\\");
        output.Write($"\u001b]12;{ColorScheme.FormatXtermColor(state.CursorColor)}\u001b\\");
        Draw(output, state.Primary, history);
        RestoreBuffer(output, state.Primary, state.AutoWrap);
        if (state.AlternateActive)
        {
            output.Write("\u001b[?47h");
            Draw(output, state.Alternate, 0);
            RestoreBuffer(output, state.Alternate, state.AutoWrap);
        }
        var active = state.AlternateActive ? state.Alternate : state.Primary;
        // xterm's pen is terminal-wide, whereas cursor and saved state are per-buffer.
        Style(output, active.Attributes); Hyperlink(output, active.Hyperlink);
        output.Write(active.Protection ? "\u001b[1\"q" : "\u001b[0\"q");
        Mode(output, 1, state.ApplicationCursorKeys);
        output.Write(state.ApplicationKeypad ? "\u001b=" : "\u001b>");
        Mode(output, 2004, state.BracketedPaste); Mode(output, 1006, state.SgrMouse);
        Mode(output, 1004, state.FocusTracking);
        if (state.MouseMode != TerminalMouseTrackingMode.None)
            Mode(output, state.MouseMode switch { TerminalMouseTrackingMode.ButtonEvent => 1002,
                TerminalMouseTrackingMode.AllMotion => 1003, _ => 1000 }, true);
        Mode(output, 5, state.ReverseVideo); Mode(output, 12, state.CursorBlinking);
        Mode(output, 25, state.CursorVisible);
        output.Write($"\u001b[{state.CursorStyle} q");
        output.Write($"\u001b[4{(state.InsertMode ? 'h' : 'l')}\u001b[20{(state.NewLineMode ? 'h' : 'l')}");
        output.Write($"\u001b[>4;{state.ModifyOtherKeys}m");
        for (int i = 0; i < 4; i++)
        {
            var charset = state.CharacterSets[i] ?? "B";
            if (charset.Length != 1 || charset[0] is not ('B' or '0' or 'A'))
                throw new InvalidOperationException("Unsupported character set.");
            output.Write($"\u001b{(char)('(' + i)}{charset}");
        }
        output.Write(state.Gl switch { 1 => "\x0e", 2 => "\u001bn", 3 => "\u001bo", _ => "\x0f" });
        if (state.Gr != 2) throw new InvalidOperationException("Unsupported GR character set invocation.");
        if (state.ActiveCharacterSetOverride is not null)
        {
            // Restore xterm's effective saved mapping without changing its G-set
            // registrations. Cursor restore also changes the pen and position.
            output.Write("\u001b8");
            int row = active.Content.CursorY - (active.OriginMode ? active.ScrollTop : 0);
            int column = active.Content.CursorX;
            if (active.WrapPending)
            {
                var line = active.Content.Lines[active.Content.HistoryCount + active.Content.CursorY];
                while (column > 0 && line.Cells[column].IsWideContinuation) column--;
                Position(output, row, column);
                Style(output, line.Cells[column].Attributes);
                output.Write(line.Cells[column].Text);
            }
            else Position(output, row, column);
            Style(output, active.Attributes); Hyperlink(output, active.Hyperlink);
            output.Write(active.Protection ? "\u001b[1\"q" : "\u001b[0\"q");
        }
        if (state.SingleShift is 2 or 3) output.Write(state.SingleShift == 2 ? "\u001bN" : "\u001bO");
        // Repaint the last glyph as the final completed operation to restore xterm's
        // printable join/REP state. All earlier controls intentionally reset it.
        if (state.LastPrintedRune is not null)
        {
            var line = active.Content.Lines[active.Content.HistoryCount + active.Content.CursorY];
            int column = active.WrapPending ? active.Content.CursorX : Math.Max(0, active.Content.CursorX - 1);
            while (column > 0 && line.Cells[column].IsWideContinuation) column--;
            int row = active.Content.CursorY - (active.OriginMode ? active.ScrollTop : 0);
            Position(output, row, column);
            output.Write(line.Cells[column].Text);
        }
        output.Write(state.Continuation.Span);
        return output.ToArray();
    }

    private static void Draw(VtWriter output, BufferRestorationSnapshot buffer, int history)
    {
        output.Write("\u001b[?6l\u001b[?69l\u001b[r\u001b[?7h\u001b[4l\u001b[20l\u001b[H\u001b[2J");
        var lines = buffer.Content.Lines;
        int first = Math.Max(0, buffer.Content.HistoryCount - history);
        CellAttributes? style = null; string? link = null; bool protection = false;
        for (int row = first; row < lines.Count; row++)
        {
            var line = lines[row];
            if (line.Rendition != LineRendition.SingleWidth)
                throw new InvalidOperationException("Unsupported row rendition.");
            if (row != first && !lines[row - 1].Wrapped) output.Write("\r\n");
            foreach (var cell in line.Cells)
            {
                if (cell.IsWideContinuation) continue;
                if (!style.HasValue || !style.Value.Equals(cell.Attributes)) { Style(output, cell.Attributes); style = cell.Attributes; }
                if (link != cell.HyperlinkUri) { Hyperlink(output, cell.HyperlinkUri); link = cell.HyperlinkUri; }
                if (protection != cell.IsProtected) { output.Write(cell.IsProtected ? "\u001b[1\"q" : "\u001b[0\"q"); protection = cell.IsProtected; }
                var text = cell.Rune.Value == 0 ? " " : cell.Text;
                if (text.Any(char.IsControl)) throw new InvalidOperationException("Unsafe cell text.");
                output.Write(text);
            }
        }
        Hyperlink(output, null); output.Write("\u001b[0\"q");
    }

    private static void RestoreBuffer(VtWriter output, BufferRestorationSnapshot buffer, bool autoWrap)
    {
        output.Write("\u001b[3g");
        foreach (int tab in buffer.TabStops) { Position(output, 0, tab); output.Write("\u001bH"); }
        Style(output, buffer.SavedAttributes);
        output.Write(buffer.SavedProtection ? "\u001b[1\"q" : "\u001b[0\"q");
        if (buffer.SavedCharacterSet is not ("B" or "0" or "A"))
            throw new InvalidOperationException("Unsupported saved character set.");
        output.Write($"\x0f\u001b({buffer.SavedCharacterSet}");
        Position(output, buffer.SavedY, buffer.SavedX); output.Write("\u001b7\u001b(B");
        output.Write($"\u001b[{buffer.ScrollTop + 1};{buffer.ScrollBottom + 1}r");
        if (buffer.LeftRightMargins)
            throw new InvalidOperationException("xterm does not support left/right margin restoration.");
        Mode(output, 45, buffer.ReverseWraparound); Mode(output, 6, buffer.OriginMode);
        Mode(output, 7, autoWrap);
        int row = buffer.Content.CursorY - (buffer.OriginMode ? buffer.ScrollTop : 0);
        int col = buffer.Content.CursorX;
        Position(output, row, col);
        if (buffer.WrapPending)
        {
            var cells = buffer.Content.Lines[buffer.Content.HistoryCount + buffer.Content.CursorY].Cells;
            int glyph = col;
            while (glyph > 0 && cells[glyph].IsWideContinuation) glyph--;
            var cell = cells[glyph];
            Position(output, row, glyph); Style(output, cell.Attributes);
            Hyperlink(output, cell.HyperlinkUri); output.Write(cell.IsProtected ? "\u001b[1\"q" : "\u001b[0\"q");
            output.Write(cell.Text);
        }
        Style(output, buffer.Attributes); Hyperlink(output, buffer.Hyperlink);
        output.Write(buffer.Protection ? "\u001b[1\"q" : "\u001b[0\"q");
    }

    private static void Position(VtWriter output, int row, int col) => output.Write($"\u001b[{row + 1};{col + 1}H");
    private static void Mode(VtWriter output, int mode, bool value) => output.Write($"\u001b[?{mode}{(value ? 'h' : 'l')}");
    private static void Hyperlink(VtWriter output, string? uri)
    {
        if (uri?.Any(char.IsControl) == true) throw new InvalidOperationException("Unsafe hyperlink.");
        output.Write($"\u001b]8;;{uri}\u001b\\");
    }
    private static void Style(VtWriter output, CellAttributes attributes)
    {
        output.Write("\u001b[0");
        foreach (var (flag, code) in new (CellFlags, string)[] { (CellFlags.Bold, "1"), (CellFlags.Faint, "2"),
            (CellFlags.Italic, "3"), (CellFlags.Underline, "4"), (CellFlags.Blink, "5"),
            (CellFlags.Inverse, "7"), (CellFlags.Invisible, "8"), (CellFlags.Strikethrough, "9"),
            (CellFlags.DoubleUnderline, "4:2"), (CellFlags.CurlyUnderline, "4:3"), (CellFlags.Overline, "53") })
            if (attributes.Flags.HasFlag(flag)) output.Write($";{code}");
        WriteColor(output, attributes.Foreground, 38); WriteColor(output, attributes.Background, 48);
        output.Write("m");
    }
    private static void WriteColor(VtWriter output, TermColor color, int code)
    {
        if (color.Kind == ColorKind.Indexed) output.Write($";{code};5;{color.Index}");
        else if (color.Kind == ColorKind.Rgb) output.Write($";{code};2;{color.R};{color.G};{color.B}");
    }
    private sealed class SnapshotTooLargeException() : InvalidOperationException;
    private sealed class VtWriter : IDisposable
    {
        private readonly MemoryStream stream = new();
        public void Write(string text) => Write(Encoding.UTF8.GetBytes(text));
        public void Write(ReadOnlySpan<byte> bytes)
        {
            if (stream.Length + bytes.Length > MaximumBytes) throw new SnapshotTooLargeException();
            stream.Write(bytes);
        }
        public byte[] ToArray() => stream.ToArray();
        public void Dispose() => stream.Dispose();
    }
}
