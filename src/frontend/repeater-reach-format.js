import { calculateSignalHealthPercentage, formatSnr } from './signal-strength-scale.js';
import { formatElapsedTimeSince } from './time-format.js';

const prefixesNameTheSameNode = (firstPrefix, secondPrefix) => firstPrefix.startsWith(secondPrefix) || secondPrefix.startsWith(firstPrefix);

export function findReachResultForNeighbour(reachTestState, repeaterPublicKey, neighbourPublicKey) {
  if (!reachTestState || !repeaterPublicKey || !neighbourPublicKey) return null;
  return reachTestState.results.find((result) => prefixesNameTheSameNode(repeaterPublicKey, result.repeaterPublicKeyPrefix) && prefixesNameTheSameNode(neighbourPublicKey, result.neighbourPublicKeyPrefix)) ?? null;
}

export function findRunningReachTestForNeighbour(reachTestState, repeaterPublicKey, neighbourPublicKey) {
  const runningTest = reachTestState?.runningTest;
  if (!runningTest || !repeaterPublicKey || !neighbourPublicKey) return null;
  return prefixesNameTheSameNode(repeaterPublicKey, runningTest.repeaterPublicKeyPrefix) && prefixesNameTheSameNode(neighbourPublicKey, runningTest.neighbourPublicKeyPrefix) ? runningTest : null;
}

// The percentage is the share of test packets that came back.
export function calculateReturnedPercentageOfReachResult(reachResult) {
  return reachResult && reachResult.sentCount > 0 ? Math.round((reachResult.returnedCount / reachResult.sentCount) * 100) : Number.NaN;
}

// The SNR at the neighbour tells how well the neighbour hears the repeater.
export function describeReachResultInLines({ reachResult, runningTest, traceCountPerTest, spreadingFactor, textWithoutResult }) {
  const lines = [];
  if (runningTest) {
    lines.push(`Testing, packet ${Math.max(1, runningTest.traceNumber)} of ${traceCountPerTest}\u2026`);
  } else if (reachResult && reachResult.sentCount > 0) {
    lines.push(`${reachResult.returnedCount} of ${reachResult.sentCount} came back \u00b7 ${formatElapsedTimeSince(reachResult.testedAtMs)}`);
    if (Number.isFinite(reachResult.snrAtNeighbourDb)) lines.push(`Hears your repeater at ${formatSnr(reachResult.snrAtNeighbourDb)} (${calculateSignalHealthPercentage(reachResult.snrAtNeighbourDb, spreadingFactor)} %)`);
    else if (reachResult.relayedByRepeaterCount === 0) lines.push('Your repeater did not relay the packets');
    else lines.push('Your repeater sent them, no answer');
  } else if (textWithoutResult) {
    lines.push(textWithoutResult);
  }
  if (!runningTest && reachResult?.errorText) lines.push(reachResult.errorText);
  return lines;
}
