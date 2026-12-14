// Compiled by plugin-sdk-types.test.ts: what the host passes to register(ctx) must satisfy what the SDK promises.
import type { UnrestrictedServerContext as HostContext } from "../../src/plugins/unrestrictedHost";
import type { UnrestrictedServerContext as SdkContext } from "../../../packages/nowen-plugin-sdk/src/unrestricted";

declare const host: HostContext;
export const sdk: SdkContext = host;
