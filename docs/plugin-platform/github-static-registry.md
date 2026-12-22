# GitHub Static Registry V2

Nowen Public Beta uses a static, signed Registry hosted by GitHub Pages, with immutable plugin packages hosted in each Publisher's GitHub Releases.

## Official endpoint

`https://cropflre.github.io/nowen-plugin-registry/v2/index.json`

The endpoint is compiled into the client together with the public Ed25519 Registry root. GitHub is only the transport: the client still verifies Registry canonical-JSON signatures, Publisher keys, artifact SHA-256, Publisher signatures, Manifest identity, compatibility, permissions and security advisories.

The [source repository](https://github.com/cropflre/nowen-plugin-registry) contains Publisher public keys, immutable version metadata, advisory drafts, public JSON Schemas and protected GitHub Actions for validation and Pages deployment.

## Display metadata

These index fields are optional. Clients without them, and extensions that omit them, keep the category icon.

| Field | Where | Rule |
| --- | --- | --- |
| `icon` | extension | `{ "url": "media/<id>/icon.png", "sha256": "<64 hex>" }`, at most 256 KiB |
| `screenshots` | extension | up to 6 of the same objects, at most 2 MiB each |
| `changelog` | version | plain text, up to 4000 characters are shown |

Images must be PNG, JPEG or WebP and must resolve below the directory of `index.json`; the server downloads them, compares the SHA-256 from the signed index and serves them itself, so a client never contacts another host. Only official sources may supply images. An installed package shows the `icon` and `screenshots` of its own manifest instead.

## Release operations

Registry private keys never enter this repository or Nowen application builds. The static Registry repository keeps local keys under ignored `.secrets/` and GitHub deployment reads the private PEM from the protected `NOWEN_REGISTRY_SIGNING_PRIVATE_KEY` Secret.

Maintainers bump `registry/release.json` before merging metadata changes. Reusing a sequence with changed content is an equivocation event and clients reject it. The metadata expiry window also requires a periodic signed release bump even when the catalog has not changed.

Publishers sign their packages and upload them to GitHub Releases, then submit a Registry pull request with the version metadata and any new Publisher public key. The Registry verifies the signature over the raw 32-byte SHA-256 digest. CI downloads the Release artifact and checks that the hosted bytes match the declared digest. See the [community guide](./community.md) for the signing commands, PR checklist and private distribution steps.

## Mainland mirror

A mirror copies the generated `dist/` directory byte-for-byte to a Chinese CDN or object store. It never receives the Registry or Publisher private keys. A client can pin the same public root for the mirror; any modified metadata or artifact fails signature or digest validation.

Automatic GitHub/mirror failover is intentionally deferred until a mirror endpoint exists and can be monitored. Public Beta starts with the GitHub Pages official source and keeps custom pinned V2 sources available to administrators.
