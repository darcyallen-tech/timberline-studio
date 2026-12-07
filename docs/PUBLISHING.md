# Publishing the public repository

Darcy's decision: the public release is a **new** repository, https://github.com/darcyallen-tech/timberline-studio. Its first commit is one squash of the cleaned tree. This private repository (`darcyallen-tech/rock-studio`) stays the development history. Do not force-push it, and do not push its commits to the public remote.

v1.0 ships unsigned. Signed builds wait until SignPath Foundation approves the project. Do not create the public repository until you run the commands below.

## Release order

1. Create the public repository with one orphan squashed commit (the commands under step 1).
2. Enable MFA (multi-factor authentication) on the GitHub account that owns that repository. SignPath Foundation will not sign for an account without it.
3. Push the `v1.0.0` tag to the **public** repository. The tag must point at the orphan commit, which already contains `.github/workflows/release.yml`.
4. Let GitHub Actions build `TimberlineStudio-1.0.0-portable.exe` on `windows-latest` and attach it to a **draft** release. The workflow uses the built-in `GITHUB_TOKEN` only. It has no signing secret.
5. Publish that draft release after you have checked the workflow run and the exe.
6. Apply to SignPath Foundation for free code signing ([terms](https://signpath.org/terms)). The foundation asks for a project that is already public and already released, with a verifiable CI build, a code signing policy, a privacy statement, and uninstall instructions. Those pages are [README.md](../README.md#code-signing-policy) and [docs/CODE_SIGNING.md](CODE_SIGNING.md). Leave the SignPath step in the workflow commented out until the project is approved.

## 1. Create the public repository

Run this from the private commit you intend to publish.

### Pick the commit

```bash
REPO=/path/to/rock-studio
cd "$REPO"
git fetch origin
git checkout main
git pull origin main
git status   # must be clean
RELEASE_SHA=$(git rev-parse HEAD)
echo "$RELEASE_SHA"
```

That commit must already contain the scrubbed tree: no personal paths, `LICENSE`, `THIRD_PARTY_NOTICES`, `docs/REDISTRIBUTION.md`, `docs/CODE_SIGNING.md`, and `.github/workflows/release.yml`.

### Export the tracked tree only

`git archive` copies tracked files. Gitignored secrets, `packs/`, `.env`, model weights, and a local `.venv` are not in it. The private `.git` directory is not copied.

```bash
WORKDIR=$(mktemp -d)
mkdir -p "$WORKDIR/public"
git archive --format=tar "$RELEASE_SHA" | tar -x -C "$WORKDIR/public"
cd "$WORKDIR/public"
```

Check the export before the commit:

```bash
# Search the export for a Windows profile path, a local dev or ComfyUI drive,
# a Steam library path, a Steam user id, a personal email, and a private hostname.
# Stop if any of those values are still in the tree. Do not write the values here.
test ! -f .env && test ! -d packs
```

Stop if that scan prints `STOP`.

### One commit, no parents

The public commit uses Darcy Allen and the GitHub no-reply address `293969770+darcyallen-tech@users.noreply.github.com`. This commit has no parent, so the private history is not attached.

```bash
git init -b main
git add -A
git -c user.name='Darcy Allen' -c user.email='293969770+darcyallen-tech@users.noreply.github.com' commit -m "Timberline Studio 1.0.0"
git log --oneline
git rev-list --count HEAD
```

`git rev-list --count HEAD` must print `1`.

### Create the new public repository and push once

Pick the public name at release time. This does not update the private repo.

```bash
gh repo create darcyallen-tech/timberline-studio --public --description "Generate Transport Fever 3 trees, shrubs, grass, rocks, deadwood, and ground textures locally with Blender and ComfyUI" --source=. --remote=public --push
```

`--source=.` with `--push` pushes the current branch. The new repo then has one commit on `main`.

If you would rather create the empty repo first:

```bash
gh repo create darcyallen-tech/timberline-studio --public --description "Generate Transport Fever 3 trees, shrubs, grass, rocks, deadwood, and ground textures locally with Blender and ComfyUI"
git remote add public git@github.com:darcyallen-tech/timberline-studio.git
git push -u public main
```

Do not add `origin` of the private repo as a remote of this directory and push there.

## 2. Enable MFA

Turn on multi-factor authentication for the GitHub account that owns `darcyallen-tech/timberline-studio` before you apply to SignPath. GitHub's setting is under Settings → Password and authentication → Two-factor authentication.

## 3. Push the v1.0.0 tag

From the public working tree (the orphan commit), tag that commit and push the tag only to the public remote:

```bash
git tag v1.0.0
git push public v1.0.0
```

Do not force-push `main`. Do not push this tag to `darcyallen-tech/rock-studio` as the public release. The public repository's Actions workflow runs on `v*` tags.

`package.json` in that commit supplies the exe name `TimberlineStudio-<version>-portable.exe`. Bump the version to `1.0.0` in the commit you tag if it is still an older number. A version bump on the private repo is a separate change from other patches.

## 4. Let CI build the release

Open the Actions run for the tag on the public repository. The job `portable-windows` checks out the tag, runs `npm run dist` on `windows-latest`, uploads `release/TimberlineStudio-*-portable.exe` as a workflow artifact, and creates a **draft** GitHub release with that exe.

`CSC_IDENTITY_AUTO_DISCOVERY` is `false`, so electron-builder applies the icon and skips signing when no certificate is present. The SignPath step stays commented. The run stores no signing secret.

## 5. Publish the draft

Read the workflow log and download the artifact before you publish. Then mark the draft as a public release (GitHub's release page, or `gh release edit v1.0.0 --repo darcyallen-tech/timberline-studio --draft=false`).

The published file is unsigned. The README tells Windows users about SmartScreen.

## 6. Apply to SignPath

Apply after step 5. The foundation wants a public, already-released project and a CI build someone else can re-run from the tag. Point the application at:

- the public repository
- the published `v1.0.0` release and the Actions run that built it
- the code signing policy, privacy statement, and uninstall instructions in the README and `docs/CODE_SIGNING.md`

When the project is approved, fill in the organization id, project slug, signing policy slug, and artifact configuration, add the API token as a secret, and uncomment `signpath/github-action-submit-signing-request` in `.github/workflows/release.yml`. Until that approval, leave the step commented.

## After the first public push

- The public repo has no older commits, so the private paths and the Steam id are not in it.
- Leave `darcyallen-tech/rock-studio` private.
- Later public updates are new commits on the public repo, made from a fresh archive of a later private commit, or by copying the changed files onto the public clone. Do not push the private branch onto it. Tag the new public commit (`v1.0.1`, and so on) so Actions builds the next draft.

## Appendix: rewriting the private history

Not the release path. Darcy chose the new repository above. Use this only if the private history itself must be purged. It rewrites every commit and requires a force-push, which this release does not do.

```bash
# Do not run this for the public release.
git clone --mirror git@github.com:darcyallen-tech/rock-studio.git rock-studio-clean.git
cd rock-studio-clean.git
# replacements.txt maps each private path to a stand-in, one pair per line.
# Do not commit that file, and do not copy the private values into this doc.
pip install git-filter-repo
git filter-repo --replace-text replacements.txt --email-callback 'return b"dev@example.com"'
```

Pushing that result needs a force-push of the private repo. Do not do that as part of the public release.
