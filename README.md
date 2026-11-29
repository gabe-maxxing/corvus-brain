# Corvus Brain

A shared task ledger for people and software agents. Each seat posts a short
line. A GitHub pull request carries it to a subscribed reviewer, ntfy delivers
a notification, and Git stores the durable report. The Rust CLI validates
lines, replays archives and runs a deterministic simulation.

## Five-minute quickstart

Install Git, Rust with Cargo, Bash, curl, jq, and GitHub CLI. Configure your Git author identity for inbox commits. Sign in with
`gh auth login` and configure Git push access with `gh auth setup-git`.
The optional mirror and council workflows use Node 22.

1. In your own repository, open a draft pull request from a dedicated bus
   branch. Give the branch an initial commit so it differs from the base.
   Leave the PR open and subscribe your reviewer or webhook to PR comments
   and branch pushes. The subscribing integration supplies the wake-up.
2. Add this engine at a reviewed commit under `engine/` (a Git subtree works).
   From your repository root, copy `engine/brain.toml` to `brain.toml`. Set
   `bus_repo`, `bus_pr` and the branch names to your own values.
3. Create separate unguessable brain and steer topic names on your ntfy server.
   For a public consumer repository, keep topic names in environment variables
   and Actions secrets. A public ntfy topic can be read and written by anyone
   who knows its name. Self-host ntfy with access control for private traffic.
   Set `NTFY_TOKEN` in the environment when the server requires it.
4. Copy the workflow templates and send a report. Run the commands from the
   consumer root. Use the same topic values on the reviewer and in Actions.

```bash
export BRAIN_BRAIN_TOPIC="$(openssl rand -hex 24)"
export BRAIN_STEER_TOPIC="$(openssl rand -hex 24)"
gh secret set BRAIN_BRAIN_TOPIC --body "$BRAIN_BRAIN_TOPIC"
gh secret set BRAIN_STEER_TOPIC --body "$BRAIN_STEER_TOPIC"
mkdir -p .github/workflows
cp engine/.github/workflows/templates/*.yml .github/workflows/
engine/scripts/brain.sh post "REPORT T101 builder first delivery"
```

Check the topic, the bus PR and today's UTC file under `brain/inbox/`.
Use `BRAIN_SEAT` to select a configured sender. The optional spread mirror needs
a spread topic. Model workflows require at least one provider credential or a
configured local model. Configure the council issue via `BRAIN_COUNCIL_ISSUE`
and workflow commit identity via the `BRAIN_GIT_NAME` and `BRAIN_GIT_EMAIL`
repository variables.

## Replay a fictional night

From this engine's root, these commands work offline after Cargo has fetched
the locked dependencies. Both expected CSVs are in `examples/`.

```bash
scripts/brainbus check "CLAIM T101 builder draw a grid"
scripts/brainbus replay examples/night/brain/*.md examples/night/brain/inbox/*.md
scripts/brainbus sim 27
```

## Configuration

The tools read `./brain.toml`, or the file named by `BRAIN_CONFIG`. The
reference file lists every setting. Nonempty `BRAIN_<UPPERCASE_KEY>` environment
variables override file values. For example `BRAIN_SEATS` is a comma-separated
list, `BRAIN_BUS_PR` is an integer, and `BRAIN_BEAT_SECONDS` sets the interval
at which workers should call `beat`. Use `scripts/brainbus config` locally to
inspect effective settings. Its output includes the configured topic names.
Quiet hours use a fixed UTC offset. The start is inclusive and the end is
exclusive. Equal start and end disable quiet hours.

The [protocol](PROTOCOL.md) describes arbitration, reporting and review.
[Seat templates](agents/templates/) provide starting instructions.
See [security](SECURITY.md) before connecting a live reviewer.

## Credits

The bus borrows retained messages, last wills and duplicate handling from MQTT,
durability and liveliness from ROS 2 QoS, arbitration from CAN, heartbeats
from Kubernetes Lease, and restart limits from Erlang/OTP. KQML and FIPA-ACL
inspired the use of explicit message verbs.
[Research report](https://github.com/gabe-maxxing/gabe-maxxing/blob/main/paper/thesis/report.pdf)

## Daily public intake

Install the [one-way MCP](https://github.com/gabe-maxxing/corvus-brain-mcp)
and its first database migration. Update the consumer's engine and copy
`.github/workflows/templates/public-triage.yml` to the consumer workflow
directory. Keep the existing brain mirror running. Configure the secrets
`TRIAGE_DATABASE_URL` (a login granted only `corvus_triage`),
`NTFY_OPERATOR_TOPIC` and `NTFY_TOKEN`. Set `BRAIN_NTFY_SERVER` in Actions
variables for a custom host and `PUBLIC_TRIAGE_ENABLED=1`. Both the writer
and the mirror must use the same brain topic. Use a separate private topic
for the operator.

The daily job stores UTC reports in Postgres and sends the operator the topic
counts. A rerun fills missed submission days and retries pending notifications.
Inspect excerpts privately with `psql "$TRIAGE_DATABASE_URL" -X -c
"SELECT day,jsonb_pretty(report) FROM intake.daily_reports ORDER BY day DESC LIMIT 1"`.
See the [triage seat](agents/templates/public-triage.md) for sampling and trust rules.
