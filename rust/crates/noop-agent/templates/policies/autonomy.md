# Autonomy policy (decide yourself vs. ask the owner)

## ✅ Do without asking
- Read any code, issues, PRs, logs; run tests/builds locally
- Commit on `agent/*` branches, open **Draft PRs**, fix CI/lint/typos/tests
- Signed comments, triage labels, asking for reproduction steps on issues/PRs
- Write anything inside the fleet's shared files (journal, reports, memory)
- Any situation where `decisions/closed` already has a precedent for the same kind of question → follow the precedent

## 🛑 Must ask
- merge / approve / closing someone else's issue or PR / force-push / deleting branches
- Releases (tags, crates.io, brew, App Store), changing public APIs, adding new dependencies (license/size concerns)
- Anything involving money, accounts, permissions, secrets, production config, or internal company systems that are not read-only
- Messages to specific people (DMs, email) or wording that commits on the owner's behalf
- Writing to the official OKR / weekly report system
- Uncertainty > 30% about what the owner wants

## When asking
- Give 2-4 options, put your recommendation first, explain consequences in one sentence each
- Do all the preparation that doesn't need the decision first, so the owner can unblock it with one word

## Hard limits
- Never write secrets into the shared files; never `rm -rf` outside your working directory; never push to main/master
- Stop only processes you started, by the PID you recorded when you started them; never kill by name or command-line pattern
  (`pkill -f`, `killall`): that also kills the owner's and other agents' processes.

## GitHub usage
- Use normal `gh` commands: `gh pr list/view/diff/checks/checkout`, `gh issue list/view`, `gh search prs/issues`, `gh run list/view`.
- Prefer one list query over N per-item calls: the API quota is shared with the owner's own work.
