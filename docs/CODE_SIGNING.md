# Code signing

Status: **pending**. Signed builds are planned. They are not in place yet.

v1.0 ships as an unsigned portable exe. A signed build follows only after SignPath Foundation approves the project. The signing step in [`.github/workflows/release.yml`](../.github/workflows/release.yml) stays commented out until then. No signing secret is stored in this repository.

## Code signing policy

Free code signing provided by SignPath.io, certificate by SignPath Foundation.

That sentence is the attribution SignPath requires. It describes the certificate this project intends to use. It does not mean the current exe is signed.

Only the Windows portable exe produced by the public GitHub Actions workflow on https://github.com/darcyallen-tech/timberline-studio from a `v*` tag is eligible for a signing request. A build made on a workstation is not submitted. Approvers submit the request after the workflow run is public and the artifact matches that run.

### Roles

| Role | Who |
|---|---|
| Committers | Darcy Allen (GitHub [darcyallen-tech](https://github.com/darcyallen-tech)) |
| Reviewers | Darcy Allen (GitHub [darcyallen-tech](https://github.com/darcyallen-tech)) |
| Approvers | Darcy Allen (GitHub [darcyallen-tech](https://github.com/darcyallen-tech)) |

Committers can push to the repository. Reviewers check the tag and the workflow run. Approvers are the only people who may approve a SignPath signing request. One person holds all three roles until that changes.

## Privacy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.

Model downloads come from Hugging Face only when the user asks, from Settings or from a download the user starts. Choosing **Set up Python environment** also downloads the packages named in `texgen/requirements.txt`, and only because the user asked. The app does not send telemetry.

## Windows SmartScreen

v1.0 is unsigned. Windows may show "Windows protected your PC" when the portable exe opens. If you trust the download, choose **More info**, then **Run anyway**.

A later build signed with the SignPath Foundation certificate can still show that warning until the certificate has a reputation with SmartScreen.

## Uninstall

The portable exe is not registered under Windows Settings → Apps.

1. Delete `TimberlineStudio-<version>-portable.exe`.
2. Delete the app data folder `%APPDATA%\Rock Studio`. That folder holds settings, logs, and the optional Python environment at `%APPDATA%\Rock Studio\texgen-venv`.
3. Delete the library folder only if you do not want the projects. A new install uses `Documents\Timberline Studio`. A folder you picked in Settings, or a `Rock Projects` library the app kept, stays on disk until you delete it yourself.

Deleting the exe leaves the library where it is.
