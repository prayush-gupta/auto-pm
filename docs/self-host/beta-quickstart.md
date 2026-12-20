# Install the Auto-PM beta

Read the [beta licence](../../LICENSE) before installing. Personal non-commercial use and internal business evaluation are free. For any commercial use, [contact the owner at prayushg12@gmail.com](mailto:prayushg12@gmail.com) to arrange a paid licence before installing for business operations or converting a test installation.

Use a fresh Linux x86-64 Docker host or Docker Desktop with Linux containers and current Docker Compose. Use a trusted machine with an internet connection. The installer has access to the Docker socket and can control the host’s Docker engine. Keep it private.

1. Read [third-party costs and licences](../user-docs/third-party-services.md).
2. Verify the beta ZIP against its published SHA-256 checksum. Extract it into an empty folder. Use the folder containing the packaged `compose.yaml`. The development repository has a different default stack.
3. From that folder run the following command.

```sh
docker compose up -d --build
```

Open [Auto-PM](http://127.0.0.1:8780) on the same machine once the database and web service are ready. Create the first owner privately. Select recommended or custom setup, then review each service, dependency and model download. You can connect supported existing systems or defer setup.

Use `docker compose ps` to check startup and `docker compose logs --tail 50 web postgres` for diagnostics. Redact secrets before sharing logs. Use `docker compose stop` and `docker compose start` to pause and resume. Keep the volumes and installation keys. Removing volumes destroys saved data.

This procedure is for a new installation. Do not run it against an existing deployment or reuse its project name, ports or data. See the [field guide](../user-docs/README.md) for daily use.
