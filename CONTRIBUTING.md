# Contributing

Use Rust for the protocol and Bash for shell integration. Existing Node modules
own the council and mirror formats. Explain any new JavaScript on its first
line with a `// js:` comment.

Run the same checks as CI from the engine root. The relay fixture uses isolated
Git remotes and notification stubs.

```bash
cargo test --locked --manifest-path bus/Cargo.toml
for f in scripts/brainbus scripts/*.sh tests/*.sh; do bash -n "$f" && shellcheck "$f"; done
bash tests/brain-relay.sh
bash tests/config.sh
node --test council/*.test.mjs
scripts/brainbus sim 27 | diff -u examples/sim.csv -
scripts/brainbus replay examples/night/brain/*.md examples/night/brain/inbox/*.md | diff -u examples/replay.csv -
```

Use fictional seats and tasks in fixtures. Include the command and expected
behavior in PRs. Keep deployment data, topic names and account settings in
the consumer repository or its secret store.
