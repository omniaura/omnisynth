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
import { defaultBridgeDir } from "../shared/bridge-discovery.ts";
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
  const ports = new Set<number>();
  const activePort = readDiscovery()?.port;
  if (activePort !== undefined) ports.add(activePort);
  const defaultPort = readDiscovery(defaultBridgeDir())?.port;
  if (defaultPort !== undefined) ports.add(defaultPort);
  return [...ports];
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
