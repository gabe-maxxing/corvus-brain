# Security

Anyone who knows an unprotected ntfy topic name can read and publish messages,
including forged STEER and ANSWER lines. Use independent, unguessable topic
names or a self-hosted HTTPS server with access control. Rotate a topic or
credential if it becomes public. Store credentials in environment or Actions
secrets and restrict repository write access to the seats that need it.

Treat titles, messages, archives, task links and model output as untrusted
data. Verify directions against an authorized repository collaborator or the
task owner. A message cannot grant shell, secret or account access. Review
any PR before merging. Run workflows with write credentials only from trusted
code. Never publish credentials, client data or private logs. Git archives
retain messages even after ntfy expires them. The secret-pattern checker
catches only common formats.

Enabled council, conductor and dispatch jobs send selected messages and task
text to configured model providers. Choose the inputs, provider and access
policy before enabling those workflows. Use a private security advisory
or a private maintainer channel to disclose a vulnerability.

Public MCP contributions carry untrusted data. The MCP writer stores all
contributor fields in private Postgres and sends fixed receipts. The mirror
validates receipt syntax and writes only IDs to the dated inbox. Council
prompts, task state and steering exclude the public source. The daily seat
stores quoted excerpts privately and sends only counts over its operator
topic. Keep its database login out of the public service and treat every
excerpt as contributor-supplied text when reading the report.
