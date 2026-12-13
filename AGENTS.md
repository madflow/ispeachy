# Working on Ispeachy

These instructions are for coding agents working in this repository. For API automation see [API and automation](apps/docs/api.md); for installed monitoring agents see [Outbound agents](apps/docs/agents.md).

## Conversational Style

- Keep answers short and concise
- No emojis in commits, issues, PR comments, or code
- No fluff or cheerful filler text (e.g., "Thanks @user" not "Thanks so much @user!")
- Technical prose only, be direct
- Use concise, clear, simple language. Define unavoidable jargon before using it.
- Explain non-trivial designs and problems as: problem, concrete example or short trace, then solution. State why the solution is necessary and distinguish it from optional complexity.
- Prefer concrete behavior and small illustrations over abstract summaries, dense terminology, or unexplained lists of changes.
- When the user asks a question, answer it first before making edits or running implementation commands.
- When responding to user feedback or an analysis, explicitly say whether you agree or disagree before saying what you changed.

## Find the right context

- [README.md](README.md): installation, local setup and common commands.
- [PLAN.md](PLAN.md): open priorities and measurable release criteria. An unchecked acceptance task does not imply the feature is missing.
- [PARITY.md](PARITY.md): inventory against a pinned Kuma version. A missing feature is not automatically scheduled work.
- [IMPLEMENTATION.md](IMPLEMENTATION.md): architecture, invariants, compatibility and verification evidence. Read the relevant sections and confirm behavior in source.
- [apps/docs/](apps/docs/index.md): user, operator and API client instructions, published by VitePress.

## Preserve the product boundaries

- One administrator. Cloudflare uses the application and internal probe Workers; Node/Docker runs independently. Do not silently add paid services, extra Workers or mandatory external dependencies.
- Keep runtime capabilities consistent across contracts, forms, API validation and dispatch. Reject unsupported assignments rather than switching executors or dropping assertions. Distinguish stale coverage from target failure.
- Preserve destination checks, encrypted configuration, lease/version guards and public response filtering. Agent enrollment is not permission to access private targets. Keep credentials, private payloads and one-time values out of logs, fixtures and browser artifacts.
- Do not deploy, migrate a remote database or run a live load test as part of ordinary local verification. Get explicit authorization and confirm the target first.

## Validate changes

Run commands from the repository root with the pinned Node and pnpm versions. Use `make help` or the root package scripts. Prefer focused tests while iterating.

- For documentation, check local links and formatting; run `pnpm --filter @ispeachy/docs build` for published guides.
- For application changes, run `pnpm build` when generated routes or packaging are affected, and `pnpm check` for static checks and Vitest. Exercise SQLite and D1 for persistence changes.
- For UI changes, check English and German, keyboard navigation and retained form values. Run relevant Playwright scenarios. For executor changes test supported and rejected profiles, including no fallback. See [verification commands](IMPLEMENTATION.md#verification-commands) for container suites.

## Keep documentation in sync

Update only the references affected by the change. Record capability changes in the inventory, decisions and reproducible evidence in the engineering reference, and outstanding work in the roadmap. Remove completed tasks instead of appending development diaries. Preserve unresolved failures and distinguish local, container and live evidence.

Document supported behavior, examples, limits and recovery steps in the published guides. Keep roadmaps, test counts and release reports out of them. Update the README when setup or the support matrix changes. Report checks actually run and any that could not be run.
