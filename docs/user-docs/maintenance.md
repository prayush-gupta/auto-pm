# Field guide maintenance · 20 December 2026

The [standalone portal](portal.html) contains the guide, diagrams and demonstrations. Readers can use it without running the builder. The files under Gemini are original design references. PLAN and DOC-GAPS describe the older manual.

## Update the published edition

- Edit template.html for the four interactive overviews, the six short guide pages, styling or navigation. Keep the two guide insertion markers. Changes made only in portal.html disappear on rebuild.
- For a manual or reference chapter, edit its Markdown and keep the first heading identical to its entry in 00-index.md. The index controls order. Use blank lines between paragraphs, headings and lists. The small renderer supports second-level headings, simple lists and plain paragraphs.
- For procedures.md keep the procedure identifier, chapter stem, starting condition, numbered instructions and verification paragraph. For workflows.md keep the workflow file stem, stored name, group and chapter stem on the metadata line, followed by trigger, processing, verification and recovery paragraphs.
- Update controls.txt alongside changes to assistant settings. Build reads names, initial values and accepted ranges from workspace/public/execution-settings.js. It also checks the workflow inventory against workflows/canonical. These checks cover names and presence. Review behavior separately when implementation changes.
- From the repository root run `python docs/user-docs/build.py` with Python 3.9 or later. The PowerShell wrapper calls the same builder. Run `python docs/user-docs/verify-portal.py` with Python Playwright and its Chromium browser available. The browser check runs offline. Keep the generated portal and its sources together when updating the repository.
- For standalone distribution, share only portal.html. In the GitHub file viewer, download the raw file and open the saved copy locally. No hosting or installation is required.

## Where to check behaviour before revising

All paths below start at the repository root.

| Reader subject | Source areas to compare |
| --- | --- |
| Entry, projects, document review and publication | workspace/public/app.js, workspace/documentation.cjs, workspace/documentation-export.cjs |
| Roles and record ownership | workspace/iam/policy.cjs, workspace/iam/presets.cjs, workspace/feature-tracker-scope.cjs |
| Planning variants, stale reviews and partial delivery | workspace/planning-v2, workspace/planning-modes.cjs, workspace/delivery-queue.cjs |
| Shared starting software and design | workspace/bootstrap, workspace/project-foundation, workspace/ux-delivery, workspace/public/foundation-execution.js |
| Grooming, answers, splits and changes | workspace/public/story-execution.js, workspace/grooming-mode.cjs, workspace/story-answer-revisions.cjs, workspace/feature-changes.cjs |
| Execution and checks | workspace/public/live-desk.js, runner/live_desk.py, runner/executor.py, runner/qa.py |
| Search, audit and reporting | workspace/intelligence, workspace/audit-review, workspace/reporting and corresponding workspace/public views |
| Connections and assistant settings | workspace/integrations/core/registry.cjs, workspace/public/integration-manager.js, workspace/public/execution-profiles.js |
| Service and automation names | compose.onboarding.yaml, compose.design.yaml, workspace/compose.yaml, infra/observability, workflows/runtime-registry.json, workflows/canonical |

## Limits of this edition

The earlier manual used a single sequence and numbered automation references. The field guide keeps its subject order and paths where practical, separates alternative planning journeys and uses job descriptions. Old portal fragment links may need updating. The route drawings simplify exchanges and omit retries and internal storage hops. Available connectors, reporting, identity choices and deployed automation versions need confirmation for each installation. The workflow registry includes unresolved material. Presence in the repository does not establish activation.

This is a user manual review. It does not certify every code path, deployment, provider or installation. Before publishing installation-specific instructions, compare the enabled services and visible controls with a representative isolated installation. Use a practice Project for any test requiring a write.
