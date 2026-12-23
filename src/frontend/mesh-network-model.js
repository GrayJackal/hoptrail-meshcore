import { calculateDistanceKm, hasValidPosition } from './geo-math.js';
import { NODE_TYPE_CLIENT, NODE_TYPE_REPEATER } from './node-types.js';
import { listRelayCandidates, resolveHopIdsToRelayNodes } from './message-route-resolver.js';
import { findSignalQualityForSnr } from './signal-strength-scale.js';

export const NODE_ROLE_COMPANION = 'companion';
export const NODE_ROLE_OWN_REPEATER = 'own-repeater';
export const NODE_ROLE_NEIGHBOUR = 'neighbour';
export const NODE_ROLE_RELAYED_CLIENT = 'relayed-client';
export const NODE_ROLE_HEARD = 'heard';

export const LINK_KIND_REPEATER_NEIGHBOUR = 'repeater-neighbour';
export const LINK_KIND_COMPANION_REPEATER = 'companion-repeater';
export const LINK_KIND_COMPANION_DIRECT = 'companion-direct';
export const LINK_KIND_RELAYED_CLIENT = 'relayed-client';
export const LINK_KIND_SEEN_IN_ROUTES = 'seen-in-routes';

const COMPANION_NODE_ID = 'companion';
const MAXIMUM_RELAYED_CLIENT_DISTANCE_KM = 80;

const splitPathIntoHopHashes = (path, hashByteCount) => (path ? path.toLowerCase().match(new RegExp(`.{${hashByteCount * 2}}`, 'g')) ?? [] : []);

function createLink(kind, fromNode, toNode, details = {}) {
  return {
    id: `${kind}:${fromNode.id}:${toNode.id}`,
    kind,
    fromNodeId: fromNode.id,
    toNodeId: toNode.id,
    snr: details.snr ?? Number.NaN,
    signalQuality: findSignalQualityForSnr(details.snr),
    lastHeardMs: details.lastHeardMs ?? Number.NaN,
    snrSourceLabel: details.snrSourceLabel ?? '',
    distanceKm: hasValidPosition(fromNode) && hasValidPosition(toNode) ? calculateDistanceKm(fromNode, toNode) : Number.NaN,
    isDrawable: hasValidPosition(fromNode) && hasValidPosition(toNode),
  };
}

