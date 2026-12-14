# create-nowen-plugin

Run `npm create nowen-plugin` to scaffold a Nowen Extension Platform V2 `sandbox-js` plugin.

Templates: `hello`, `content`, `ai`, `importer`, `exporter`, `connector`, and `automation`.
Generated projects include `dev`, `validate`, `build`, `test`, `doctor`, and `pack` scripts. Pass `--publisher` and `--repository` for non-interactive CI scaffolding.

`--template unrestricted` creates an API V4 full-stack plugin instead: `server/index.mjs` with its own SQLite table, routes and an
MCP tool, and `frontend/index.js` with a page, a command and a slash command. No build step; `npm run check` type-checks the
JSDoc against `@nowen/plugin-sdk`. See `docs/plugin-platform/unrestricted-plugin-guide.md` in the Nowen repository.
