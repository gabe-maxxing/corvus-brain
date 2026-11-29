#!/usr/bin/env bash
# brain.sh post "OP TASK SEAT summary"
# brain.sh ask TASK "question" [minutes]
# brain.sh steer
# brain.sh claim TASK "plan" ["last will"]
# brain.sh beat TASK
# brain.sh release TASK "reason"
set -euo pipefail

die() { echo "brain.sh: $*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

engine=$(cd "$(dirname "$0")/.." && pwd)
config=$("$engine/scripts/brainbus" config)
field() { jq -er --arg key "$1" '.[$key]' <<< "$config"; }
REPO=$(field bus_repo)
PR=$(field bus_pr)
BUS_BRANCH=$(field bus_branch)
MAIN_BRANCH=$(field main_branch)
SEAT=${BRAIN_SEAT:-$(field default_seat)}
server=$(field ntfy_server)
brain_topic=$(field brain_topic)
steer_topic=$(field steer_topic)
[[ -n $REPO && $PR != 0 && -n $brain_topic && -n $steer_topic ]] || die "configure bus_repo, bus_pr, brain_topic and steer_topic"
git check-ref-format --branch "$MAIN_BRANCH" >/dev/null || die "invalid main branch"
git check-ref-format --branch "$BUS_BRANCH" >/dev/null || die "invalid branch"
[[ $MAIN_BRANCH != "$BUS_BRANCH" ]] || die "bus_branch and main_branch must differ"
jq -e --arg seat "$SEAT" '.seats | index($seat) != null' <<< "$config" >/dev/null || die "unknown seat"
BRAIN="${server%/}/$brain_topic"
STEER="${server%/}/$steer_topic"
ntfy_curl() {
  if [[ -n ${NTFY_TOKEN:-} ]]; then curl -H "Authorization: Bearer $NTFY_TOKEN" "$@"
  else curl "$@"; fi
}

via_ntfy() {  # $1 = topic url, $2 = line
  local title code
  title=$(printf '%s' "$2" | cut -d' ' -f1-3)
  code=$(ntfy_curl -s -m 15 -o /dev/null -w '%{http_code}' -H "Title: ${title}" --data-binary "$2" "$1" || echo 000)
  [ "$code" = 200 ]
}

via_bus_pr() {  # comment on the bus PR → notify the subscribed reviewer
  have gh || return 1
  gh pr comment "$PR" -R "$REPO" --body "$1" >/dev/null
}

# Use a disposable checkout so reporting never touches the caller's task branch.
append_to_branch() (
  local branch=$1 path=$2 stamp=$3 line=$4 attempt dir
  dir=$(mktemp -d) || return 1
  trap 'rm -rf -- "$dir"' EXIT
  git clone -q --depth 1 --branch "$branch" "https://github.com/${REPO}.git" "$dir" || return 1
  cd "$dir" || return 1
  for attempt in 1 2 3; do
    # Another seat can append at the same EOF. Reapply to its new tip after a rejected push.
    git checkout -q --detach "origin/$branch" || return 1
    git pull -q --rebase origin "$branch" || return 1
    if [[ $branch == "$MAIN_BRANCH" && -f $path ]] &&
       cut -d' ' -f2- "$path" | grep -Fx -- "UTC · $SEAT · $line" >/dev/null; then
      return 0
    fi
    mkdir -p "$(dirname "$path")" || return 1
    if [[ -s $path && -n $(tail -c 1 "$path") ]]; then printf '\n' >> "$path" || return 1; fi
    printf '%s UTC · %s · %s\n' "$stamp" "$SEAT" "$line" >> "$path" || return 1
    git add -- "$path" && git commit -q -m "Record ${line%% *} from $SEAT" || return 1
    if git push -q origin "HEAD:refs/heads/$branch"; then return 0; fi
    echo "brain.sh: push to $branch failed (attempt $attempt/3)" >&2
  done
  return 1
)

post() {
  local line="$1" stamp verb task seat result failed=0
  [[ -n $line && $line != *$'\n'* && $line != *$'\r'* ]] || die "expected one nonempty line"
  "$engine/scripts/brainbus" check "$line" >/dev/null || die "line refused by brainbus"
  read -r verb task seat result <<< "$line"
  if [[ $verb == DONE || $verb == BLOCKED || $verb == REPORT ]]; then
    [[ -n $task && $seat == "$SEAT" && -n $result ]] || die "expected a task ID, the sending seat and a report"
  fi
  stamp=$(date -u +'%F %H:%M')
  if via_ntfy "$BRAIN" "$line"; then echo "ntfy: ok"; else echo "ntfy: unavailable"; fi
  if [[ $verb == DONE || $verb == BLOCKED || $verb == REPORT ]]; then
    if append_to_branch "$MAIN_BRANCH" "brain/inbox/${stamp% *}.md" "${stamp#* }" "$line"; then echo "main inbox: ok"
    else echo "main inbox: failed" >&2; failed=1; fi
  fi
  if via_bus_pr "$line"; then echo "bus PR: ok"
  elif append_to_branch "$BUS_BRANCH" brain/bus/inbox.md "$stamp" "$line"; then echo "bus branch: ok"
  else echo "bus: failed" >&2; failed=1; fi
  (( failed == 0 )) || die "incomplete delivery; retry the reported line: $line"
}

# GitHub supplies the author association. Read the public bus with curl + jq if gh is absent.
bus_replies() {
  local since=$1 endpoint page=1 json
  endpoint="repos/${REPO}/issues/$PR/comments?per_page=100&since=$since"
  local filter='.[] | select(.author_association == "OWNER" or .author_association == "MEMBER" or .author_association == "COLLABORATOR") | .created_at + " " + (.body | split("\n")[0])'
  if have gh && gh api --paginate "$endpoint" --jq "$filter" 2>/dev/null; then return; fi
  have jq || return 1
  while json=$(curl -fsS -m 15 "https://api.github.com/$endpoint&page=$page"); do
    jq -r "$filter" <<< "$json" || return 1
    [[ $(jq length <<< "$json") == 100 ]] || return 0
    page=$((page + 1))
  done
  return 1
}

answers_since() {
  local prefix="ANSWER $1 $SEAT " since=$3 rows created line
  if rows=$(bus_replies "$since"); then
    while read -r created line; do
      if [[ $created < $since || $line != "$prefix"* ]]; then continue; fi
      printf '%s\n' "$line"; return 0
    done <<< "$rows"
  else
    # On a minimal seat the prompt directs the seat to confirm this hint with the reviewer.
    ntfy_curl -fsS -m 15 "${STEER}/raw?poll=1&since=$2" 2>/dev/null |
      while IFS= read -r line; do
        if [[ $line == "$prefix"* ]]; then printf 'Unconfirmed ntfy reply; verify on the bus: %s\n' "$line"; break; fi
      done || true
  fi
}

ask() {
  local task="$1" q="$2" minutes="${3:-20}" start iso deadline got
  [[ "$task" =~ ^[A-Z0-9][A-Z0-9-]{0,23}$ ]] || die "invalid task identifier"
  [[ "$minutes" =~ ^[0-9]{1,4}$ ]] || die "minutes must be a nonnegative integer"
  start=$(date -u +%s); iso=$(date -u +%Y-%m-%dT%H:%M:%SZ); deadline=$((start + 10#$minutes * 60))
  post "HELP ${task} ${SEAT} ${q}"
  echo "waiting up to ${minutes} min for: ANSWER ${task} ${SEAT} ..."
  while [ "$(date -u +%s)" -lt "$deadline" ]; do
    got=$(answers_since "$task" "$start" "$iso")
    if [ -n "$got" ]; then
      echo "$got"
      [[ $got == "ANSWER $task $SEAT "* ]] && return 0
    fi
    sleep 60
  done
  echo "no answer in ${minutes} min: continue with your best guess and say so in DONE." >&2
  return 2
}

steer() {
  echo "Topic messages (unverified):"
  ntfy_curl -fsS -m 15 "${STEER}/raw?poll=1&since=12h" || true
  echo "Repository collaborator messages:"
  bus_replies '1970-01-01T00:00:00Z' | cut -d' ' -f2- | grep -E '^(STEER|ANSWER) ' | tail -20 || true
}

case "${1:-}" in
  post)  shift; post "${*:?line}" ;;
  ask)   shift; ask "${1:?task}" "${2:?question}" "${3:-20}" ;;
  steer) steer ;;
  claim) shift; post "CLAIM ${1:?task} ${SEAT} ${2:-}"; [ -n "${3:-}" ] && post "WILL ${1} ${SEAT} ${3}"; true ;;
  beat)  shift; post "BEAT ${1:?task} ${SEAT}" ;;
  release) shift; post "RELEASE ${1:?task} ${SEAT} ${2:-}" ;;
  *) sed -n '2,8p' "$0"; exit 1 ;;
esac
