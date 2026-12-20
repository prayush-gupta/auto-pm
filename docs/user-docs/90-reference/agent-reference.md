# Services and responsibilities

A service is a program doing a particular job. Some run on the installation and others may receive information elsewhere. This directory describes possible connections. The service map shows examples of the information exchanged.

## Entry and coordination

- Web workspace presents Projects and Features. Planning prepares and reviews proposals. The workflow database stores progress so later actions can refer to saved work.
- IAM means identity and access management. It checks who is signed in and what they may do. Native accounts are managed inside Auto-PM. Authentik can provide shared sign-in where configured. Document and tracker access may need separate checks.
- n8n is a coordinator for linked steps. A webhook is an automatic notice sent from one service to another when something changes. A scanner can also look for work periodically. Dispatch means assigning waiting work for processing.
- PostgreSQL is a database, an organised store for records. Redis and Valkey can keep temporary information or waiting jobs for connected tools. Docker runs programs in separate packages called containers. The installer prepares services for use.

## Research and delivery

- DDGS and DeGoog are web search helpers. The indexer prepares documents for lookup. Intelligence finds relevant sources. Ollama runs models locally. An outside assistant such as Gemini can handle configured research.
- The integration manager directs work to the selected library, tracker, design tool or coding assistant. Penpot has a drawing workspace, storage, an exporter for copies of drawings and a bridge for exchanging design information.
- Runner organises jobs and records results. Coding options include the built-in route and connections such as OpenCode, Codex, Claude Code, Antigravity and GitHub Copilot. The checking tools can exercise the work and capture screen evidence.

## Oversight

- Reporting collects selected records, prepares measures and produces dashboards and presentation copies. Scheduled jobs repeat selected work at agreed times.
- Optional monitoring collects timing and activity information. A gateway forwards those records. SigNoz helps operators trace service problems. Langfuse helps examine assistant activity. These records can contain sensitive details. Share a reference with authorised support instead of copying whole conversations.
