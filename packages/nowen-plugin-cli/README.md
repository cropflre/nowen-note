# nowen-plugin CLI

Use `npx nowen-plugin create|dev|validate|doctor|test|pack|sign|login|publish` in a V1 or V2 plugin project.
`pack` emits `.nowen-plugin` and `.sha256`; `sign` creates an Ed25519 signature over the SHA-256 digest. Publisher private keys remain local or in CI secrets.

V2.1 declarative plugins such as Note Theme packs need no `main`, `actions`, executable code, or permissions.
The CLI validates, diagnoses, and packages their `contributes` metadata directly.

API V4 (`runtime: "unrestricted"`) plugins are native ES modules: `build` has nothing to do, `validate` checks that the
entries exist and stay inside the project, `doctor` checks that the server entry exports `register(ctx)`, and `pack`
includes the top-level folders of the entries and `assetsDir` (with their `node_modules`, without dotfiles) plus `README.md`.
