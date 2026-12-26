import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const repository = "https://github.com/cropflre/nowen-note";

export function sourceUrl(root: string, env: NodeJS.ProcessEnv): string {
  const override = env.NOWEN_SOURCE_URL?.trim();
  if (override) {
    const url = new URL(override);
    if (url.protocol !== "https:" || url.username || url.password) {
      throw new Error("NOWEN_SOURCE_URL must be a public HTTPS URL without credentials");
    }
    return url.href;
  }

  let revision = env.VCS_REF?.trim();
  // Source archives and Docker contexts often omit Git metadata.
  if (!revision && existsSync(join(root, ".git"))) {
    try {
      revision = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      return repository;
    }
  }
  return revision && /^[a-f0-9]{40}$/i.test(revision) ? repository + "/tree/" + revision : repository;
}
