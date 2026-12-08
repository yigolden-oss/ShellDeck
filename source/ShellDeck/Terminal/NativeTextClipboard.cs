using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

namespace ShellDeck.Terminal;

// Xlib connections are confined to this worker. Never change the service environment.
internal static partial class NativeTextClipboard
{
    [LibraryImport("libX11.so.6")] private static partial nint XOpenDisplay(byte[] display);
    [LibraryImport("libX11.so.6")] private static partial int XCloseDisplay(nint display);
    [LibraryImport("libX11.so.6")] private static partial nuint XDefaultRootWindow(nint display);
    [LibraryImport("libX11.so.6")] private static partial nuint XInternAtom(nint display, byte[] name, int only);
    [LibraryImport("libX11.so.6")] private static partial int XPending(nint display);
    [LibraryImport("libX11.so.6")] private static partial int XNextEvent(nint display, nint buffer);
    [LibraryImport("libX11.so.6")] private static partial void XSetAuthorization(byte[] name, int nameLength, byte[] data, int dataLength);
    [LibraryImport("libXfixes.so.3")] private static partial int XFixesQueryExtension(nint display, out int eventBase, out int errorBase);
    [LibraryImport("libXfixes.so.3")] private static partial void XFixesSelectSelectionInput(nint display, nuint window, nuint selection, nuint mask);
    // XSetAuthorization is global: serialize opening authenticated connections.
    private static readonly object connectionGate = new();
    public static async Task Watch(NativeImageClipboard clipboard, byte[] cookie, Func<Action<string>?> capture, CancellationToken cancellation)
    {
        await Task.Factory.StartNew(() => Run(clipboard, cookie, capture, cancellation), cancellation,
            TaskCreationOptions.LongRunning, TaskScheduler.Default);
    }
    private static void Run(NativeImageClipboard clipboard, byte[] cookie, Func<Action<string>?> capture, CancellationToken cancellation)
    {
        nint display = 0, buffer = 0;
        try
        {
            lock (connectionGate)
            {
                XSetAuthorization("MIT-MAGIC-COOKIE-1"u8.ToArray(), 18, cookie, cookie.Length);
                try { display = XOpenDisplay(Encoding.UTF8.GetBytes(clipboard.Display + "\0")); }
                finally { XSetAuthorization([], 0, [], 0); }
            }
            if (display == 0 || XFixesQueryExtension(display, out int eventBase, out _) == 0)
                throw new IOException("Native clipboard monitoring unavailable.");
            XFixesSelectSelectionInput(display, XDefaultRootWindow(display), XInternAtom(display, "CLIPBOARD\0"u8.ToArray(), 0), 7);
            buffer = Marshal.AllocHGlobal(192);
            while (!cancellation.IsCancellationRequested)
            {
                if (XPending(display) == 0) { cancellation.WaitHandle.WaitOne(50); continue; }
                Action<string>? deliver = null;
                while (XPending(display) > 0)
                {
                    XNextEvent(display, buffer);
                    if (Marshal.ReadInt32(buffer) == eventBase) deliver = capture();
                }
                if (deliver is null) continue;
                var info = new ProcessStartInfo(NativeImageClipboard.Executable("xclip"))
                    { RedirectStandardOutput = true, RedirectStandardError = true };
                foreach (var pair in clipboard.Environment) info.Environment[pair.Key] = pair.Value;
                foreach (var arg in new[] { "-selection", "clipboard", "-target", "UTF8_STRING", "-out" }) info.ArgumentList.Add(arg);
                using var process = Process.Start(info)!;
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
                timeout.CancelAfter(TimeSpan.FromSeconds(2));
                try
                {
                    _ = process.StandardError.ReadToEndAsync(timeout.Token);
                    byte[] bytes = new byte[100001]; int count = 0;
                    while (count < bytes.Length)
                    {
                        int read = process.StandardOutput.BaseStream.ReadAsync(bytes.AsMemory(count), timeout.Token).AsTask().GetAwaiter().GetResult();
                        if (read == 0) break;
                        count += read;
                    }
                    if (count is > 0 and <= 100000)
                    {
                        process.WaitForExitAsync(timeout.Token).GetAwaiter().GetResult();
                        if (process.ExitCode == 0 && XPending(display) == 0)
                            deliver(new UTF8Encoding(false, true).GetString(bytes, 0, count));
                    }
                }
                catch (Exception e) when (e is OperationCanceledException or DecoderFallbackException or IOException) { }
                finally { if (!process.HasExited) process.Kill(); process.WaitForExit(); }
            }
        }
        catch (Exception e) when (e is IOException or DllNotFoundException or EntryPointNotFoundException or System.ComponentModel.Win32Exception)
        { Trace.TraceWarning("Native text clipboard monitor unavailable: {0}", e.GetType().Name); }
        finally { if (buffer != 0) Marshal.FreeHGlobal(buffer); if (display != 0) XCloseDisplay(display); }
    }
}
