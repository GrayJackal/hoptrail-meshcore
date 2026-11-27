import { calculateDistanceKm, hasValidPosition } from './geo-math.js';
import { NODE_TYPE_REPEATER, NODE_TYPE_ROOM_SERVER } from './node-types.js';

const MAXIMUM_PLAUSIBLE_HOP_DISTANCE_KM = 250;

export function listRelayCandidates(knownNodes, nodeDirectory) {
  const candidatesByPublicKey = new Map();
  for (const node of [...knownNodes, ...nodeDirectory.listNodesWithPosition()]) {
    const canRelay = node.type === NODE_TYPE_REPEATER || node.type === NODE_TYPE_ROOM_SERVER;
    if (canRelay && hasValidPosition(node) && !candidatesByPublicKey.has(node.publicKey)) candidatesByPublicKey.set(node.publicKey, node);
  }
  return [...candidatesByPublicKey.values()];
}

// A hop ID is the first 1 to 3 bytes of a public key, so more than one repeater can match. The search goes
// from the companion back to the sender, and takes the match that is nearest to the hop after it.
export function resolveHopIdsToRelayNodes(hopIds, companionPosition, relayCandidates, excludedPublicKey = null) {
  const hopsFromCompanionOutward = [];
  let nextPosition = hasValidPosition(companionPosition) ? companionPosition : null;
  for (const hopId of [...hopIds].reverse()) {
    let nearestCandidate = null;
    let nearestDistanceKm = MAXIMUM_PLAUSIBLE_HOP_DISTANCE_KM;
    let candidateCount = 0;
    for (const candidate of relayCandidates) {
      if (!candidate.publicKey.startsWith(hopId) || candidate.publicKey === excludedPublicKey) continue;
      const distanceKm = nextPosition ? calculateDistanceKm(candidate, nextPosition) : 0;
      if (distanceKm >= MAXIMUM_PLAUSIBLE_HOP_DISTANCE_KM) continue;
      candidateCount += 1;
      if (distanceKm < nearestDistanceKm) {
        nearestCandidate = candidate;
        nearestDistanceKm = distanceKm;
      }
    }
    hopsFromCompanionOutward.push({ hopId, relayNode: nearestCandidate, candidateCount });
    if (nearestCandidate) nextPosition = nearestCandidate;
  }
  return hopsFromCompanionOutward.reverse();
}

export function describeHopMatch(hop) {
  if (!hop.relayNode) return `ID ${hop.hopId.toUpperCase()}: no known repeater with a position matches`;
  if (hop.candidateCount > 1) return `ID ${hop.hopId.toUpperCase()}: ${hop.candidateCount} repeaters match, the nearest one is shown`;
  return `ID ${hop.hopId.toUpperCase()}`;
}
