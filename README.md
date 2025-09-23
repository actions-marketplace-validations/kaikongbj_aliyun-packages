# Yunxiao (Aliyun Packages) Upload Action

A reusable GitHub/Gitea composite Node action to upload artifacts to Aliyun (Yunxiao) generic repository and output the download URL and checksums.

## Inputs

- username (optional) — fallback env ALIYUN_PACKAGES_USERNAME
- password (optional) — fallback env ALIYUN_PACKAGES_PASSWORD
- repository_id (optional) — fallback env ALIYUN_PACKAGES_REPOSITORY_ID
- repository_name (optional) — generic repository segment after 'generic/', default kvpac
- platform (required) — windows | linux | macos
- version (required) — e.g. 1.2.3
- file (optional) — explicit local artifact path; if omitted, auto-detects
- dist_dir (optional) — default applications/electron/dist
- version_description (optional)
- timeout_ms (optional) — default 300000
- retries (optional) — default 5
- public_base (optional) — used to compute a deterministic URL as fallback

## Outputs

- download_url — direct link from Aliyun API (if provided)
- computed_url — public_base/platform/version/filename (fallback)
- file_path — uploaded path inside the repository
- md5, sha1, sha256, size — if returned by the server

## Usage

Example (GitHub Actions / Gitea Actions compatible):

```yaml
- name: Upload to Aliyun Packages
  uses: actions/yunxiao@v1
  with:
    platform: ${{ matrix.platform }}
    version: ${{ steps.version.outputs.version }}
  env:
    ALIYUN_PACKAGES_USERNAME: ${{ secrets.ALIYUN_PACKAGES_USERNAME }}
    ALIYUN_PACKAGES_PASSWORD: ${{ secrets.ALIYUN_PACKAGES_PASSWORD }}
    ALIYUN_PACKAGES_REPOSITORY_ID: ${{ secrets.ALIYUN_PACKAGES_REPOSITORY_ID }}
```

If you already know the artifact file path:

```yaml
- uses: actions/yunxiao@v1
  with:
    platform: windows
    version: 1.2.3
    file: applications/electron/dist/kVPAC-IDE-Setup-1.2.3.exe
```

Use public_base to compute a stable URL when API doesn't return downloadUrl:

```yaml
- uses: actions/yunxiao@v1
  with:
    platform: linux
    version: 1.2.3
    public_base: https://your-public-domain/kvpac
```

Specify a non-default generic repository name under your Aliyun account (defaults to kvpac):

```yaml
- uses: actions/yunxiao@v1
  with:
    platform: macos
    version: 1.2.3
    repository_name: myrepo
```

## Notes

- Requires network access to packages.aliyun.com
- Works with Node 20 runtime on GitHub and Gitea Actions
- Auto-detects artifact by platform+version with sane fallbacks
- Exposes outputs via $GITHUB_OUTPUT, compatible with both platforms
