# Third-party notices for Auto-PM v1.0.0-beta.1

This release distributes source and build instructions. Docker images, Python wheels, npm packages, hosted services and model weights are obtained separately. Their respective owners retain their rights. The Auto-PM licence grants no rights over those components. Auto-RAG is first-party code.

## What installation retrieves

| Component | Terms and source |
| --- | --- |
| Database and cache | [PostgreSQL](https://www.postgresql.org/about/licence/), [Redis 7.4 licensing options](https://github.com/redis/redis/blob/7.4/LICENSE.txt) |
| Automation and documents | [n8n Sustainable Use Licence and enterprise exclusions](https://github.com/n8n-io/n8n/blob/master/LICENSE.md), [Outline Business Source License](https://github.com/outline/outline/blob/main/LICENSE), [Dex](https://github.com/dexidp/dex) |
| Tracking and search | [OpenProject Community, GPL v3](https://github.com/opf/openproject), [DeGoog, AGPL v3](https://github.com/degoog-org/degoog), [DDGS](https://pypi.org/project/ddgs/) |
| Model and coding runtimes | [Ollama](https://github.com/ollama/ollama/blob/main/LICENSE), [OpenCode](https://github.com/anomalyco/opencode/blob/dev/LICENSE). Model terms are separate. |
| Container and language tools | [Docker CLI](https://github.com/docker/cli), [Compose](https://github.com/docker/compose), [Node.js](https://github.com/nodejs/node/blob/main/LICENSE), [Python](https://docs.python.org/3/license.html) |
| Workspace dependencies | See [npm lock](workspace/package-lock.json) for resolved versions and declared licences. [axe-core](https://github.com/dequelabs/axe-core) is covered by MPL 2.0. |
| Python packages | [Runner lock](requirements.lock), [indexer requirements](infra/onboarding/indexer-requirements.txt) and [search build](workspace/Dockerfile.ddgs) identify the package sources and versions. |

Use the [Compose definitions](compose.yaml) and referenced Dockerfiles to identify image versions and digests. Check the terms supplied with the exact installed versions. See [commercial use and costs](docs/user-docs/third-party-services.md) before provisioning. Retain all applicable notices, licences and corresponding source obligations if distributing built images separately.
