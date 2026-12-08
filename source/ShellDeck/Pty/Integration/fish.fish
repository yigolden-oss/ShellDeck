if status is-interactive; and not set -q __shelldeck_installed
    set -g __shelldeck_installed 1
    function __shelldeck_pre --on-event fish_preexec
        printf '\e]133;C\a'
    end
    function __shelldeck_post --on-event fish_postexec
        set -l result $status
        printf '\e]133;D;%s\a' $result
    end
    function __shelldeck_prompt --on-event fish_prompt
        printf '\e]133;A\a'
    end
end
