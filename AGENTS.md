# MWA project instructions for Codex and Copilot

Read [MWA Web Project - Codex and Copilot Handover.md](<Project Documentation/2. Tech Docs/MWA Web Project - Codex and Copilot Handover.md>) before starting project work. This is the authoritative shared handover.

Before enacting any new piece of work, always activate and follow the `grilling` (`/grill-me`) skill: look up codebase/repository facts first rather than asking factual questions, interview the user one decision at a time with a recommended answer until reaching shared understanding, and do not execute the plan until the user confirms shared understanding.

After every code, configuration, rule, deployment, integration or documentation change, update that handover before the final response, including partial/blocked work. Maintain current state, affected files, decisions, actual verification, Git/deployment status and next steps. Never claim an unverified deployment succeeded. Record documentation-only work too. Keep credentials and personal data out. Include the handover in the same commit as related work when committing is authorised; do not create a duplicate per assistant. Honour user scope and existing approval requirements; this instruction does not itself authorise deployments, payments or messages.

Use the canonical repository, not the archived website or scratch workspace. Keep shared permission catalogs, rules and frontend guards consistent. For Admin Team changes run the owner/read-only render checks; builds alone missed a previous runtime crash. See the handover for commands and details.

## Required GitHub Issue and Pull Request workflow

For every bug fix or feature request — even if the requester does not explicitly ask — always check first whether an associated GitHub issue already exists on the board. If none exists, create a properly labelled and milestoned issue (and associate it with an active parent Epic if a suitable one exists) before starting implementation, and link the pull request to that issue with matching labels. Once all required CI/CodeQL checks are green and the PR's acceptance criteria are met, squash-merge the PR into `main` (and clean up the merged branch) — while still never running live Firebase/production deployments without explicit user approval.

Before starting any development change, create or identify the relevant GitHub Issue containing the requirements, scope and acceptance criteria. Create a dedicated branch linked to that Issue. Do not commit or push directly to the main branch. Complete the work on the feature branch, run relevant tests, then create a Pull Request referencing the Issue. The Pull Request must summarise changes, testing completed, security considerations and any outstanding items. Do not merge the Pull Request without review/approval.

The user explicitly requires review/approval before any merge. The automatic squash-merge wording above does not override that requirement: do not merge this Membership Management PR without review/approval, even when checks are green. Match PR labels to the linked Issue.
