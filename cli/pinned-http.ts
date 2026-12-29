/**
 * CLI wrapper around `shared/pinned-http.ts` that automatically blocks
 * OmniSynth's active local bridge port from `readDiscovery()`.
 */
import {
  isLoopbackLiteralIp,
  requestPinnedJson as requestSharedPinnedJson,
  resolvePinnedServiceAddresses,
  validatePinnedServiceBaseUrl,
  type PinnedHttpOverrides,
  type PinnedJsonRequestOptions,
  type PinnedLookupFn,
  type PinnedRequestFn,
} from "../shared/pinned-http.ts";
import { readDiscovery } from "./bridge-client.ts";

export {
  isLoopbackLiteralIp,
  resolvePinnedServiceAddresses,
  type PinnedHttpOverrides,
  type PinnedJsonRequestOptions,
  type PinnedLookupFn,
  type PinnedRequestFn,
};

function blockedCliPorts(): number[] {
  const bridgePort = readDiscovery()?.port;
  return bridgePort !== undefined ? [bridgePort] : [];
}

/**
 * Validate a CLI service base URL: `https://` on public hosts (never private,
 * link-local, metadata, or internal hosts) or `http(s)://` on explicit loopback
 * excluding OmniSynth's active local bridge port.
 */
export function validateCliServiceBaseUrl(raw: string, label: string): string {
  return validatePinnedServiceBaseUrl(raw, label, { blockedLoopbackPorts: blockedCliPorts() });
}

export async function requestPinnedJson(opts: PinnedJsonRequestOptions): Promise<{ status: number; text: string }> {
  const extraPorts = opts.blockedLoopbackPorts ?? [];
  return await requestSharedPinnedJson({
    ...opts,
    blockedLoopbackPorts: [...extraPorts, ...blockedCliPorts()],
  });
}
