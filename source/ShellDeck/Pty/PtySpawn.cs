using System.ComponentModel;
using System.Runtime.InteropServices;
namespace ShellDeck.Pty;

internal static unsafe class PtySpawn
{
    internal static void Check(int code) { if (code != 0) throw new Win32Exception(code); }
    internal static void Sys(int result) { if (result < 0) throw new Win32Exception(Marshal.GetLastPInvokeError()); }
    public static (OwnedFd Master, int Pid) Start(PtySettings settings, int rows, int cols, IReadOnlyDictionary<string, string>? environment = null)
    {
        void* attr = NativeMemory.AllocZeroed(336);
        void* actions = NativeMemory.AllocZeroed(80);
        void* signals = NativeMemory.AllocZeroed(128);
        bool attrReady = false, actionsReady = false;
        OwnedFd? master = null;
        List<nint> strings = [];
        try
        {
            int fd = Native.open("/dev/ptmx", 2 | 0x100 | 0x800 | 0x80000);
            Sys(fd); master = new OwnedFd(fd);
            Sys(Native.grantpt(fd)); Sys(Native.unlockpt(fd));
            byte* path = stackalloc byte[128];
            Check(Native.ptsname_r(fd, path, 128));
            string slave = Marshal.PtrToStringUTF8((nint)path)!;
            var size = new Native.WinSize { Row = (ushort)rows, Col = (ushort)cols };
            Sys(Native.ioctl(fd, 0x5414, ref size));
            Check(Native.posix_spawnattr_init(attr)); attrReady = true;
            Check(Native.posix_spawn_file_actions_init(actions)); actionsReady = true;
            Sys(Native.sigemptyset(signals)); Check(Native.posix_spawnattr_setsigmask(attr, signals));
            Sys(Native.sigfillset(signals)); Check(Native.posix_spawnattr_setsigdefault(attr, signals));
            Check(Native.posix_spawnattr_setflags(attr, 0x80 | 0x04 | 0x08));
            Check(Native.posix_spawn_file_actions_addopen(actions, 0, slave, 2, 0));
            Check(Native.posix_spawn_file_actions_adddup2(actions, 0, 1));
            Check(Native.posix_spawn_file_actions_adddup2(actions, 0, 2));
            Check(Native.posix_spawn_file_actions_addchdir_np(actions, settings.EffectiveWorkingDirectory));
            Check(Native.posix_spawn_file_actions_addclosefrom_np(actions, 3));
            nint Str(string s) { nint p = Marshal.StringToCoTaskMemUTF8(s); strings.Add(p); return p; }
            var arguments = settings.EffectiveArguments;
            var extraEnvironment = new Dictionary<string, string>(environment ?? new Dictionary<string, string>());
            string integration = Path.Combine(AppContext.BaseDirectory, "Pty", "Integration");
            if (settings.ShellIntegration && !arguments.Any(a => a == "-c" || a == "--command" || a == "-l" || a == "--login"))
            {
                switch (Path.GetFileName(settings.EffectiveExecutable))
                {
                    case "bash" when !arguments.Contains("--rcfile") && !arguments.Contains("--init-file"):
                        extraEnvironment["SHELLDECK_LOAD_RC"] = arguments.Contains("--norc") ? "0" : "1";
                        arguments = ["--rcfile", Path.Combine(integration, "bash.sh"), .. arguments.Where(a => a != "--norc")];
                        break;
                    case "zsh" when !arguments.Contains("-f"):
                        extraEnvironment["SHELLDECK_ZDOTDIR"] = settings.EffectiveWorkingDirectory;
                        extraEnvironment["ZDOTDIR"] = integration;
                        break;
                    case "fish":
                        arguments = [.. arguments, "--init-command", "source '" + Path.Combine(integration, "fish.fish").Replace("'", "'\\''") + "'"];
                        break;
                }
            }
            nint[] argv = [Str(settings.EffectiveExecutable), .. arguments.Select(Str), 0];
            string user = Environment.UserName;
            nint[] env = [Str("PATH=/usr/local/bin:/usr/bin:/bin"), Str("TERM=xterm-256color"), Str("LANG=C.UTF-8"),
                Str("HOME=" + settings.EffectiveWorkingDirectory), Str("USER=" + user), Str("LOGNAME=" + user),
                .. extraEnvironment.Select(pair => Str(pair.Key + "=" + pair.Value)), 0];
            fixed (nint* a = argv, e = env)
            {
                Check(Native.posix_spawn(out int pid, settings.EffectiveExecutable, actions, attr, a, e));
                return (master, pid);
            }
        }
        catch { master?.Dispose(); throw; }
        finally
        {
            if (actionsReady) Native.posix_spawn_file_actions_destroy(actions);
            if (attrReady) Native.posix_spawnattr_destroy(attr);
            NativeMemory.Free(attr); NativeMemory.Free(actions); NativeMemory.Free(signals);
            foreach (nint s in strings) Marshal.FreeCoTaskMem(s);
        }
    }
}
