import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { matchesGlob } from "node:path";
import test from "node:test";
import yaml from "js-yaml";

const directory = new URL("../../.github/workflows/", import.meta.url);
const workflows = new Map(readdirSync(directory)
  .filter(name => name.endsWith("-ci.yml") || name === "search-regression.yml")
  .map(name => [name, yaml.load(readFileSync(new URL(name, directory), "utf8")).on]));

test("branch-filtered CI covers current and future release branches", () => {
  const gaps = [];
  for (const [name, events] of workflows) {
    // PR-only and manual workflows do not opt into release pushes.
    if (!events.push?.branches) continue;
    for (const event of ["push", "pull_request"]) {
      const branches = events[event]?.branches;
      if (branches && !branches.includes("release/**")) gaps.push(name + " " + event);
    }
  }
  assert.deepEqual(gaps, []);
});

test("release pushes exercise core paths even when only one source file changes", () => {
  const examples = {
    "data-consistency-contract-ci.yml": [
      "backend/src/routes/sync-v2-blob.ts", "backend/src/services/attachment-storage.ts",
      "backend/src/services/backup.ts", "backend/tests/sync-v2-mobile-multidevice.test.ts",
      "backend/tests/sync-v2-attachment-recovery.test.ts", "backend/tests/sync-v2-native-client.ts",
      "frontend/src/lib/mobileSyncEngine.ts", "frontend/src/lib/nativeAttachmentStore.ts",
      "frontend/src/lib/mobileAttachmentTransfer.ts", "backend/src/routes/search.ts",
    ],
    "sync-recovery-e2e-ci.yml": [
      "frontend/e2e/three-end-sync.spec.ts", "frontend/e2e/attachment-upload-recovery.spec.ts",
      "frontend/src/lib/mobileSyncEngine.ts", "backend/src/routes/attachments-core.ts",
    ],
    "backup-restore-integrity-ci.yml": ["backend/src/runtime/backup-restore-large-archive.ts"],
    "android-local-first-ci.yml": [
      "frontend/src/lib/nativeLocalRepository.ts",
      "frontend/android/app/src/main/java/com/nowen/note/MediaStoreSavePlugin.java",
    ],
    "editor-layout-ci.yml": [
      "frontend/src/components/extensions/TableRowResizable.ts", "frontend/src/lib/editorBubbleSelection.ts",
      "frontend/e2e/table-editing.spec.ts",
    ],
    "frontend-loading-performance-ci.yml": [
      "frontend/src/main.tsx", "frontend/src/lib/api/client.ts", "frontend/src/lib/localStore.ts",
      "frontend/src/components/noteList/useNoteListQuery.ts", "frontend/src/lib/knowledgeTreeSort.ts",
      "frontend/src/components/tiptap/editorContent.ts", "frontend/src/components/editorPane/useEditorSave.ts",
      "backend/src/db/schema.ts", "backend/src/routes/notes.ts",
    ],
    "issue-577-note-switch-performance-ci.yml": ["frontend/src/components/EditorPaneRuntime.tsx"],
  };
  for (const [name, files] of Object.entries(examples)) {
    for (const event of ["push", "pull_request"]) {
      const trigger = workflows.get(name)[event];
      assert.ok(trigger, name + " " + event);
      for (const file of files) {
        assert.ok(trigger.paths.some(pattern => matchesGlob(file, pattern)), name + " " + event + " " + file);
      }
    }
  }
});

test("database upgrade regressions have historical sources and a current bundle", () => {
  const { jobs } = yaml.load(readFileSync(new URL("data-consistency-contract-ci.yml", directory), "utf8"));
  const steps = jobs.backend.steps;
  const checkout = steps.find(step => step.uses?.startsWith("actions/checkout@"));
  assert.equal(checkout.with?.["fetch-depth"], 0, "shallow checkout silently skips historical databases");
  const build = steps.findIndex(step => step.run === "npm run build --prefix backend");
  const suite = steps.findIndex(step => step.run?.includes("data-consistency-contract.mjs --backend"));
  assert.ok(build >= 0 && build < suite, "upgrade test needs backend/dist/index.js");
});
