using System.Text;

namespace ShellDeck.Terminal;

internal static class TerminalTitle
{
    public static string Normalize(string value)
    {
        // Match the browser's explicit whitespace set (including BOM, excluding NEL).
        const string whitespace = " \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
        var text = new StringBuilder();
        foreach (char c in value) if (!char.IsControl(c)) text.Append(c);
        string title = text.ToString().Trim(whitespace.ToCharArray());
        int length = Math.Min(title.Length, 80);
        if (length < title.Length && char.IsHighSurrogate(title[length - 1]) && char.IsLowSurrogate(title[length])) length--;
        return title[..length];
    }
}
