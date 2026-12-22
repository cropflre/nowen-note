# create-nowen-plugin

Scaffolds a Nowen Extension Platform V2 `sandbox-js` plugin. The package is not on npm; run it from a clone of this repository:

```bash
npm ci --prefix packages/nowen-plugin-sdk
npm run build --prefix packages/nowen-plugin-sdk
npm ci --prefix packages/nowen-plugin-cli
node packages/create-nowen-plugin/bin/create-nowen-plugin.mjs ../my-plugin
```

Templates: `hello`, `content`, `ai`, `importer`, `exporter`, `connector`, and `automation`.
Generated projects include `dev`, `validate`, `build`, `test`, `doctor`, and `pack` scripts. Pass `--publisher` and `--repository` for non-interactive CI scaffolding.

`--template unrestricted` creates an API V4 full-stack plugin instead: `server/index.mjs` with its own SQLite table, routes and an
MCP tool, and `frontend/index.js` with a page, a command and a slash command. No build step; `npm run check` type-checks the
JSDoc against `@nowen/plugin-sdk`. See `docs/plugin-platform/unrestricted-plugin-guide.md` in the Nowen repository.
