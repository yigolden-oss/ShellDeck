# Loaded only in the directly launched interactive shell.
if [[ ${SHELLDECK_LOAD_RC:-0} == 1 && -f ~/.bashrc ]]; then source ~/.bashrc; fi
unset SHELLDECK_LOAD_RC
if (( BASH_VERSINFO[0] < 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] < 4) )); then return; fi
if [[ $- == *i* && -z ${__shelldeck_installed:-} ]]; then
  __shelldeck_installed=1
  PS0=$'\e]133;C\a'"${PS0-}"
  __shelldeck_prompt() { local result=$?; printf '\033]133;D;%s\007\033]133;A\007' "$result"; return "$result"; }
  if declare -p PROMPT_COMMAND 2>/dev/null | command grep -q 'declare -a'; then
    PROMPT_COMMAND=(__shelldeck_prompt "${PROMPT_COMMAND[@]}")
  else
    PROMPT_COMMAND="__shelldeck_prompt${PROMPT_COMMAND:+; $PROMPT_COMMAND}"
  fi
fi
