# Starting the SGTool roadmap in Devin

Use the following as the first task message after the three planning files have been added to the repository. Keep existing repository rules, including the generated Next.js section in AGENTS.md. If the repository already has a newer AGENTS.md, merge the added Product boundaries, Working agreement and Completion sections rather than replacing it.

---

You are working on SGTool, an independent Team Leader event-planning and race-day operations tool.

Read AGENTS.md, TODO.md, and docs/UI-SPEC.md in full. Follow any more specific repository instructions. Start **SG-00 only**. This is an inventory and reconciliation task, not an implementation task.

1. Confirm the repository, branch, HEAD, worktree status, stack, current route/component structure and existing data models. The roadmap was based on source archive commit 8a043488fe26ca0354949b70793b68962514e818; the current checkout may be newer. Never reset or discard existing changes.
2. Check the current implementation against each roadmap item. Identify what already exists, what is partial, what is missing, and what conflicts with current architecture. Cite actual paths or symbols. Read relevant Next.js version-specific local documentation before proposing implementation.
3. Inspect the actual TL, photographer and admin UI if a safe local/staging environment is available. Capture baseline screenshots for affected screens and public regression. Do not authenticate against production or modify real data to obtain them.
4. Confirm how lifecycle, publication flags, collaboration/autosave, permissions, event dates, GPS submissions, HYROX templates, R2, cron, monitoring and recovery currently work. Do not assume a published tactic is an immutable snapshot.
5. Run safe baseline checks (typecheck, lint, tests, production build where feasible). Identify missing environment prerequisites and record actual results, not estimates. Do not print environment secrets.
6. Update TODO.md with verified status, short evidence and any proposed dependency/order adjustments. Do not mark planned tasks done simply because components exist. Keep the backlog compact. If a requirement is ambiguous, present a concrete decision for review.
7. Return the recommended first implementation task, its files, scope, tests and acceptance checks. Stop for approval.

Do not implement new features, restructure UI, add dependencies, perform production writes, push, merge or deploy in SG-00. Preserve the existing photographer interface and approved admin dashboard.

Report in this format:
- Baseline and scope
- Already implemented / partial / missing (task IDs with evidence)
- Decisions or blockers
- Checks actually run and results
- Recommended next task and review gate

---

## Subsequent task prompt

Implement **SG-NN only**, as defined in TODO.md, under AGENTS.md and docs/UI-SPEC.md. Verify its dependencies and current baseline before editing. Reuse existing components and preserve public and admin protected surfaces. Ask before any material scope change. Implement the smallest complete solution, run its acceptance checks and applicable regression checks, update the task status with evidence, and stop for review. Do not push, merge or deploy without separate authorization.

For review, report: task ID, changed files, behavior, actual tests/results, any screenshots, security/data migration/rollback implications, unresolved limitations and next eligible task.
