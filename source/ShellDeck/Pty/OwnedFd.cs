using System.Runtime.InteropServices;
namespace ShellDeck.Pty;

internal sealed class OwnedFd : SafeHandle
{
    public OwnedFd(int fd) : base(-1, true) { SetHandle(fd); }
    public override bool IsInvalid => handle == -1;
    public int Fd => (int)handle;
    protected override bool ReleaseHandle() => Native.close((int)handle) == 0;
}