export function buildMeshNetworkModel({
  companion, contacts, trackedRepeater, nodeDirectory, ownRepeaterPublicKeyPrefix, ownRepeaterFallbackName,
  sendersHeardThroughOwnRepeater = [], relaysHeardDirectlyByOwnRepeater = [], relaysHeardDirectlyByCompanion = [], nodesInDirectRangeOfRadio = [],
}) {
  const nodesById = new Map();
  const links = [];
  const ownRepeaterPrefix = (ownRepeaterPublicKeyPrefix ?? '').toLowerCase();
  const findContactByPrefix = (prefix) => contacts.find((contact) => contact.publicKey.startsWith(prefix));

  const companionNode = companion && {
    id: COMPANION_NODE_ID,
    publicKey: companion.publicKey,
    name: companion.name,
    type: NODE_TYPE_CLIENT,
    role: NODE_ROLE_COMPANION,
    latitude: companion.latitude,
    longitude: companion.longitude,
    positionIsApproximate: companion.positionIsHomeLocation,
    positionIsSetOnDashboard: companion.positionIsSetOnDashboard,
    isOnline: companion.isOnline,
  };
  if (companionNode) nodesById.set(companionNode.id, companionNode);

  const findOrCreateNodeForPublicKeyPrefix = (publicKeyPrefix, role, fallbackName) => {
    const prefix = publicKeyPrefix.toLowerCase();
    const contact = findContactByPrefix(prefix);
    const directoryNode = nodeDirectory.findNodeByPublicKeyPrefix(prefix);
    const publicKey = contact?.publicKey ?? directoryNode?.publicKey ?? prefix;
    const existingNode = nodesById.get(publicKey);
    if (existingNode) return existingNode;
    const positionSource = hasValidPosition(contact) ? contact : hasValidPosition(directoryNode) ? directoryNode : null;
    const node = {
      id: publicKey,
      publicKey,
      name: contact?.name ?? directoryNode?.name ?? fallbackName ?? prefix.slice(0, 6).toUpperCase(),
      type: contact?.type ?? directoryNode?.type ?? NODE_TYPE_REPEATER,
      role,
      latitude: positionSource?.latitude,
      longitude: positionSource?.longitude,
      positionIsFromDirectory: positionSource !== null && positionSource === directoryNode,
      contact: contact ?? null,
      lastAdvertMs: contact?.lastAdvertMs ?? Date.parse(directoryNode?.lastAdvert ?? ''),
    };
    nodesById.set(node.id, node);
    return node;
  };

  const ownRepeaterNode = ownRepeaterPrefix ? findOrCreateNodeForPublicKeyPrefix(ownRepeaterPrefix, NODE_ROLE_OWN_REPEATER, ownRepeaterFallbackName) : null;
  if (ownRepeaterNode) {
    ownRepeaterNode.isOnline = trackedRepeater?.isOnline ?? null;
    ownRepeaterNode.isTrackedInHomeAssistant = Boolean(trackedRepeater?.isTrackedInHomeAssistant);
  }

  const neighboursWithoutPosition = [];
  for (const neighbour of trackedRepeater?.neighbours ?? []) {
    if (!ownRepeaterNode) break;
    const neighbourNode = findOrCreateNodeForPublicKeyPrefix(neighbour.publicKeyPrefix, NODE_ROLE_NEIGHBOUR, neighbour.name);
    if (neighbourNode.role === NODE_ROLE_COMPANION || neighbourNode === ownRepeaterNode) continue;
    neighbourNode.snrAtOwnRepeater = neighbour.snr;
    neighbourNode.lastHeardByOwnRepeaterMs = neighbour.lastHeardMs;
    neighbourNode.sightingsIn48Hours = neighbour.sightingsIn48Hours;
    const link = createLink(LINK_KIND_REPEATER_NEIGHBOUR, neighbourNode, ownRepeaterNode, { snr: neighbour.snr, lastHeardMs: neighbour.lastHeardMs, snrSourceLabel: `SNR at ${ownRepeaterNode.name}` });
    link.isStale = !neighbour.isCurrentlyHeard;
    links.push(link);
    if (!link.isDrawable) neighboursWithoutPosition.push(neighbourNode);
  }

  for (const contact of contacts) {
    const isOwnRepeater = ownRepeaterNode && contact.publicKey === ownRepeaterNode.publicKey;
    const node = isOwnRepeater ? ownRepeaterNode : findOrCreateNodeForPublicKeyPrefix(contact.publicKey, NODE_ROLE_HEARD, contact.name);
    node.contact = contact;
    node.hopCountFromCompanion = contact.advertPathLength ?? (contact.outPathLength >= 0 ? contact.outPathLength : null);
    const isHeardDirectly = contact.advertPathLength === 0 || contact.outPathLength === 0;
    node.isHeardDirectlyByCompanion = isHeardDirectly;
    if (!companionNode) continue;
    if (isOwnRepeater) {
      links.push(createLink(LINK_KIND_COMPANION_REPEATER, companionNode, ownRepeaterNode, {
        snr: isHeardDirectly ? trackedRepeater?.statusValues.last_snr : Number.NaN,
        lastHeardMs: trackedRepeater?.latestStatusUpdateMs,
        snrSourceLabel: `Last SNR received at ${ownRepeaterNode.name}`,
      }));
      continue;
    }
    if (isHeardDirectly) links.push(createLink(LINK_KIND_COMPANION_DIRECT, node, companionNode, { lastHeardMs: contact.lastAdvertMs }));
    const advertHopHashes = splitPathIntoHopHashes(contact.advertPath, contact.advertPathHashByteCount);
    const isRelayedFirstByOwnRepeater = ownRepeaterNode && contact.type === NODE_TYPE_CLIENT && advertHopHashes.length > 0 && ownRepeaterNode.publicKey.startsWith(advertHopHashes[0])
      && hasValidPosition(node) && hasValidPosition(ownRepeaterNode) && calculateDistanceKm(node, ownRepeaterNode) <= MAXIMUM_RELAYED_CLIENT_DISTANCE_KM;
    if (isRelayedFirstByOwnRepeater) {
      if (node.role === NODE_ROLE_HEARD) node.role = NODE_ROLE_RELAYED_CLIENT;
      links.push(createLink(LINK_KIND_RELAYED_CLIENT, node, ownRepeaterNode, { lastHeardMs: contact.lastAdvertMs }));
    }
  }

  // The neighbour list of the repeater fills slowly, because it needs an advert from each neighbour. The message
  // routes show a direct link sooner: the relay before the repeater in a route is in direct range of the repeater.
  const relayCandidates = listRelayCandidates(contacts, nodeDirectory);
  const sortRelaysByLongestHopIdFirst = (relays) => [...relays].sort((firstRelay, secondRelay) => secondRelay.hopId.length - firstRelay.hopId.length);
  const listNodesLinkedDirectlyTo = (targetNode, linkKinds) => links.filter((link) => linkKinds.includes(link.kind) && link.toNodeId === targetNode.id).map((link) => nodesById.get(link.fromNodeId));
  // A short hop ID can match two repeaters at the same site. The repeater that has a known direct link is the sender.
  const findOrCreateNodeForHopId = (hopId, nodeThatHeardTheRelay, role, nodesWithKnownDirectLink) => {
    const knownMatches = nodesWithKnownDirectLink.filter((node) => node.publicKey.startsWith(hopId));
    if (knownMatches.length === 1) return knownMatches[0];
    const candidates = knownMatches.length > 1 ? knownMatches.filter(hasValidPosition) : relayCandidates;
    const relayNode = resolveHopIdsToRelayNodes([hopId], nodeThatHeardTheRelay, candidates, nodeThatHeardTheRelay.publicKey)[0]?.relayNode ?? knownMatches[0];
    if (!relayNode || relayNode.publicKey === companion?.publicKey) return null;
    return findOrCreateNodeForPublicKeyPrefix(relayNode.publicKey, role, relayNode.name);
  };
  if (ownRepeaterNode && hasValidPosition(ownRepeaterNode)) {
    for (const relay of sortRelaysByLongestHopIdFirst(relaysHeardDirectlyByOwnRepeater)) {
      const nodesInDirectRangeOfOwnRepeater = listNodesLinkedDirectlyTo(ownRepeaterNode, [LINK_KIND_REPEATER_NEIGHBOUR, LINK_KIND_SEEN_IN_ROUTES]);
      const relayNode = findOrCreateNodeForHopId(relay.hopId, ownRepeaterNode, NODE_ROLE_NEIGHBOUR, nodesInDirectRangeOfOwnRepeater);
      if (!relayNode || relayNode === ownRepeaterNode || relayNode === companionNode) continue;
      if (relayNode.role === NODE_ROLE_HEARD) relayNode.role = NODE_ROLE_NEIGHBOUR;
      relayNode.packetsRelayedToOwnRepeater = (relayNode.packetsRelayedToOwnRepeater ?? 0) + relay.packetCount;
      relayNode.lastRelayedToOwnRepeaterMs = Math.max(relayNode.lastRelayedToOwnRepeaterMs ?? 0, relay.lastSeenMs);
      const isInNeighbourList = links.some((link) => link.kind === LINK_KIND_REPEATER_NEIGHBOUR && link.fromNodeId === relayNode.id);
      if (isInNeighbourList) continue;
      const existingSeenInRoutesLink = links.find((link) => link.kind === LINK_KIND_SEEN_IN_ROUTES && link.fromNodeId === relayNode.id);
      if (existingSeenInRoutesLink) {
        existingSeenInRoutesLink.packetCount += relay.packetCount;
        existingSeenInRoutesLink.lastHeardMs = Math.max(existingSeenInRoutesLink.lastHeardMs, relay.lastSeenMs);
        continue;
      }
      const link = createLink(LINK_KIND_SEEN_IN_ROUTES, relayNode, ownRepeaterNode, { lastHeardMs: relay.lastSeenMs });
      link.packetCount = relay.packetCount;
      links.push(link);
    }
  }
  if (companionNode && hasValidPosition(companionNode)) {
    for (const relay of sortRelaysByLongestHopIdFirst(relaysHeardDirectlyByCompanion)) {
      if (ownRepeaterNode?.publicKey.startsWith(relay.hopId)) {
        const companionRepeaterLink = links.find((link) => link.kind === LINK_KIND_COMPANION_REPEATER);
        if (companionRepeaterLink && Number.isFinite(relay.latestSnr)) {
          const isNewestRelayRecord = !(relay.lastSeenMs < companionRepeaterLink.newestRelayRecordMs);
          if (isNewestRelayRecord) {
            companionRepeaterLink.snr = relay.latestSnr;
            companionRepeaterLink.signalQuality = findSignalQualityForSnr(relay.latestSnr);
            companionRepeaterLink.lastHeardMs = relay.lastSeenMs;
            companionRepeaterLink.newestRelayRecordMs = relay.lastSeenMs;
          }
          companionRepeaterLink.packetCount = (companionRepeaterLink.packetCount ?? 0) + relay.packetCount;
        }
        continue;
      }
      const relayNode = findOrCreateNodeForHopId(relay.hopId, companionNode, NODE_ROLE_HEARD, listNodesLinkedDirectlyTo(companionNode, [LINK_KIND_COMPANION_DIRECT]));
      if (!relayNode || relayNode === companionNode) continue;
      relayNode.isHeardDirectlyByCompanion = true;
      const existingDirectLink = links.find((link) => link.kind === LINK_KIND_COMPANION_DIRECT && link.fromNodeId === relayNode.id);
      const directLink = existingDirectLink ?? createLink(LINK_KIND_COMPANION_DIRECT, relayNode, companionNode, { snr: relay.latestSnr, lastHeardMs: relay.lastSeenMs });
      const isNewestRelayRecord = !(relay.lastSeenMs < directLink.newestRelayRecordMs);
      if (existingDirectLink && Number.isFinite(relay.latestSnr) && isNewestRelayRecord) {
        existingDirectLink.snr = relay.latestSnr;
        existingDirectLink.signalQuality = findSignalQualityForSnr(relay.latestSnr);
      }
      if (isNewestRelayRecord) directLink.newestRelayRecordMs = relay.lastSeenMs;
      directLink.packetCount = (directLink.packetCount ?? 0) + relay.packetCount;
      if (!existingDirectLink) links.push(directLink);
    }
  }

  // A node that answered the range search is in direct range of the radio, in both directions.
  for (const nodeInRange of nodesInDirectRangeOfRadio) {
    const isOwnRepeater = Boolean(ownRepeaterNode) && nodeInRange.publicKey === ownRepeaterNode.publicKey;
    const node = isOwnRepeater ? ownRepeaterNode : findOrCreateNodeForPublicKeyPrefix(nodeInRange.publicKey, NODE_ROLE_HEARD);
    if (node === companionNode) continue;
    node.isHeardDirectlyByCompanion = true;
    node.snrOfRadioAtNodeDb = nodeInRange.snrOfRadioAtNodeDb;
    node.snrOfNodeAtRadioDb = nodeInRange.snrOfNodeAtRadioDb;
    node.answeredRangeSearchAtMs = nodeInRange.answeredAtMs;
    if (!companionNode) continue;
    let link = links.find((candidate) => (isOwnRepeater ? candidate.kind === LINK_KIND_COMPANION_REPEATER : candidate.kind === LINK_KIND_COMPANION_DIRECT && candidate.fromNodeId === node.id));
    if (!link) {
      link = isOwnRepeater ? createLink(LINK_KIND_COMPANION_REPEATER, companionNode, node) : createLink(LINK_KIND_COMPANION_DIRECT, node, companionNode);
      links.push(link);
    }
    link.snrOfRadioAtNodeDb = nodeInRange.snrOfRadioAtNodeDb;
    // A reading that is newer than the search keeps its SNR on the link.
    if (Number.isFinite(link.snr) && link.lastHeardMs > nodeInRange.answeredAtMs) continue;
    link.snr = nodeInRange.snrOfNodeAtRadioDb;
    link.signalQuality = findSignalQualityForSnr(link.snr);
    link.snrSourceLabel = `SNR at ${companionNode.name}`;
    if (!(link.lastHeardMs > nodeInRange.answeredAtMs)) link.lastHeardMs = nodeInRange.answeredAtMs;
  }

  // A channel message carries the sender name. It carries the sender key only when the sender is a contact.
  const relayedSenders = sendersHeardThroughOwnRepeater.map((sender) => {
    const contact = (sender.publicKeyPrefix && findContactByPrefix(sender.publicKeyPrefix)) || contacts.find((candidate) => candidate.name === sender.name);
    const directoryNode = contact ? null : nodeDirectory.findNodeByName(sender.name);
    const publicKey = contact?.publicKey ?? directoryNode?.publicKey;
    if (!ownRepeaterNode || !publicKey || publicKey === ownRepeaterNode.publicKey || publicKey === companion?.publicKey) return { ...sender, nodeId: null };
    const node = findOrCreateNodeForPublicKeyPrefix(publicKey, NODE_ROLE_RELAYED_CLIENT, sender.name);
    if (node.role === NODE_ROLE_HEARD) node.role = NODE_ROLE_RELAYED_CLIENT;
    node.relayedSender = sender;
    const link = createLink(LINK_KIND_RELAYED_CLIENT, node, ownRepeaterNode, { lastHeardMs: sender.lastHeardMs });
    if (!links.some((existingLink) => existingLink.id === link.id)) links.push(link);
    return { ...sender, nodeId: hasValidPosition(node) ? node.id : null };
  });

  return { nodesById, nodes: [...nodesById.values()], links, companionNode: companionNode ?? null, ownRepeaterNode, neighboursWithoutPosition, relayedSenders };
}

export function estimateAdvertRouteToCompanion(networkModel, node, nodeDirectory) {
  const contact = node?.contact;
  if (!contact || !networkModel.companionNode || !hasValidPosition(networkModel.companionNode) || !hasValidPosition(node)) return null;
  const hopIds = splitPathIntoHopHashes(contact.advertPath, contact.advertPathHashByteCount);
  if (hopIds.length === 0) return null;
  const hops = resolveHopIdsToRelayNodes(hopIds, networkModel.companionNode, listRelayCandidates(networkModel.nodes, nodeDirectory), node.publicKey);
  return {
    hops,
    positions: [node, ...hops.map((hop) => hop.relayNode).filter(Boolean), networkModel.companionNode],
    unresolvedHopCount: hops.filter((hop) => !hop.relayNode).length,
  };
}
