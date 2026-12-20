# Attachment Object Storage

Nowen Note can keep attachment metadata in SQLite while storing attachment bytes either in the local data directory or in an S3-compatible bucket such as Cloudflare R2, MinIO, or AWS S3.

This feature is for attachments only. The main SQLite database remains the source of truth for notes, notebooks, users, permissions, and attachment metadata.

## Configuration Sources

Effective configuration is resolved in this order:

1. A saved admin config in Settings -> Data Management -> Advanced Data Management -> Attachment Storage.
2. A complete environment config.
3. Local storage under the data directory.

Use "Restore default source" in the UI to delete the saved admin config and return to environment/default resolution.

## Environment Variables

```bash
ATTACHMENT_STORAGE=s3
S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
S3_REGION=auto
S3_BUCKET=nowen-note
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
S3_PREFIX=attachments
S3_DIRECT_DOWNLOAD=false
S3_DIRECT_PREVIEW=false
S3_CUSTOM_DOMAIN=
S3_CUSTOM_DOMAIN_PUBLIC=false
```

`S3_PREFIX` is optional. Keep it stable after migration because object keys are derived from it.

## UI Configuration

Admin users can configure object storage in Settings -> Data Management -> Advanced Data Management -> Attachment Storage.

The secret access key is encrypted before being saved in SQLite. Encryption uses a key derived from `JWT_SECRET`, so keep `JWT_SECRET` stable. If `JWT_SECRET` changes, previously saved secrets cannot be decrypted; save the object storage secret again in the UI.

The "Save and test" action writes and deletes a small probe object under `.nowen-note-probe/`.

## Direct downloads

Enable object storage, select **使用 S3 直链下载附件** and save the configuration. The switch defaults to off. Deployments managed through environment variables can set `S3_DIRECT_DOWNLOAD=true`. If you save the form with the same environment endpoint, bucket and access key ID and leave the secret blank, the server continues to read the secret from the environment.

For explicit original downloads (`?download=1`), the attachment route checks access as usual and redirects the client to a signed S3 GET URL. This also applies to task and diary file downloads. The bucket can stay private. Anyone with the temporary URL can use it for 60 seconds, even if the original permission is revoked during that time. Keep these URLs out of logs. Enabling only direct downloads leaves previews, thumbnails, media processing, sync and desktop Open With on the server. Existing note links and database paths stay unchanged.

- Clients must be able to reach the configured endpoint. Use HTTPS for internet access. The server connection test cannot verify client connectivity.
- The storage provider must support SigV4 query authentication and signed response header overrides for file downloads. Check a real download after enabling the switch.
- Mobile and cross-origin clients that read downloads with Fetch may need GET access in the bucket CORS policy. The download helper retries through the server when the redirect is blocked. Browser navigation downloads require a reachable endpoint.
- API clients that cannot follow redirects can add `&proxy=1` to a download request. To restore proxy downloads for everyone, turn off the direct download switch and keep object storage enabled.

## Direct previews

Enable **使用 S3 直链预览附件** or set `S3_DIRECT_PREVIEW=true` to offload images, audio, video and inline PDFs in notes, single-note shares, published notebooks and public file links. Enable both switches for ordinary file links and downloads. Both default to off. The existing signed Nowen URL or revocable public link remains the entry point. Each authorized GET can redirect to a 60-second S3 URL. Video players can request byte ranges directly from storage.

Width-limited images load the original and scale on the device, trading client bandwidth for less server work. Viewers without download permission, HEIF conversion, motion photo analysis and derived media still use the server. Allow GET and range requests from the application in the bucket CORS policy for Fetch-based previews. Refresh the page after changing the endpoint or custom domain so the document's connection policy updates. Use `proxy=1` to request server delivery, or turn off both options without disabling storage. See the [deployment and verification guide in Chinese](./s3-direct-preview.md).

## Custom Domain for Direct Links

Some S3 providers restrict inline previews or file types on their default endpoint domain (or require a CDN custom domain). You can configure an optional **S3 自定义域名** (`S3_CUSTOM_DOMAIN`, e.g. `https://cdn.example.com`) for direct download and direct preview redirects:

- Server-side uploads, reads, deletes, connection tests, and migration scripts continue to use `S3_ENDPOINT`.
- When `S3_CUSTOM_DOMAIN` is empty, direct links use `S3_ENDPOINT/<bucket>/<prefix>/<key>` with 60-second SigV4 query authentication.
- When `S3_CUSTOM_DOMAIN` is set, direct links are constructed as `<S3_CUSTOM_DOMAIN>/<prefix>/<key>` without automatically appending `<bucket>` (matching bucket-bound custom domains on Bitiful CDN, Cloudflare R2, Aliyun OSS, Tencent COS, and CloudFront; for a path-style reverse proxy such as MinIO, include the bucket path like `https://s3.example.com/my-bucket`).
- By default (`S3_CUSTOM_DOMAIN_PUBLIC=false`), direct links on the custom domain still use 60-second SigV4 presigned URLs signed against the custom domain host.
- If your custom domain is a public/CDN domain that does not support S3 SigV4 query signing (such as Cloudflare R2 custom domains or Bitiful static CDN domains), enable **自定义域名为公开/CDN 域名（不附带 S3 签名）** (`S3_CUSTOM_DOMAIN_PUBLIC=true`) to redirect to clean unsigned URLs. Note that public/CDN domains do not provide temporary signature protection and do not append `response-*` query overrides (avoiding anonymous-request errors on strict S3-compatible providers and preserving CDN cacheability).
- Allow `GET`/`HEAD` (and `Range` with exposed range headers for media) from the application origin in the bucket/CDN CORS policy when clients fetch attachments through the custom domain. The document's `connect-src` CSP automatically allows the custom domain origin while at least one direct-link option is enabled; clearing `S3_CUSTOM_DOMAIN` immediately restores signed `S3_ENDPOINT` redirects.

## Migrating Existing Local Attachments

Always start with a dry run:

```bash
npm run migrate:attachments:object -- --dry-run
```

Then apply:

```bash
npm run migrate:attachments:object -- --apply
```

The migration script uses complete environment variables first. If env vars are not set, it reads the saved UI config from the SQLite database.

When the saved UI config contains an encrypted secret, run the migration with the same `JWT_SECRET` used by the backend that saved the config:

```bash
JWT_SECRET=<same-secret> npm run migrate:attachments:object -- --apply
```

Useful options:

```bash
npm run migrate:attachments:object -- --dry-run --limit 100 --verbose
npm run migrate:attachments:object -- --apply --include-existing
npm run migrate:attachments:object -- --db /path/to/nowen-note.db --attachments-dir /path/to/attachments
```

The script only uploads missing objects. It does not delete local files, so rollback remains simple.

## Verification

In Settings -> Data Management -> Advanced Data Management -> Attachment Storage:

- "Refresh" shows the active storage driver and local/database counts.
- "Check remote" samples attachment paths from SQLite and checks whether the objects exist in the bucket.
- The migration command shown in the UI is the safe dry-run command.

For API clients, see `/api/openapi.json` and the `Attachment Storage` tag.

## Rollback

To stop writing new attachments to object storage:

1. Open Settings -> Data Management -> Advanced Data Management -> Attachment Storage.
2. Click "Restore default source" if the source is "settings".
3. Remove `ATTACHMENT_STORAGE`/`S3_*` env vars if you also want to disable env-based object storage.
4. Restart the backend if env vars changed.

Existing object-storage attachments remain readable while the object storage config is active. If you fully disable object storage, only local files in the attachment directory are available.
