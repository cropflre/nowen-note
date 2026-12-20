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
S3_PUBLIC_BASE_URL=
```

`S3_PREFIX` is optional. Keep it stable after migration because object keys are derived from it.

`S3_PUBLIC_BASE_URL` is optional. When set (for example `https://img.example.com`), browser-facing direct preview and download links use `<S3_PUBLIC_BASE_URL>/<S3_PREFIX>/<attachment path>` instead of the S3 endpoint. Server-side uploads, reads, deletes and connection tests still use `S3_ENDPOINT`. The base URL must map to the bucket root (or include any path prefix configured in front of the bucket) and must allow HTTP(S) access to the objects, usually through a public-read bucket or a CDN origin bound to the bucket.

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

Width-limited images load the original and scale on the device, trading client bandwidth for less server work. Viewers without download permission, HEIF conversion, motion photo analysis and derived media still use the server. Allow GET and range requests from the application in the bucket CORS policy for Fetch-based previews. Refresh the page after changing the endpoint so the document's connection policy updates. Use `proxy=1` to request server delivery, or turn off both options without disabling storage. See the [deployment and verification guide in Chinese](./s3-direct-preview.md).

## Custom direct-link domain

Set `S3_PUBLIC_BASE_URL` or fill **自定义直链域名** in the admin form when the browser should load previews and downloads from a custom/CDN domain instead of the S3 endpoint. This is useful for providers that block certain file types or force downloads on their default bucket domain. When configured:

- Direct preview and download responses redirect to `<S3_PUBLIC_BASE_URL>/<S3_PREFIX>/<attachment path>` without SigV4 query parameters. `response-content-disposition`, `response-content-type` and `response-cache-control` are appended as plain query parameters for CDN/providers that honor header overrides.
- The service still checks login, share and download permissions before returning the redirect. The resulting link has no expiry, so anyone who receives it can fetch the original until the object is removed or access is revoked at the bucket/CDN.
- The custom domain must serve the bucket root (or include its own path prefix) with public read or CDN origin access. It does not need S3 write permission; keep `S3_ENDPOINT` for server-side reads and writes.
- The bucket CORS policy should allow GET/HEAD (and Range for media) from the application origin when clients fetch attachments through the custom domain. The connection policy (`connect-src`) automatically allows the custom origin only while at least one direct-link switch is enabled.
- Some providers do not accept S3 presigned signatures on CDN domains; the unsigned custom-domain mode avoids that limitation. If the custom domain is removed or cleared, direct links fall back to the original 60-second signed S3 endpoint URLs.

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
