using System.Buffers.Text;
using System.Globalization;
using System.Security.Cryptography;
namespace ShellDeck.Auth;

internal static class PasswordHashing
{
    public static string Hash(string password)
    {
        ArgumentException.ThrowIfNullOrEmpty(password);
        byte[] salt = RandomNumberGenerator.GetBytes(32);
        byte[] key = Rfc2898DeriveBytes.Pbkdf2(password, salt, 1_000_000, HashAlgorithmName.SHA256, 32);
        return $"pbkdf2$1000000${Base64Url.EncodeToString(salt)}${Base64Url.EncodeToString(key)}";
    }
    public static bool IsValidHash(string stored) => TryParse(stored, out _, out _, out _);
    public static bool Verify(string? password, string stored)
    {
        if (string.IsNullOrEmpty(password) || !TryParse(stored, out int iterations, out var salt, out var key)) return false;
        byte[] actual = Rfc2898DeriveBytes.Pbkdf2(password, salt, iterations, HashAlgorithmName.SHA256, 32);
        return CryptographicOperations.FixedTimeEquals(actual, key);
    }
    private static bool TryParse(string stored, out int iterations, out byte[] salt, out byte[] key)
    {
        iterations = 0; salt = []; key = [];
        if (stored.Length > 256) return false;
        var parts = stored.Split('$');
        if (parts.Length != 4 || parts[0] != "pbkdf2"
            || !int.TryParse(parts[1], NumberStyles.None, CultureInfo.InvariantCulture, out iterations)
            || iterations < 600_000 || iterations > 2_000_000) return false;
        try { salt = Base64Url.DecodeFromChars(parts[2]); key = Base64Url.DecodeFromChars(parts[3]); }
        catch (FormatException) { return false; }
        return salt.Length == 32 && key.Length == 32;
    }
}
