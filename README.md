# Auto-PM

Auto-PM helps teams take an idea through research, requirements, planning, delivery and review. Use your own services or install supported tools locally.

**[Try the live demo](https://prayush-gupta.github.io/auto-pm/demo/)** | **[Open the interactive manual](https://prayush-gupta.github.io/auto-pm/)** | [Download Auto-PM v1.0.0](https://github.com/prayush-gupta/auto-pm/releases/download/v1.0.0/Auto-PM-v1.0.0.zip)

![Auto-PM tool and workflow map](docs/preview.png)

**Try the library renewal example.** Start with one eligible loan and allow one seven-day extension. Record a due date, test a second extension and confirm that fines remain unchanged. The [practice guide](docs/user-docs/practice.md) walks through review and handover. Use a practice destination for connected writes.

[Explore the other projects](https://prayush-gupta.github.io/)

## Install Auto-PM

See the [release notices](THIRD-PARTY-NOTICES.md) for software retrieved by the installer.

Personal non-commercial use and internal business evaluation are free under the [licence](LICENSE). For any commercial use, including self-hosted business operations, [contact the owner at prayushg12@gmail.com](mailto:prayushg12@gmail.com) first to arrange a paid licence. This applies even if you keep the original release without updating.

Read [third-party costs and licences](docs/user-docs/third-party-services.md) and the [installation guide](docs/self-host/quickstart.md) first. From the extracted release ZIP on a fresh Docker host, run

```sh
docker compose up -d --build
```

Open [Auto-PM](http://127.0.0.1:8780) and create the first owner. The release ZIP contains its own Compose file. Running the command from a development checkout can start a different stack.

## Learn Auto-PM

- [Read the field guide on GitHub](docs/user-docs/00-index.md)
- [Explore the interactive manual](https://prayush-gupta.github.io/auto-pm/)
- [Try a practice project](docs/user-docs/practice.md)
- [Look up a procedure](docs/user-docs/procedures.md)
- [Explore workflows](docs/user-docs/workflows.md)
- [Recover interrupted work](docs/user-docs/99-appendix/recovery-playbook.md)
