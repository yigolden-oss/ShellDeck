using System.Runtime.InteropServices;

namespace ShellDeck.Pty;

internal unsafe partial class Native
{
 const string Lib="libc.so.6";
 [LibraryImport(Lib, StringMarshalling=StringMarshalling.Utf8,SetLastError=true)] internal static partial int open(string path,int flags);
 [LibraryImport(Lib,SetLastError=true)] internal static partial int close(int fd);
 [LibraryImport(Lib,SetLastError=true)] internal static partial int grantpt(int fd);
 [LibraryImport(Lib,SetLastError=true)] internal static partial int unlockpt(int fd);
 [LibraryImport(Lib)] internal static partial int ptsname_r(int fd,byte* buf,nuint size);
 [LibraryImport(Lib)] internal static partial int posix_spawnattr_init(void* p);
 [LibraryImport(Lib)] internal static partial int posix_spawnattr_destroy(void* p);
 [LibraryImport(Lib)] internal static partial int posix_spawnattr_setflags(void* p,short flags);
 [LibraryImport(Lib)] internal static partial int posix_spawnattr_setsigmask(void* p,void* set);
 [LibraryImport(Lib)] internal static partial int posix_spawnattr_setsigdefault(void* p,void* set);
 [LibraryImport(Lib)] internal static partial int sigemptyset(void* p);
 [LibraryImport(Lib)] internal static partial int sigfillset(void* p);
 [LibraryImport(Lib)] internal static partial int posix_spawn_file_actions_init(void* p);
 [LibraryImport(Lib)] internal static partial int posix_spawn_file_actions_destroy(void* p);
 [LibraryImport(Lib,StringMarshalling=StringMarshalling.Utf8)] internal static partial int posix_spawn_file_actions_addopen(void* p,int fd,string path,int flags,uint mode);
 [LibraryImport(Lib)] internal static partial int posix_spawn_file_actions_adddup2(void* p,int fd,int to);
 [LibraryImport(Lib)] internal static partial int posix_spawn_file_actions_addclosefrom_np(void* p,int fd);
 [LibraryImport(Lib,StringMarshalling=StringMarshalling.Utf8)] internal static partial int posix_spawn_file_actions_addchdir_np(void* p,string path);
 [LibraryImport(Lib,StringMarshalling=StringMarshalling.Utf8)] internal static partial int posix_spawn(out int pid,string path,void* actions,void* attr,nint* argv,nint* env);
 [LibraryImport(Lib,SetLastError=true)] internal static partial nint read(int fd,byte* data,nuint size);
 [LibraryImport(Lib,SetLastError=true)] internal static partial nint write(int fd,byte* data,nuint size);
 [LibraryImport(Lib,SetLastError=true)] internal static partial int ioctl(int fd,nuint request,ref WinSize size);
 [LibraryImport(Lib,SetLastError=true)] internal static partial int kill(int pid,int signal);
 [LibraryImport(Lib,SetLastError=true)] internal static partial int waitpid(int pid,out int status,int options);
 [LibraryImport(Lib,SetLastError=true)] internal static partial int prctl(int op,nuint a,nuint b,nuint c,nuint d);
 [LibraryImport(Lib,SetLastError=true)] internal static partial int poll(PollFd* fds,nuint count,int timeout);
 [LibraryImport(Lib,SetLastError=true)] internal static partial int eventfd(uint initial,int flags);
 [LibraryImport(Lib,SetLastError=true)] internal static partial int waitid(int kind,int pid,void* info,int options);
 [LibraryImport(Lib,SetLastError=true)] internal static partial int syscall(long number,int pid,uint flags);
 [LibraryImport(Lib,EntryPoint="syscall",SetLastError=true)] internal static partial int signal_pidfd(long number,int fd,int signal,nint info,uint flags);
 [LibraryImport(Lib)] internal static partial uint geteuid();
 [LibraryImport(Lib)] internal static partial nint gnu_get_libc_version();
 [StructLayout(LayoutKind.Sequential)] internal struct PollFd { public int Fd; public short Events,Returned; }
 [StructLayout(LayoutKind.Sequential)] internal struct WinSize { public ushort Row,Col,X,Y; }
}
