# CLAUDE.md
This is Ext745/dockge, a fork of darthrater78/dockge. See PORTING.md for
the hamphh/dockge 1.2 port summary — complete as of 2026-09-01, nothing
left open. On top of that, this fork has its own original/ported-from-
elsewhere work. README's "Features" list (grouped by area, no version
numbers) says what Dockge does; its "Version History" table is the
changelog; "Credits" says where each part comes from.

Currently on `master`, synced with darthrater78/dockge through their
v2.4.2, released through this fork's own v2.15.0
(`ghcr.io/ext745/dockge`). Typecheck/lint clean project-wide (0 eslint
errors), all changes live-tested against real Docker agents.

Standing rules:
- Any new UI gets an actual browser page-load and click-through as the
  first verification step, before testing the logic underneath -
  several features have passed socket-only tests while being
  completely broken at the "does it render" level.
- When live-testing against a real Docker daemon, always point
  `DOCKER_HOST` at an isolated sidecar (`docker:<major>-dind`), never
  the host's own daemon - it may be running real, unrelated
  infrastructure that shouldn't be disturbed.
- Test on the current Docker, not a remembered version: `<major>` is the
  newest stable Docker release, `docker pull` it before each test round
  (a local copy can be months old), and remove the image afterwards. An
  older major is only for an extra compatibility check, never instead.
- The dind sidecar itself runs on the host's daemon: remove it with
  `docker rm -f -v` (dind keeps /var/lib/docker in an anonymous volume;
  without -v every test run leaves ~70 MB-1.5 GB behind), and remove any
  helper images pulled onto the host when done.
- A release is two commits, so `master`'s `compose.yaml` never pins an
  image that isn't on ghcr.io yet (the quickstart curls it from
  `master`, and a failed release would otherwise leave it broken):
  1. Release commit: bump `package.json`, add the Version History row
     and Features bullets - but leave the pinned image tags at the
     previous version. Push `master`, then the `vX.Y.Z` tag (the
     gate needs CI on the commit first, see below).
  2. Pin commit, only after `docker-release.yml` has passed (its last
     step `imagetools inspect`s the new tag): grep for the outgoing
     version string and bump the pinned image tag in `compose.yaml`
     and README (copy-paste quickstart, Advanced section, one-line
     updater). Push. If the release failed, fix and re-tag first;
     never push the pin before the image exists. (`Layout.vue` and
     `About.vue` link `/releases/latest` / `/releases`, so they carry
     no version.)
- Every release needs a GitHub Release (`gh release create vX.Y.Z`),
  not just a tag: `docker-release.yml` only publishes the image, and
  the in-app update check (`backend/check-version.ts`) reads this
  fork's GitHub Releases - a tag alone is invisible to it.
- Every release also gets a row in README's "Version History" table
  (version link, date, type: Feature/Fix/Sync/Security, one short line),
  in the same commit as the version bump. A new user-visible feature
  also gets a bullet in the matching group of README's Features list,
  with no version number. Keep version numbers out of the rest of the
  README (only the pinned image tags carry one). Screenshots go in
  docs/screenshots.md, not the README (it keeps only the hero image).
- Tag namespace: darthrater78 and this fork both tag `vX.Y.Z`, and their
  v2.2.0/v2.3.0 are different commits from ours. `git fetch origin`
  keeps our local tags; always pick a release version above both.
- When merging darthrater78: drop their `.claude/dev-skills-gates.md`
  (their own session state), repoint any new `darthrater78/dockge`
  links/images to Ext745 (`git grep darthrater78` - attribution prose,
  the HACS `ha-dockge` integration and `docker/Dockerfile`'s public
  `:base`/`:build-healthcheck` images are intentionally left as-is).
- `docker-release.yml`'s gate job waits for a passing `ci.yml` run on
  the tagged commit, so push `master` before the tag (that's the
  release commit - the pin commit comes after the image, see above).
- Deliberate divergences from darthrater78 to keep when merging:
  dropping root to PUID/PGID needs `DOCKGE_DROP_ROOT=true`
  (`extra/entrypoint.sh`, `migrate-to-puid.sh`, README runtime/upgrade
  sections) so installs with PUID/PGID don't change user on an update;
  `backend/root-helper.ts` finishes Delete/Transfer on root-owned app
  data; no server-side compose check in `Stack.save()` (our
  `compose-validate.ts` keeps "Save anyway"); our own
  `docker-base.yml`/`docker-release.yml` (no Trivy gate, no README-
  section release notes, so not their CHANGELOG.md); no `dev-banner.yml`;
  one README: upstream's split into `docs/*.md` + `CHANGELOG.md`
  (v2.4.2) was dropped - port their doc changes into README instead.
