# AGENTS.md

## Read first
Read README.md, docs/PRODUCT.md, docs/ARCHITECTURE.md and the assigned issue.
Follow dependency references. Record any intentionally changed product rule in
the relevant docs and PR description; do not silently alter accepted behavior.

## Working method
- Implement one focused issue per branch/PR. Do not merge unrelated scope.
- Build on existing code and contracts. Prefer small maintainable changes.
- If an issue is blocked by an unmerged dependency, stop or work on an
  independent issue; make the dependency explicit.
- Use production-quality input validation, transactional state changes,
  role-scoped access and tests for success, failure and retry paths.
- Add or update tests, run relevant checks and report exact commands/results.
- Never commit secrets, real participant names or party data. Use fictional
  fixtures. Do not deploy to external systems without explicit authorization.
- All game money is virtual. No real-money integration or alcohol-dependent
  mechanics. Voluntary social activities must have alcohol-free alternatives.
- UI text is Swedish and must work on phones and a large TV. Keep code, PRs and
  technical docs in clear English. Use an original visual design.
- Prefer reliability and a fully working core over speculative complexity.

## Completion
A PR links the issue, summarizes behavior and architectural decisions, and
includes acceptance criteria verification. Do not claim a live test that
was not performed. Keep the main branch runnable and document environment
variables and local validation steps.
