# Security

issue-runner starts Claude Code sessions that run commands in worktrees of
your repository, by default without permission prompts. Treat issue text as
untrusted input: a session reads the issue it works on.

## Reporting a problem

Please report security problems privately through
[GitHub security advisories](https://github.com/iamnotdou/issue-runner/security/advisories/new),
not in a public issue. You will get an answer within a week.

Useful to include: what you ran, what happened, what you expected, and the
version (`bun pm ls -g | grep issue-runner`).
