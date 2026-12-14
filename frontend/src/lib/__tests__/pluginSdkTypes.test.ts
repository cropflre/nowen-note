import { expect, it } from "vitest";
import type { NowenFrontendHostApi as HostApi } from "@/lib/unrestrictedPluginHost";
import type { NowenFrontendHostApi as SdkApi } from "../../../../packages/nowen-plugin-sdk/src/unrestricted";

// Checked by the type check of the frontend build: the host given to onload() must satisfy the SDK's description of
// it (packages/nowen-plugin-sdk), so plugins typed against the SDK work with the real host.
const asSdkHost = (host: HostApi): SdkApi => host;

it("the SDK's NowenFrontendHostApi matches the host passed to onload()", () => {
  expect(typeof asSdkHost).toBe("function");
});
