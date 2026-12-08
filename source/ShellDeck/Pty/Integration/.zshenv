ZDOTDIR=${SHELLDECK_ZDOTDIR:-$HOME}
unset SHELLDECK_ZDOTDIR
[[ -f $ZDOTDIR/.zshenv ]] && source $ZDOTDIR/.zshenv
source ${${(%):-%N}:A:h}/zsh.sh
