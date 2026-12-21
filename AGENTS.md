# Jobs workspace

Keep personal data, passwords, verification codes, private configuration and licensed sources out of Git and logs. Resolve paths from the current checkout. Preserve live forms and other sessions' work.

When a Codex conversation starts with a screenshot or interface snapshot and has no descriptive title, use `set_thread_title` to name it from the visible subject and any discussion. Name it even if the user sends only an image.

## Development and applications

- For development, use current code, tests and evidence. Read the relevant section of [the project README](README.md) as needed. Local `notes/`, `.qa/`, `work/` and dated archives hold history and evidence. Skip them at startup.
- For actual applications use the installed `jobs-apply` skill, native Jobs tools and the requested browser. Mark AI ownership before browser writes. Editing code or guidance never starts an application. Read `notes/application-handoff-current.md` only to resume or investigate a stopped run. See the [MCP reference](services/jobs-radar/README.md#mcp-reference) for parameters and recovery.
- When a task needs personal facts or attachments, use the application's bound server Profile. `get_profiles` returns facts and attachment metadata only. Respect user corrections, keep unknowns unresolved and never substitute recovery files. The standing `terms` preference in [answer-policy.json](services/jobs-radar/jobs_radar/answer-policy.json) covers employer terms including non-compete, arbitration and repayment. Payments and commitments outside its scope require resolution.

## Investigating and fixing bugs

Trace a report to the deciding code and evidence. For a live page inspect `get_browser_pages` and field outcomes. For a closed one use `get_browser_history` and `get_page_outcomes`. Check `uploadHealth` for missing runs. History may be redacted or synthetic. Never refresh or resubmit for evidence. If the cause remains unclear, state where the trace ends and what's missing.

Fix the root cause and verify the affected behavior. For a field alias or selector, check the mapping or control directly. Keep a regression only when it catches a distinct failure that matters. Test shared behavior once and reserve full flows for failures that depend on interactions between steps. Prioritize critical wrong answers and duplicate submissions. If blocked, keep one line in `notes/open-items.md` until resolved. Leave the old ATS case index frozen.

For wrong answers check the binding, Profile and scoped saved answers, then local matching, model judgment and operator edits. Generalize by question class. Put recurring preferences in the Profile and shared policy. Avoid employer-specific prompts, regexes and option sets. Keep the answer prompt within 30 lines. Use all applicable saved answers as inputs and AI as fallback. Preserve human review and the [runtime contracts](extensions/speedyapply-local/source/ARCHITECTURE.md) without new proof requirements before filling. Change controls only for demonstrated problems or a better general solution.

## Delivery

- For the local Chrome extension, edit the primary checkout in `extensions/speedyapply-local`. Chrome reads field rules, controls, ATS adapters and background modules directly from `source/` and `src/custom/` through `dist/`. Save and ask the user to reload the extension once active forms are safe. Skip npm, builds and test runs for routine field edits. Never edit `dist/` or refresh a live form. Verify browser and ATS behavior separately.
- Run `npm run build` for UI changes or to set up the unpacked installation after changing dependencies, the manifest, host matches or `src/startup/`. For shared schema or policy inputs run `node scripts/generate-contracts.mjs`. Local builds write assets in place. Do not use version numbers to infer whether a field fix is running.
- Check the affected behavior directly. Tests are optional. Use a focused test only when it answers an open question. Reserve `npm run verify` for explicit full regression work. Report failed checks.
- Release services only from committed code via [release.sh](services/jobs-radar/deploy/release.sh). Use `--release-code tests/test_<feature>.py` from the current production base for compatible business logic. Keep full releases for migrations, runtime and shared contract changes. Prefer `--release-web` for compatible website-only releases to avoid running Docker. See the [release contract](services/jobs-radar/deploy/RELEASE.md) for build and rollback. Never copy individual files to production. Use the private workspace's `JOBS_RADAR_HOST` and `JOBS_RADAR_KEY`. On the restored Mac check `~/Projects/_private/Keys/Siyi.pem` before reporting a missing key.
- For HeroUI work use `heroui-react-pro`, `heroui-pro-design-taste` and the HeroUI Pro MCP. The private package is `@agile-avocation/ui-pro`. Check both clients' lockfiles and the shared archive in `services/jobs-radar/web/vendor/`.
