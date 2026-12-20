# Auto-PM

Auto-PM helps teams take an idea through research, requirements, planning, delivery and review. Use your own services or install supported tools locally.

## Try v1.0.0-beta.1

See the [release notices](THIRD-PARTY-NOTICES.md) for software retrieved by the installer.

Personal non-commercial use and internal business evaluation are free under the [beta licence](LICENSE). For any commercial use, including self-hosted business operations, [contact the owner at prayushg12@gmail.com](mailto:prayushg12@gmail.com) first to arrange a paid licence. This applies even if you keep the original beta without updating.

Read [third-party costs and licences](docs/user-docs/third-party-services.md) and the [installation guide](docs/self-host/beta-quickstart.md) first. From the extracted beta release ZIP on a fresh Docker host, run

```sh
docker compose up -d --build
```

Open [Auto-PM](http://127.0.0.1:8780) and create the first owner. The release ZIP contains its own Compose file. Running the command from a development checkout can start a different stack.

## Learn Auto-PM

- [Read the field guide on GitHub](docs/user-docs/00-index.md)
- [Download the interactive manual](docs/user-docs/portal.html?raw=1) and open it locally
- [Try a practice project](docs/user-docs/practice.md)
- [Look up a procedure](docs/user-docs/procedures.md)
- [Explore workflows](docs/user-docs/workflows.md)
- [Recover interrupted work](docs/user-docs/99-appendix/recovery-playbook.md)
