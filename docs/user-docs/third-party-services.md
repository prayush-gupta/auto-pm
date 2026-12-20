# Third-party services, licences and costs

An Auto-PM licence covers Auto-PM. It does not buy third-party subscriptions, hosting, support, API credits or model rights. You pay each provider directly for any plan or usage your organisation needs. Some services allow free internal use. Check your intended use before you start.

## Choose how to run each service

- **Self-host here** asks the installer to run the selected service and its dependencies on your Docker host. You supply compute, storage and backups. Check each component’s terms, even if the image downloads for free.
- **Connect existing** uses a service you already operate or subscribe to, where supported. Confirm that your account permits API access and the intended use. Your provider may charge for calls or storage.
- **Skip for now** lets you check terms first. A dependent tool may still need a local service. Read the dependencies and model downloads on the review screen before starting.

Connection tests check technical access. They cannot verify a licence or spending limit. Ask your administrator before connecting a company account.

| Service | What to check |
| --- | --- |
| n8n | [Internal-use terms](https://github.com/n8n-io/n8n/blob/master/LICENSE.md), [plans](https://n8n.io/pricing/) and [commercial embedding](https://n8n.io/oem/). Check before running workflows for paying customers. |
| Outline | [Document service restrictions](https://github.com/outline/outline/blob/main/LICENSE) and [plans](https://www.getoutline.com/pricing). Check before letting customers control teams and documents. |
| Outline dependencies | The local installation uses [Redis 7.4](https://github.com/redis/redis/blob/7.4/LICENSE.txt), PostgreSQL and Dex. Check Redis terms before offering its functionality to others. |
| OpenProject | Check [Community terms](https://github.com/opf/openproject) and [paid features](https://www.openproject.org/pricing/). |
| Ollama, models and cloud AI | [Ollama’s licence](https://github.com/ollama/ollama/blob/main/LICENSE) covers the runtime. Check each model card for commercial rights and your provider’s pricing for API calls, embeddings and generated output. |
| Search and indexing | Auto-RAG can use local models, DDGS and [DeGoog](https://github.com/degoog-org/degoog). Check each search engine’s rules on automated access, quotas and data use. |
| Runner and infrastructure | Check your coding provider’s plan, your hosting costs and [Docker Desktop subscription requirements](https://www.docker.com/legal/docker-subscription-service-agreement/). |

If you change from internal use to serving customers, review the terms again. Your provider agreement and the terms for your installed version govern. Auto-PM remains responsible for its own distribution and service obligations.
