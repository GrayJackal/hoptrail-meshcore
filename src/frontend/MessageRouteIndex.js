// The routes of the channel messages show which repeaters hear each other. A route lists the relays in order,
// from the sender to the companion.
export class MessageRouteIndex {
  constructor() {
    this.routedMessages = [];
  }

  rebuildFromMessages(messages) {
    this.routedMessages = messages.filter((message) => !message.isOutgoing && message.conversationKey.startsWith('channel:') && Array.isArray(message.routes) && message.routes.length > 0);
  }

  // In a route, the relay before a node sent the packet straight to that node. So the node hears that relay.
  listRelaysHeardDirectlyByNode(nodePublicKey) {
    const relaysByHopId = new Map();
    for (const message of this.routedMessages) {
      for (const route of message.routes) {
        route.hopIds.forEach((hopId, index) => {
          if (index === 0 || !nodePublicKey.startsWith(hopId)) return;
          const previousHopId = route.hopIds[index - 1];
          const relay = relaysByHopId.get(previousHopId) ?? { hopId: previousHopId, packetCount: 0, lastSeenMs: 0 };
          relay.packetCount += 1;
          relay.lastSeenMs = Math.max(relay.lastSeenMs, message.timestampMs);
          relaysByHopId.set(previousHopId, relay);
        });
      }
    }
    return [...relaysByHopId.values()];
  }

  // The last relay of a route sent the packet straight to the companion. The SNR of the copy is the SNR of that relay.
  listRelaysHeardDirectlyByCompanion() {
    const relaysByHopId = new Map();
    for (const message of this.routedMessages) {
      for (const route of message.routes) {
        const lastHopId = route.hopIds.at(-1);
        if (!lastHopId) continue;
        const relay = relaysByHopId.get(lastHopId) ?? { hopId: lastHopId, packetCount: 0, lastSeenMs: 0, latestSnr: null };
        relay.packetCount += 1;
        if (message.timestampMs >= relay.lastSeenMs) {
          relay.lastSeenMs = message.timestampMs;
          if (Number.isFinite(route.snr)) relay.latestSnr = route.snr;
        }
        relaysByHopId.set(lastHopId, relay);
      }
    }
    return [...relaysByHopId.values()];
  }

  // A sender whose first relay is the node is in direct range of the node.
  listSendersHeardThroughNode(nodePublicKey) {
    const sendersByKey = new Map();
    for (const message of this.routedMessages) {
      const routeThroughNode = message.routes.find((route) => route.hopIds.length > 0 && nodePublicKey.startsWith(route.hopIds[0]));
      if (!routeThroughNode) continue;
      const senderKey = message.senderPublicKeyPrefix || message.senderName;
      const sender = sendersByKey.get(senderKey) ?? { name: message.senderName, publicKeyPrefix: message.senderPublicKeyPrefix, lastHeardMs: 0, messageCount: 0, fewestHops: Number.POSITIVE_INFINITY, hopIdByteCount: 1 };
      sender.messageCount += 1;
      if (message.timestampMs >= sender.lastHeardMs) {
        sender.lastHeardMs = message.timestampMs;
        sender.name = message.senderName;
      }
      sender.fewestHops = Math.min(sender.fewestHops, routeThroughNode.hopIds.length);
      sender.hopIdByteCount = Math.max(sender.hopIdByteCount, routeThroughNode.hopIdByteCount ?? 1);
      sendersByKey.set(senderKey, sender);
    }
    return [...sendersByKey.values()].sort((first, second) => second.lastHeardMs - first.lastHeardMs);
  }
}
