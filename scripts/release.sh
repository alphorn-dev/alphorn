#!/usr/bin/env sh
# Cuts a release: pins the deploy templates to the new version, commits,
# tags vX.Y.Z and pushes both. The tag push triggers the Docker workflow,
# which builds and publishes the image the templates now point at.
# The release notes are a summary of CHANGELOG.md written by the local `claude`
# CLI (only the changelog section is sent), with the full entries folded below.
#
#   pnpm release          next version (minor with "### Added" entries, else patch)
#   pnpm release 1.4.0    this version
#   pnpm release --dry    only print version and notes
# Needs gh and claude, both logged in.
set -eu

dry=false version=
for arg in "$@"; do
  case "$arg" in
    --dry) dry=true ;;
    *)
      echo "$arg" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || {
        echo "Usage: pnpm release [X.Y.Z] [--dry]" >&2
        exit 1
      }
      version="$arg"
      ;;
  esac
done

cd "$(git rev-parse --show-toplevel)"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

awk '/^## \[Unreleased\]$/ {f=1; next} /^## \[/ {f=0} f' CHANGELOG.md > "$tmp/changes"
grep -q '^- ' "$tmp/changes" || {
  echo "CHANGELOG.md has no Unreleased entries. Add release notes first." >&2
  exit 1
}

if [ -z "$version" ]; then
  last=$(grep -Eo -m1 '^## \[[0-9]+\.[0-9]+\.[0-9]+' CHANGELOG.md | tr -d '#[ ')
  if grep -q '^### Added' "$tmp/changes"; then
    version=$(echo "$last" | awk -F. '{print $1 "." $2 + 1 ".0"}')
  else
    version=$(echo "$last" | awk -F. '{print $1 "." $2 "." $3 + 1}')
  fi
fi
tag="v$version"

if [ "$dry" = false ]; then
  [ "$(git branch --show-current)" = "main" ] || { echo "Not on main." >&2; exit 1; }
  [ -z "$(git status --porcelain)" ] || { echo "Working tree not clean." >&2; exit 1; }
  git fetch --quiet origin main --tags
  [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || {
    echo "main is not in sync with origin/main." >&2
    exit 1
  }
  if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
    echo "Tag $tag already exists." >&2
    exit 1
  fi
  ci=$(gh run list --workflow docker.yml --branch main --commit "$(git rev-parse HEAD)" --limit 1 --json conclusion --jq '.[0].conclusion')
  [ "$ci" = "success" ] || {
    echo "CI on main is not green for this commit (${ci:-not finished}). See: gh run list --workflow docker.yml" >&2
    exit 1
  }
fi

# The upgrade warnings are published word for word, only the rest is summarized.
awk '/^### / {f = $0 == "### Before you upgrade"} f' "$tmp/changes" > "$tmp/upgrade"
awk '/^### / {f = $0 != "### Before you upgrade"} f' "$tmp/changes" > "$tmp/rest"

headings="Highlights|Channels|Webhooks and filters|Dashboard and account|Security|Running Alphorn"
prompt="You write the release notes of Alphorn, a self-hostable notification router: it receives webhooks, filters them and delivers them to channels such as Slack, email or Telegram.
Readers use Alphorn or run it on their own server. Stdin is the technical changelog of this release. Use only what it says, never add or guess.

Output only these sections, in this order, each heading written as '### Name', leaving out empty ones:
$(echo "$headings" | tr '|' '\n')
Highlights: only for a release with more than six entries, its two to four most important changes, not repeated below. Webhooks and filters: receiving, recognized senders, message formats, filters. Dashboard and account: pages, projects, members, sign-in. Running Alphorn: installing, updating, configuration, performance, the admin panel.
Under each: 1-6 bullets, most important first, each on one line: '- **Two to four word topic:** one short sentence saying what the reader can now do or what works better.'
Plain, friendly English for the benefit, not the implementation. Merge entries about the same thing. Drop internals nobody would notice and everything marked as hosted only or only with Paddle. No intro, no outro, no links, no at signs, no em dashes."

# Only the headings and bullets: an error text or a chatty answer must not be published.
valid() {
  grep -q '^- \*\*' "$tmp/summary" &&
    ! grep -qvE "^\$|^- \*\*|^### ($headings)\$" "$tmp/summary" &&
    ! grep -qE '@|://|<' "$tmp/summary"
}
echo "Writing the notes for $tag..." >&2
try=1
# Outside the repo, so its AGENTS.md is not loaded; no tools needed.
until (cd "$tmp" && claude -p --model sonnet --tools "" -- "$prompt" < rest > summary) && valid; do
  [ "$try" -lt 3 ] || {
    echo "No usable notes from claude, nothing released:" >&2
    cat "$tmp/summary" >&2
    exit 1
  }
  try=$((try + 1))
done

{
  cat "$tmp/upgrade" "$tmp/summary"
  printf '\n_Summary written by AI from the changelog below._\n\n<details>\n<summary>Full changelog</summary>\n\n'
  cat "$tmp/rest"
  printf '\n</details>\n'
} > "$tmp/notes"

printf '\nAlphorn %s\n\n' "$tag"
cat "$tmp/upgrade" "$tmp/summary"
echo
[ "$dry" = false ] || exit 0

# Every file that pins the image version. Keep in sync with RELEASING.md.
image_files="render.yaml deploy/dokploy/alphorn/docker-compose.yml deploy/coolify/alphorn.yaml"
for f in $image_files; do
  sed -i.bak -E "s#(ghcr\.io/alphorn-dev/alphorn:)[0-9]+\.[0-9]+\.[0-9]+#\1$version#" "$f"
  rm "$f.bak"
done
sed -i.bak -E "s#(\"version\": \")[0-9]+\.[0-9]+\.[0-9]+#\1$version#" deploy/dokploy/alphorn/meta.json
rm deploy/dokploy/alphorn/meta.json.bak

# The Unreleased entries become this version's section.
awk -v h="## [$version] - $(date +%Y-%m-%d)" '{print} /^## \[Unreleased\]$/ {print ""; print h}' CHANGELOG.md > CHANGELOG.md.tmp
mv CHANGELOG.md.tmp CHANGELOG.md

git --no-pager diff --stat
printf "Commit, tag %s and push to origin? [y/N] " "$tag"
read -r answer
if [ "$answer" != "y" ]; then
  git checkout -- $image_files deploy/dokploy/alphorn/meta.json CHANGELOG.md
  echo "Aborted, changes reverted."
  exit 1
fi

# The Docker workflow publishes this file as the GitHub release body.
cp "$tmp/notes" .github/release-notes.md
git add .github/release-notes.md
git commit --quiet -am "chore: release $tag"
git tag -a "$tag" -m "$tag"
git push --quiet --atomic origin main "$tag"

echo "Released $tag. Remaining manual step: update the image tag in the Railway template."
