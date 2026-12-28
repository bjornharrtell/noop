#!/usr/bin/env bash
# Noop installer (Linux / macOS)
#   a machine (the default; joins your Noop):  curl -fsSL https://huacnlee.github.io/noop/install.sh | bash -s -- [<noop-url>]
#   the first machine, once (the primary):     curl -fsSL https://huacnlee.github.io/noop/install.sh | bash -s -- --primary
#   a guest on a shared machine:               curl -fsSL https://huacnlee.github.io/noop/install.sh | bash -s -- --guest <noop-url> <code>
#                                              (the line `noop guest invite <label>` prints; no login, no machine key)
set -euo pipefail

HOME_DIR="${NOOP_HOME:-$([ -d "$HOME/.agent-hub" ] && [ ! -d "$HOME/.noop" ] && echo "$HOME/.agent-hub" || echo "$HOME/.noop")}"
APP="$HOME_DIR/app"
REPO="https://github.com/huacnlee/noop.git"
LOG="$HOME_DIR/install.log"
mkdir -p "$HOME_DIR" && : > "$LOG"

if [ -t 1 ]; then B=$'\e[1m'; D=$'\e[2m'; G=$'\e[32m'; Y=$'\e[33m'; R=$'\e[31m'; N=$'\e[0m'; else B= D= G= Y= R= N=; fi
step() { printf "  %s%-30s%s" "$D" "$1" "$N"; }
ok()   { printf "%s✓%s %s\n" "$G" "$N" "${1:-}"; }
warn() { printf "%s!%s %s\n" "$Y" "$N" "$1"; }
run()  { "$@" >>"$LOG" 2>&1; }  # details go to the log, not the screen

on_fail() {
  printf "%s✗%s\n\n  Something went wrong. Asking the AI medic to fix it (details: %s)\n\n" "$R" "$N" "$LOG"
  if command -v bun >/dev/null && [ -f "$APP/backend/src/cli.ts" ]; then
    bun "$APP/backend/src/cli.ts" fix "install.sh failed. Log: $LOG. Finish the installation by rerunning: $0 $*" || true
  elif command -v claude >/dev/null; then
    claude -p "Noop install.sh failed on $(uname -a). Read $LOG, fix the cause, then rerun the installer." --permission-mode acceptEdits || true
  fi
}
trap on_fail ERR

printf "\n%sNoop%s — your own AI team\n\n" "$B" "$N"

step "git";  command -v git >/dev/null || { printf "%s✗%s install git first\n" "$R" "$N"; exit 1; }; ok
step "bun";  if ! command -v bun >/dev/null; then run bash -c "curl -fsSL https://bun.sh/install | bash"; export PATH="$HOME/.bun/bin:$PATH"; else run bun upgrade; fi; ok "$(bun --version)"
step "Noop"
# Rerunning updates the checkout: local edits (a medic's hotfix) are stashed, not lost, and a global
# pull.rebase=true must not turn the fast-forward into a rebase that refuses a dirty tree.
if [ -d "$APP/.git" ]; then
  [ -z "$(git -C "$APP" status --porcelain --untracked-files=no)" ] || run git -C "$APP" stash push -q -m "install: local edits before update"
  run git -C "$APP" pull -q --ff-only --no-rebase || true
else run git clone -q "$REPO" "$APP"; fi
(cd "$APP" && run bun install --frozen-lockfile)
mkdir -p "$HOME/.local/bin"
ln -sf "$APP/bin/noop" "$HOME/.local/bin/noop"; ln -sf "$APP/bin/noop" "$HOME/.local/bin/hub"
ok "$(git -C "$APP" rev-parse --short HEAD)"

if [ "${1:-}" = "--guest" ]; then
  # A guest gets its own revocable token and nothing else: no init, no owner login, no fleet data, no service.
  [ $# -eq 3 ] || { printf "%s✗%s usage: install.sh --guest <noop-url> <code>\n" "$R" "$N"; exit 1; }
  have=(); for c in claude codex; do command -v "$c" >/dev/null && have+=("$c"); done
  step "AI tools"; if [ ${#have[@]} -gt 0 ]; then ok "${have[*]}"; else warn "install claude (or codex) and log in; the guest runs tasks with this account's own login"; fi
  step "guest"; run "$APP/bin/noop" guest join "$2" "$3"; ok
  step "background service"; run "$APP/bin/noop" guest install; ok
  printf "\n  The guest now runs in the background and at every login (stop it with: noop guest uninstall).\n\n"
  exit 0
fi

missing=()
for c in claude codex gh; do command -v "$c" >/dev/null || missing+=("$c"); done
step "AI tools"; if [ ${#missing[@]} -eq 0 ]; then ok "claude, codex, gh"; else warn "missing: ${missing[*]} (install and log in for full capability)"; fi
echo

export NOOP_HOME="$HOME_DIR"
# interactive: email code (joining) or Cloudflare login (--primary); the questions read the terminal, not the piped script
if [ -r /dev/tty ]; then "$APP/bin/noop" init "$@" </dev/tty; else "$APP/bin/noop" init "$@"; fi
step "background service"; run "$APP/bin/noop" install; ok
echo
"$APP/bin/noop" status --brief || true
case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) printf "\n  %sAdd ~/.local/bin to your PATH to use the noop command.%s\n" "$D" "$N";; esac
echo
