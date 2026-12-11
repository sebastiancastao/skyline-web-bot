// Every portal the bot can work in. Customer portals get added here as their
// connectors are built (see types.ts).

import { practiceConnector } from "./practice";
import type { PortalConnector } from "./types";
import { xceleratorConnector } from "./xcelerator";

export const CONNECTORS: readonly PortalConnector[] = [xceleratorConnector, practiceConnector];

export function connectorFor(id: string): PortalConnector | undefined {
  return CONNECTORS.find((c) => c.id === id);
}

/** What the page shows about each portal (no secrets). */
export function connectorSummaries() {
  return CONNECTORS.map((c) => ({
    id: c.id,
    name: c.name,
    description: c.description,
    kind: c.kind,
    actions: c.actions,
    needsXceleratorLogin: Boolean(c.needsXceleratorLogin),
    needsOrderTrackingId: Boolean(c.needsOrderTrackingId),
    missingSettings: c.missingSettings(),
  }));
}

export type ConnectorSummary = ReturnType<typeof connectorSummaries>[number];
