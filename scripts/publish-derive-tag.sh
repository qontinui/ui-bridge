#!/usr/bin/env bash
# Derive what a publish.yml tag publishes, and refuse a tag that must not.
#
# Inputs (environment): TAG (the pushed tag), DEFAULT_BRANCH, GITHUB_SHA,
# GITHUB_OUTPUT. Outputs (to $GITHUB_OUTPUT):
#   name          the package DIRECTORY under packages/ (from the tag prefix)
#   package       the npm package NAME (from that directory's package.json)
#   version       the version this tag publishes
#   first_publish true for a bootstrap tag on a name npm has never seen
#
# Two kinds of tag:
#
#   <dir>-v<version>  The ordinary release. <version> must equal the tagged
#       commit's manifest version, because `npm publish` ships the manifest's
#       version, not the tag's.
#
#   <dir>-v0.0.0-bootstrap.<n>  The FIRST publish of a name npm does not hold
#       yet. npm admits a trusted publisher (OIDC) only for a package that
#       already exists, so a never-published name cannot ride OIDC alone. This
#       tag is accepted ONLY while `npm view <package>` answers E404: once the
#       name exists it is refused, so the arm is inert for every published
#       package. Its version differs from the manifest's by design; the
#       first-publish job sets it from the tag before publishing. Any other
#       registry answer (network failure, 5xx, auth) is UNKNOWN and refused,
#       never read as "absent".
#
# Either kind must point at a commit already on the default branch.
set -euo pipefail

tag="${TAG:?TAG is required}"
default_branch="${DEFAULT_BRANCH:?DEFAULT_BRANCH is required}"
sha="${GITHUB_SHA:?GITHUB_SHA is required}"
out="${GITHUB_OUTPUT:?GITHUB_OUTPUT is required}"

# Strip the `-v<version>` suffix to recover the package directory name.
name="${tag%-v*}"
if [ -z "$name" ] || [ "$name" = "$tag" ]; then
  echo "::error::Could not derive package name from tag '$tag'"
  exit 1
fi
manifest="packages/$name/package.json"
if [ ! -f "$manifest" ]; then
  echo "::error::No package.json found at packages/$name (derived from tag '$tag')"
  exit 1
fi
want="${tag##*-v}"
have=$(node -p 'require(process.argv[1]).version' "./$manifest")
package=$(node -p 'require(process.argv[1]).name' "./$manifest")
is_private=$(node -p 'require(process.argv[1]).private === true' "./$manifest")
if [ "$is_private" = "true" ]; then
  echo "::error::packages/$name is private: true, so it never publishes."
  exit 1
fi

first_publish=false
if [[ "$want" =~ ^0\.0\.0-bootstrap\.(0|[1-9][0-9]*)$ ]]; then
  # The registry decides, and only an E404 means "never published".
  set +e
  probe=$(npm view "$package" name 2>&1)
  rc=$?
  set -e
  if [ "$rc" -eq 0 ]; then
    echo "::error::Tag '$tag' is a bootstrap tag, but $package already exists on npm. The first-publish arm runs only for a name npm has never held; publish a real version with an ordinary <dir>-v<version> tag."
    exit 1
  fi
  # A here-string, not a pipe: grep stops at the first match, and under pipefail
  # the printf it cuts off would make a real E404 read as none.
  if ! grep -q 'E404' <<<"$probe"; then
    echo "::error::Could not decide whether $package exists on npm (npm view exit $rc, no E404). Refusing rather than reading an unanswered probe as absent:"
    printf '%s\n' "$probe"
    exit 1
  fi
  first_publish=true
  echo "$package answers E404 on npm: first publish of $package@$want (manifest holds $have)."
elif [ "$want" != "$have" ]; then
  # A tag pushed before its version bump has landed would otherwise publish a
  # different version from the one it names, or fail late at the registry.
  echo "::error::Tag '$tag' names version $want, but $manifest at this commit is $have. Push the tag at the commit that bumps it to $want."
  exit 1
fi

# Version agreement alone does not prove the release was landed: a tag at an
# unmerged branch head that carries the bump passes it. A release ships only a
# commit already on the default branch.
if ! git rev-parse -q --verify "refs/remotes/origin/$default_branch" >/dev/null; then
  echo "::error::No remote-tracking ref origin/$default_branch in this checkout, so the tagged commit cannot be proven landed."
  exit 1
fi
# Exit 1 is "not an ancestor"; any other non-zero exit (128: a commit git
# cannot read) decides nothing, and is reported as that.
git merge-base --is-ancestor "$sha" "refs/remotes/origin/$default_branch" && rc=0 || rc=$?
if [ "$rc" -eq 1 ]; then
  echo "::error::Tag '$tag' points at $sha, which is not on $default_branch. Tag the commit the release landed as on $default_branch."
  exit 1
elif [ "$rc" -ne 0 ]; then
  echo "::error::Could not decide whether $sha is on $default_branch (git merge-base exit $rc)."
  exit 1
fi

{
  echo "name=$name"
  echo "package=$package"
  echo "version=$want"
  echo "first_publish=$first_publish"
} >> "$out"
echo "Derived package: $package@$want from packages/$name (commit $sha, on $default_branch, first_publish=$first_publish)"
