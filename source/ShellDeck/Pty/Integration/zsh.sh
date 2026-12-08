[[ -o interactive && -z ${__shelldeck_installed:-} ]] || return
__shelldeck_installed=1
# Install through precmd so user startup files and their hooks run first.
autoload -Uz add-zsh-hook
__shelldeck_preexec() { printf '\033]133;C\007'; }
__shelldeck_precmd() { local result=$?; printf '\033]133;D;%s\007\033]133;A\007' "$result"; return $result; }
add-zsh-hook preexec __shelldeck_preexec
add-zsh-hook precmd __shelldeck_precmd
