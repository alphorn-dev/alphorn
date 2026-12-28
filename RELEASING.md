# Releasing

One release target: the Docker image `ghcr.io/alphorn-dev/alphorn` (mirrored to Docker Hub when `DOCKERHUB_IMAGE` is set). A release is a tag `vX.Y.Z` on `main`; `.github/workflows/docker.yml` does the rest.

## Before

- Every user-facing change has an entry under `## [Unreleased]` in `CHANGELOG.md` (rules in AGENTS.md, "Changelog"). `pnpm release` refuses without entries. Breaking or upgrade-relevant changes go under `### Before you upgrade`.
- `main` is green in CI, and your local `main` equals `origin/main` with a clean working tree (the script checks both).
- Version: semver from the Unreleased section: breaking -> major, `Added` -> minor, only fixes -> patch.

## Release

```sh
pnpm release --dry          # only print version and notes
pnpm release                # scripts/release.sh; pnpm release X.Y.Z sets the version
```

Needs `gh` and `claude`, both logged in. Without a version it takes the next minor with `### Added` entries, else the next patch. The script:

1. refuses unless on `main`, clean, in sync with `origin/main`, `vX.Y.Z` is new and CI is green for that commit;
2. writes the release notes: `### Before you upgrade` word for word, a summary of the other entries by Claude (only the changelog section is sent), the full entries folded below;
3. pins the image version in every deploy template: `render.yaml`, `deploy/dokploy/alphorn/docker-compose.yml`, `deploy/dokploy/alphorn/meta.json`, `deploy/coolify/alphorn.yaml` (when a template is added, add it to `image_files` in the script and here);
4. moves the `Unreleased` entries under `## [X.Y.Z] - <date>`;
5. shows notes and diff and asks `Commit, tag vX.Y.Z and push to origin? [y/N]` (anything else reverts);
6. commits `chore: release vX.Y.Z` with the notes in `.github/release-notes.md`, creates the annotated tag and pushes `main` and the tag atomically.

The prompt reads stdin, so a coding agent confirms with the user first and then runs `printf 'y\n' | pnpm release`.

## What the tag triggers (`docker.yml`)

- CI (`ci.yml`) again, then the image for linux/amd64 + linux/arm64 with tags `X.Y.Z`, `X.Y`, `latest`, `sha-...` (`APP_VERSION` build arg = `X.Y.Z`).
- Docker Hub description synced from `README.md` (only with `DOCKERHUB_IMAGE`).
- GitHub release: body = `.github/release-notes.md`, plus GitHub's generated PR list.
- Docs and website: stable versions start the Claude scheduled task that updates `docs.alphorn.dev` and `alphorn.dev` (needs the secret `CLAUDE_ROUTINE_TOKEN`; the task also runs weekly).

Watch it: `gh run list --workflow docker.yml --limit 3`, then `gh run watch <id> --exit-status`.

## After (manual)

- **Railway template**: set the image tag to `X.Y.Z` in the Railway dashboard (it lives only there, see `deploy/README.md`).
- **Dokploy**: if the template changed beyond the version, open a PR to `Dokploy/templates`.
- **Hosted instance**: deployed separately with `alphorn-ansible`, not by the release.

## Other pushes

- `main`: image tagged `edge` (amd64 only), no release.
- `preview/<name>`: test image tagged `preview-<name>`.

## Don't

- Don't tag by hand or edit the pinned versions by hand: the script keeps tag, templates, changelog and release notes in step.
- Don't move or delete a pushed tag; release a new patch instead.
