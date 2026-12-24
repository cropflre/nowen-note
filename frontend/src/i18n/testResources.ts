import type { Resource } from "i18next";

// The normal app graph imports this empty shim, so Rollup never parses the five
// aggregate dictionaries. Vitest's exact resolver alias supplies synchronous
// fixtures instead; MODE=test remains a test-only runtime contract.
export const testResources: Resource = {};
