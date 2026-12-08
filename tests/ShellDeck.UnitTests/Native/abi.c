#define _GNU_SOURCE
#include <spawn.h>
#include <signal.h>
#include <sys/ioctl.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <sys/prctl.h>
#include <stddef.h>
#include <fcntl.h>
#include <sys/eventfd.h>
#include <stdio.h>
_Static_assert(sizeof(posix_spawnattr_t) == 336, "spawnattr ABI");
_Static_assert(sizeof(posix_spawn_file_actions_t) == 80, "spawn actions ABI");
_Static_assert(sizeof(sigset_t) == 128, "signal set ABI");
_Static_assert(sizeof(siginfo_t) == 128, "siginfo ABI");
_Static_assert(offsetof(siginfo_t, si_pid) == 16, "siginfo PID");
_Static_assert(offsetof(siginfo_t, si_status) == 24, "siginfo status");
_Static_assert(offsetof(siginfo_t, si_code) == 8, "siginfo code");
_Static_assert(sizeof(struct winsize) == 8, "winsize ABI");
_Static_assert(_Alignof(posix_spawnattr_t) <= _Alignof(max_align_t), "spawnattr alignment");
_Static_assert(_Alignof(posix_spawn_file_actions_t) <= _Alignof(max_align_t), "actions alignment");
_Static_assert(POSIX_SPAWN_SETSID == 0x80 && POSIX_SPAWN_SETSIGDEF == 4 && POSIX_SPAWN_SETSIGMASK == 8, "spawn flags");
_Static_assert(O_RDWR == 2 && O_NOCTTY == 0x100 && O_NONBLOCK == 0x800 && O_CLOEXEC == 0x80000, "open flags");
_Static_assert(EFD_NONBLOCK == 0x800 && EFD_CLOEXEC == 0x80000, "event flags");
_Static_assert(TIOCSWINSZ == 0x5414, "resize request");
_Static_assert(SYS_pidfd_open == 434 && SYS_pidfd_send_signal == 424, "pidfd syscalls");
_Static_assert(P_PID == 1 && WEXITED == 4 && WNOHANG == 1 && WNOWAIT == 0x1000000, "wait constants");
_Static_assert(PR_SET_CHILD_SUBREAPER == 36, "subreaper constant");
int main(void) { puts("Linux x64 glibc PTY ABI verified"); }
