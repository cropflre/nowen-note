import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(path.resolve(__dirname, "../NotebookShareDialog.tsx"), "utf8");
const userPickerSource = readFileSync(
  path.resolve(__dirname, "../UserPickerCombobox.tsx"),
  "utf8",
);
const apiSource = readFileSync(
  path.resolve(__dirname, "../../lib/notebookPermissionManagementApi.ts"),
  "utf8",
);

describe("Notebook permission management", () => {
  it("uses a collaborator-first permission management hierarchy", () => {
    expect(source).toContain('type View = "overview" | "scope" | "permissions"');
    expect(source).toContain('t("notebookPermissions.title")');
    expect(source).toContain('t("notebookPermissions.scope")');
    expect(source).toContain('t("notebookPermissions.allCollaborators")');
    expect(source).toContain('t("notebookPermissions.addCollaborator")');
    expect(source).toContain('t("notebookPermissions.settings")');
  });

  it("supports search, selection and batch collaborator operations", () => {
    expect(source).toContain("memberSearch");
    expect(source).toContain("toggleVisibleMembers");
    expect(source).toContain("batchSetRole");
    expect(source).toContain("batchRemove");
  });

  it("uses the same searchable dropdown picker for collaborators and explicit rules", () => {
    expect(source).toContain('import UserPickerCombobox from "@/components/UserPickerCombobox"');
    expect(source).toContain("memberSelectedUser");
    expect(source).toContain('idPrefix="notebook-member-user"');
    expect(source).toContain('disabledUserLabels={memberDisabledUserLabels}');
    expect(source).toContain("aclSelectedUser");
    expect(source).toContain('idPrefix="notebook-acl-user"');
    expect(source).toContain('disabledUserLabels={aclDisabledUserLabels}');
    expect(source).not.toContain('searchUsers("acl")');
    expect(userPickerSource).toContain('role="combobox"');
    expect(userPickerSource).toContain('role="listbox"');
    expect(userPickerSource).toContain('event.key === "ArrowDown"');
    expect(userPickerSource).toContain('event.key === "ArrowUp"');
    expect(userPickerSource).toContain('t("notebookPermissions.pickerLoading")');
    expect(userPickerSource).toContain('t("notebookPermissions.pickerNoMatches")');
  });

  it("prevents selecting the current user, an existing collaborator or explicit rule", () => {
    expect(source).toContain('labels[member.userId] = t("notebookPermissions.alreadyMember")');
    expect(source).toContain('labels[me.id] = t("notebookPermissions.yourself")');
    expect(source).toContain('labels[entry.userId] = t("notebookPermissions.alreadyOverride")');
    expect(userPickerSource).toContain("disabledUserLabels[user.id]");
  });

  it("supports owner transfer without exposing it for workspace notebooks", () => {
    expect(source).toContain("!notebook.workspaceId");
    expect(source).toContain("notebookPermissionManagementApi.transferOwnership");
    expect(source).toContain('t("notebookPermissions.transferOwner")');
    expect(apiSource).toContain("transferOwnership(");
    expect(apiSource).toContain("/transfer-owner");
  });

  it("loads an explicit permission summary instead of guessing the owner", () => {
    expect(source).toContain("notebookPermissionManagementApi.getSummary");
    expect(apiSource).toContain("/permission-summary");
  });

  it("keeps invitation, publication, comments and ACL capabilities reachable", () => {
    expect(source).toContain('t("notebookPermissions.inviteScope")');
    expect(source).toContain('t("notebookPermissions.publicScope")');
    expect(source).toContain('t("notebookPermissions.manageComments")');
    expect(source).toContain('t("notebookPermissions.inheritanceTitle")');
    expect(source).toContain("notebookPublicationApi.setPermissionOverride");
  });
});
