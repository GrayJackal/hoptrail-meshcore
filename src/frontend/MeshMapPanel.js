import { LitElement, css, html, nothing, unsafeCSS } from 'lit';
import * as Leaflet from 'leaflet';
import leafletStyles from 'leaflet/dist/leaflet.css';
import {
  buildIconSvgMarkup, mdiAccessPointNetwork, mdiAccount, mdiClose, mdiCrosshairsGps, mdiHomeVariant, mdiLayersOutline, mdiMessageTextOutline, mdiMinus, mdiPlay, mdiPlus,
  mdiAccountMultipleOutline, mdiMapMarkerOutline, mdiRadar, mdiRadioTower, mdiServerNetwork, mdiThermometer, renderIcon,
} from './dashboard-icons.js';
import { OPEN_SETTINGS_EVENT } from './dashboard-events.js';
import { dashboardSharedStyles, followSystemDarkMode } from './dashboard-shared-styles.js';
import { buildCurvedPathBetweenPositions, calculateDistanceKm, formatDistance, hasValidPosition } from './geo-math.js';
import {
  LINK_KIND_COMPANION_DIRECT, LINK_KIND_COMPANION_REPEATER, LINK_KIND_RELAYED_CLIENT, LINK_KIND_REPEATER_NEIGHBOUR, LINK_KIND_SEEN_IN_ROUTES,
  NODE_ROLE_COMPANION, NODE_ROLE_HEARD, NODE_ROLE_NEIGHBOUR, NODE_ROLE_OWN_REPEATER, NODE_ROLE_RELAYED_CLIENT,
  buildMeshNetworkModel, estimateAdvertRouteToCompanion,
} from './mesh-network-model.js';
import {
  NODE_TYPE_CLIENT, NODE_TYPE_LABELS, NODE_TYPE_ROOM_SERVER, NODE_TYPE_SENSOR,
} from './node-types.js';
import { DEFAULT_NODE_DIRECTORY_URL, sharedNodeDirectory } from './NodeDirectory.js';
import { calculateReturnedPercentageOfReachResult, describeReachResultInLines, findReachResultForNeighbour, findRunningReachTestForNeighbour } from './repeater-reach-format.js';
import { SIGNAL_QUALITY_LEVELS, UNKNOWN_SIGNAL_QUALITY, calculateSignalHealthPercentage, findHealthColor, formatSnr } from './signal-strength-scale.js';
import { buildInitials, calculateNameHue } from './name-avatar.js';
import { sharedMeshClient } from './MeshClient.js';
import { MessageRouteIndex } from './MessageRouteIndex.js';
import { listRelayCandidates, resolveHopIdsToRelayNodes } from './message-route-resolver.js';
import { formatElapsedTimeSince } from './time-format.js';

import { HIDE_MESSAGE_ROUTE_EVENT, OPEN_DIRECT_CONVERSATION_EVENT, SHOW_MESSAGE_ROUTE_EVENT } from './dashboard-events.js';

const ESRI_CANVAS_TILE_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/{canvasLayer}/MapServer/tile/{z}/{y}/{x}';
const DARK_CANVAS_LAYERS = { base: 'World_Dark_Gray_Base', labels: 'World_Dark_Gray_Reference' };
const LIGHT_CANVAS_LAYERS = { base: 'World_Light_Gray_Base', labels: 'World_Light_Gray_Reference' };
const TILE_ATTRIBUTION = 'Tiles &copy; Esri &mdash; Esri, HERE, Garmin, &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors';
const MAXIMUM_TILE_ZOOM_LEVEL = 16;
const COMPANION_COLOR = '#a78bfa';
const OWN_REPEATER_COLOR = '#22d3ee';
const HEARD_NODE_COLOR = '#94a3b8';
const SINGLE_NODE_ZOOM_LEVEL = 11;
const FIRST_PAINT_ANIMATION_MS = 2400;
const NETWORK_MODEL_REBUILD_DELAY_MS = 250;
const WORLD_VIEW_CENTER = [20, 0];
const WORLD_VIEW_ZOOM_LEVEL = 2;
const RELAYED_SENDER_PANEL_MINIMUM_MAP_WIDTH_PX = 640;
const RELAYED_SENDER_PANEL_MINIMUM_MAP_HEIGHT_PX = 520;
const RELAYED_SENDER_FOCUS_ZOOM_LEVEL = 12;
const LEFT_COLUMN_WIDTH_PX = 264;
const MAXIMUM_SHOWN_MESSAGE_COPIES = 3;
const MESSAGE_ROUTE_COLOR = '#f0abfc';
const MESSAGE_ROUTE_SECONDARY_COLOR = '#c4b5fd';
const SEEN_IN_ROUTES_LINK_COLOR = '#818cf8';
const MESSAGE_ROUTE_DRAW_IN_MS = 1100;
const MESSAGE_ROUTE_MAP_MOVE_TIMEOUT_MS = 1600;
const MESSAGE_ROUTE_RETURN_TO_PREVIOUS_VIEW_DELAY_MS = 1400;
const MESSAGE_ROUTE_SEGMENT_CURVATURE = 0.09;
const MESSAGE_ROUTE_SEGMENT_POINT_COUNT = 14;
const ROUTE_HOP_DOT_RADIUS_PX = 5;
const MESSAGE_ROUTE_MINIMUM_SHARE_OF_MAP = 0.22;
const MESSAGE_ROUTE_MAXIMUM_ZOOM_LEVEL = 13.5;
const RELAYED_CLIENT_COLOR = '#f472b6';
const LABEL_HEIGHT_PX = 20;
const LABEL_HORIZONTAL_PADDING_PX = 16;
const LABEL_WIDTH_PER_CHARACTER_PX = 5.7;
const LABEL_GAP_FROM_MARKER_PX = 2;
const LABEL_DIRECTIONS_BY_PREFERENCE = ['top', 'right', 'left', 'bottom'];
const MARKER_SCALE_AT_SMALL_ZOOM = 0.7;
const LABEL_SCALE_AT_SMALL_ZOOM = 0.8;
const SMALL_ZOOM_LEVEL = 8.5;
const FULL_MARKER_SIZE_ZOOM_LEVEL = 12;
const NEIGHBOUR_CURRENTLY_HEARD_AGE_MS = 24 * 60 * 60 * 1000;
const RANGE_SEARCH_RESULT_LIFETIME_ON_MAP_MS = 6 * 60 * 60 * 1000;
const KEY_PREFIX_LENGTH_IN_COMMAND = 12;
const KEY_CHARACTERS_IN_PLACEHOLDER_NAME = 6;

const ROLE_LABELS = {
  [NODE_ROLE_COMPANION]: 'Your companion',
  [NODE_ROLE_OWN_REPEATER]: 'Your repeater',
  [NODE_ROLE_NEIGHBOUR]: 'Neighbour of your repeater',
  [NODE_ROLE_RELAYED_CLIENT]: 'Client relayed by your repeater',
  [NODE_ROLE_HEARD]: 'Heard by your companion',
};
const MARKER_SIZE_BY_ROLE = { [NODE_ROLE_COMPANION]: 30, [NODE_ROLE_OWN_REPEATER]: 34, [NODE_ROLE_NEIGHBOUR]: 26, [NODE_ROLE_RELAYED_CLIENT]: 22, [NODE_ROLE_HEARD]: 20 };

const labelBoxesOverlap = (first, second) => first.left < second.right && second.left < first.right && first.top < second.bottom && second.top < first.bottom;

function buildLabelOffsetForDirection(direction, markerRadiusPx) {
  const distance = markerRadiusPx + LABEL_GAP_FROM_MARKER_PX;
  if (direction === 'right') return [distance, 0];
  if (direction === 'left') return [-distance, 0];
  return [0, direction === 'bottom' ? distance : -distance];
}
const MARKER_STACK_ORDER_BY_ROLE = { [NODE_ROLE_COMPANION]: 900, [NODE_ROLE_OWN_REPEATER]: 1000, [NODE_ROLE_NEIGHBOUR]: 600, [NODE_ROLE_RELAYED_CLIENT]: 500, [NODE_ROLE_HEARD]: 300 };

function findIconPathForNode(node) {
  if (node.role === NODE_ROLE_COMPANION) return mdiHomeVariant;
  if (node.type === NODE_TYPE_CLIENT) return mdiAccount;
  if (node.type === NODE_TYPE_ROOM_SERVER) return mdiServerNetwork;
  if (node.type === NODE_TYPE_SENSOR) return mdiThermometer;
  return mdiRadioTower;
}

function createTextElement(tagName, className, text) {
  const element = document.createElement(tagName);
  element.className = className;
  element.textContent = text;
  return element;
}

export class MeshMapPanel extends LitElement {
  static properties = {
    networkModel: { state: true },
    selectedNodeId: { state: true },
    shownMessageRoute: { state: true },
    showsNetworkDirectory: { state: true },
    showsRelayedSenderPanel: { state: true },
    showsRepeaterReachPanel: { state: true },
    showsRadioRangePanel: { state: true },
    panelErrorText: { state: true },
    directoryNodeCount: { state: true },
  };

  constructor() {
    super();
    this.networkModel = null;
    this.messageRouteIndex = new MessageRouteIndex();
    this.networkModelRebuildTimer = null;
    this.applySessionChangeToView = (event) => {
      if (event.detail.kind === 'node-directory') this.directoryNodeCount = this.nodeDirectory.listNodesWithPosition().length;
      this.scheduleNetworkModelRebuild();
    };
    this.selectedNodeId = null;
    this.showsNetworkDirectory = false;
    this.directoryNodeCount = 0;
    this.nodeDirectory = sharedNodeDirectory;
    this.leafletMap = null;
    this.tileLayer = null;
    this.tileLayerIsDark = null;
    this.lastDrawnModelSignature = '';
    this.userHasMovedMap = false;
    this.hasFittedMapToNetwork = false;
    this.selectedDirectoryNode = null;
    this.shownMessageRoute = null;
    this.mapViewBeforeMessageRoute = null;
    this.messageRouteAwaitsMapMove = false;
    this.messageRouteDrawInIsPending = false;
    this.showRequestedMessageRoute = (event) => this.showMessageRouteOnMap(event.detail);
    this.hideRequestedMessageRoute = () => this.hideMessageRouteOnMap();
    this.showsRelayedSenderPanel = null;
    this.showsRepeaterReachPanel = false;
    this.showsRadioRangePanel = false;
    this.panelErrorText = '';
  }

  connectedCallback() {
    super.connectedCallback();
    // Lit does not render again when the page attaches the panel a second time, and the map was removed.
    this.requestUpdate();
    this.stopFollowingDarkMode = followSystemDarkMode(this, () => this.applyTileLayerForCurrentTheme());
    sharedMeshClient.addEventListener('changed', this.applySessionChangeToView);
    window.addEventListener(SHOW_MESSAGE_ROUTE_EVENT, this.showRequestedMessageRoute);
    window.addEventListener(HIDE_MESSAGE_ROUTE_EVENT, this.hideRequestedMessageRoute);
    this.nodeDirectory.loadFromUrl(DEFAULT_NODE_DIRECTORY_URL).then(() => {
      this.directoryNodeCount = this.nodeDirectory.listNodesWithPosition().length;
      this.rebuildNetworkModelFromSession();
    });
    this.rebuildNetworkModelFromSession();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.stopFollowingDarkMode?.();
    sharedMeshClient.removeEventListener('changed', this.applySessionChangeToView);
    window.removeEventListener(SHOW_MESSAGE_ROUTE_EVENT, this.showRequestedMessageRoute);
    window.removeEventListener(HIDE_MESSAGE_ROUTE_EVENT, this.hideRequestedMessageRoute);
    window.clearTimeout(this.messageRouteMapMoveTimer);
    window.clearTimeout(this.returnToPreviousMapViewTimer);
    window.clearTimeout(this.networkModelRebuildTimer);
    this.networkModelRebuildTimer = null;
    this.messageRouteAwaitsMapMove = false;
    this.mapResizeObserver?.disconnect();
    this.leafletMap?.remove();
    this.leafletMap = null;
    this.tileLayer = null;
    this.tileLayerIsDark = null;
    this.lastDrawnModelSignature = '';
    this.hasFittedMapToNetwork = false;
  }

  // Many messages can arrive in one second after the radio connects. One rebuild then covers all of them.
  scheduleNetworkModelRebuild() {
    if (this.networkModelRebuildTimer !== null) return;
    this.networkModelRebuildTimer = window.setTimeout(() => {
      this.networkModelRebuildTimer = null;
      this.rebuildNetworkModelFromSession();
    }, NETWORK_MODEL_REBUILD_DELAY_MS);
  }

  findOwnRepeaterPublicKey() {
    const repeaterPrefix = (sharedMeshClient.settings.ownRepeaterPublicKeyPrefix ?? '').toLowerCase();
    if (!repeaterPrefix) return '';
    return sharedMeshClient.contactNodes.find((contact) => contact.publicKey.startsWith(repeaterPrefix))?.publicKey ?? this.nodeDirectory.findNodeByPublicKeyPrefix(repeaterPrefix)?.publicKey ?? repeaterPrefix;
  }

  // Gives the values that the repeater reported after a login, in the form that the network model reads.
  buildTrackedRepeaterFromMonitor(ownRepeaterPublicKey) {
    const monitor = sharedMeshClient.repeaterMonitor;
    if (!monitor?.status || monitor.repeaterPublicKey !== ownRepeaterPublicKey) return null;
    const nowMs = Date.now();
    return {
      isOnline: null,
      isTrackedInHomeAssistant: false,
      statusValues: { last_snr: monitor.status.lastSnrDb },
      latestStatusUpdateMs: monitor.statusReadAtMs,
      neighbours: monitor.neighbours.map((neighbour) => ({ ...neighbour, isCurrentlyHeard: nowMs - neighbour.lastHeardMs < NEIGHBOUR_CURRENTLY_HEARD_AGE_MS })),
    };
  }

  rebuildNetworkModelFromSession() {
    const ownRepeaterPublicKey = this.findOwnRepeaterPublicKey();
    this.messageRouteIndex.rebuildFromMessages(sharedMeshClient.listMessages());
    this.networkModel = buildMeshNetworkModel({
      companion: sharedMeshClient.companionNode,
      contacts: sharedMeshClient.contactNodes,
      trackedRepeater: this.buildTrackedRepeaterFromMonitor(ownRepeaterPublicKey),
      nodeDirectory: this.nodeDirectory,
      ownRepeaterPublicKeyPrefix: ownRepeaterPublicKey,
      ownRepeaterFallbackName: 'Your repeater',
      sendersHeardThroughOwnRepeater: ownRepeaterPublicKey ? this.messageRouteIndex.listSendersHeardThroughNode(ownRepeaterPublicKey) : [],
      relaysHeardDirectlyByOwnRepeater: ownRepeaterPublicKey ? this.messageRouteIndex.listRelaysHeardDirectlyByNode(ownRepeaterPublicKey) : [],
      relaysHeardDirectlyByCompanion: this.messageRouteIndex.listRelaysHeardDirectlyByCompanion(),
      nodesInDirectRangeOfRadio: this.listNodesOfRecentRangeSearch(),
    });
  }

  // The radio can move, so an old search result does not draw links on the map.
  listNodesOfRecentRangeSearch() {
    const resultOfLastSearch = sharedMeshClient.radioRangeSearch?.resultOfLastSearch;
    if (!resultOfLastSearch || Date.now() - resultOfLastSearch.searchedAtMs > RANGE_SEARCH_RESULT_LIFETIME_ON_MAP_MS) return [];
    return resultOfLastSearch.nodes.map((nodeInRange) => ({ ...nodeInRange, answeredAtMs: resultOfLastSearch.searchedAtMs }));
  }

  // ---- Leaflet map ----

  firstUpdated() {
    this.createLeafletMap();
  }

  updated(changedProperties) {
    if (!this.leafletMap) this.createLeafletMap();
    if (changedProperties.has('networkModel') || changedProperties.has('showsNetworkDirectory') || changedProperties.has('directoryNodeCount')) this.drawNetworkModelOnMap();
    if (changedProperties.has('selectedNodeId') || changedProperties.has('shownMessageRoute')) this.drawHighlightedRoute();
    // The other links and labels fade while a message route shows.
    this.toggleAttribute('route-active', Boolean(this.shownMessageRoute));
  }

  createLeafletMap() {
    const mapContainer = this.renderRoot.querySelector('#leaflet-map');
    if (!mapContainer || this.leafletMap) return;
    this.leafletMap = Leaflet.map(mapContainer, { zoomControl: false, attributionControl: true, zoomSnap: 0.5, worldCopyJump: true, maxZoom: MAXIMUM_TILE_ZOOM_LEVEL + 2 });
    this.leafletMap.attributionControl.setPrefix(false);
    // The map has no built-in region. It shows the world until the mesh gives a node with a position.
    this.leafletMap.setView(WORLD_VIEW_CENTER, WORLD_VIEW_ZOOM_LEVEL);
    // The place names sit above the base tiles and below the links.
    this.leafletMap.createPane('placeLabelPane').style.zIndex = 250;
    this.leafletMap.getPane('placeLabelPane').style.pointerEvents = 'none';
    this.directoryRenderer = Leaflet.canvas({ padding: 0.3 });
    this.directoryLayerGroup = Leaflet.layerGroup().addTo(this.leafletMap);
    this.linkLayerGroup = Leaflet.layerGroup().addTo(this.leafletMap);
    this.routeLayerGroup = Leaflet.layerGroup().addTo(this.leafletMap);
    this.nodeLayerGroup = Leaflet.layerGroup().addTo(this.leafletMap);
    this.leafletMap.on('dragstart', () => { this.userHasMovedMap = true; });
    this.leafletMap.on('zoomend', () => {
      this.applyMarkerScaleForZoomLevel();
      this.showNeighbourLabelsThatDoNotOverlap();
      // The length of the route in pixels changes with the zoom level, and the animation uses that length.
      if (this.shownMessageRoute && !this.messageRouteAwaitsMapMove) this.drawHighlightedRoute();
    });
    this.leafletMap.on('click', () => this.selectNode(null));
    this.applyTileLayerForCurrentTheme();
    this.applyMarkerScaleForZoomLevel();
    // Leaflet reads the container size one time. The card can get its size after the map exists.
    this.mapResizeObserver = new ResizeObserver(() => {
      // The list of relayed senders starts open only when the map has room for it.
      if (this.showsRelayedSenderPanel === null && mapContainer.clientWidth > 0) {
        this.showsRelayedSenderPanel = mapContainer.clientWidth >= RELAYED_SENDER_PANEL_MINIMUM_MAP_WIDTH_PX && mapContainer.clientHeight >= RELAYED_SENDER_PANEL_MINIMUM_MAP_HEIGHT_PX;
        this.hasFittedMapToNetwork = false;
      }
      this.leafletMap?.invalidateSize();
      if (!this.hasFittedMapToNetwork) this.fitMapToLinkedNodes();
    });
    this.mapResizeObserver.observe(mapContainer);
    this.toggleAttribute('first-paint', true);
    setTimeout(() => this.toggleAttribute('first-paint', false), FIRST_PAINT_ANIMATION_MS);
    this.drawNetworkModelOnMap();
  }

  applyTileLayerForCurrentTheme() {
    if (!this.leafletMap) return;
    const isDark = this.hasAttribute('dark');
    if (this.tileLayerIsDark === isDark) return;
    this.tileLayer?.remove();
    const canvasLayers = isDark ? DARK_CANVAS_LAYERS : LIGHT_CANVAS_LAYERS;
    const createCanvasTileLayer = (canvasLayer, pane) => Leaflet.tileLayer(ESRI_CANVAS_TILE_URL, { canvasLayer, pane, attribution: TILE_ATTRIBUTION, maxNativeZoom: MAXIMUM_TILE_ZOOM_LEVEL, maxZoom: MAXIMUM_TILE_ZOOM_LEVEL + 2 });
    this.tileLayer = Leaflet.layerGroup([createCanvasTileLayer(canvasLayers.base, 'tilePane'), createCanvasTileLayer(canvasLayers.labels, 'placeLabelPane')]).addTo(this.leafletMap);
    this.tileLayerIsDark = isDark;
  }

  drawNetworkModelOnMap() {
    if (!this.leafletMap || !this.networkModel) return;
    const model = this.networkModel;
    const modelSignature = JSON.stringify([
      model.nodes.map((node) => [node.id, node.role, node.latitude, node.longitude, node.name, node.isOnline, node.contact?.contactState]),
      model.links.map((link) => [link.id, link.signalQuality.id, link.isStale]),
      this.showsNetworkDirectory, this.directoryNodeCount,
    ]);
    if (modelSignature === this.lastDrawnModelSignature) return;
    this.lastDrawnModelSignature = modelSignature;

    this.linkLayerGroup.clearLayers();
    this.nodeLayerGroup.clearLayers();
    this.directoryLayerGroup.clearLayers();
    this.markerLabels = [];
    for (const link of model.links) if (link.isDrawable) this.addLinkToMap(link, model);
    model.nodes.filter(hasValidPosition).forEach((node, index) => this.addNodeMarkerToMap(node, index));
    this.showNeighbourLabelsThatDoNotOverlap();
    if (this.showsNetworkDirectory) this.addNetworkDirectoryDotsToMap(model);
    this.drawHighlightedRoute();
    if (!this.userHasMovedMap) this.fitMapToLinkedNodes();
  }

  addLinkToMap(link, model) {
    const fromNode = model.nodesById.get(link.fromNodeId);
    const toNode = model.nodesById.get(link.toNodeId);
    const pathPoints = buildCurvedPathBetweenPositions(fromNode, toNode);
    const hasKnownSignal = link.signalQuality !== UNKNOWN_SIGNAL_QUALITY;
    const color = hasKnownSignal ? link.signalQuality.color : link.kind === LINK_KIND_SEEN_IN_ROUTES ? SEEN_IN_ROUTES_LINK_COLOR : link.kind === LINK_KIND_RELAYED_CLIENT ? RELAYED_CLIENT_COLOR : link.kind === LINK_KIND_COMPANION_REPEATER ? OWN_REPEATER_COLOR : HEARD_NODE_COLOR;
    const isPrimaryLink = link.kind === LINK_KIND_REPEATER_NEIGHBOUR || link.kind === LINK_KIND_COMPANION_REPEATER || link.kind === LINK_KIND_SEEN_IN_ROUTES;
    const opacityFactor = link.isStale ? 0.4 : 1;
    if (isPrimaryLink) Leaflet.polyline(pathPoints, { color, weight: 10, opacity: 0.13 * opacityFactor, interactive: false, className: 'mesh-link-glow' }).addTo(this.linkLayerGroup);
    Leaflet.polyline(pathPoints, { color, weight: isPrimaryLink ? 2.5 : 1.5, opacity: (isPrimaryLink ? 0.55 : 0.4) * opacityFactor, interactive: false, className: 'mesh-link-base' }).addTo(this.linkLayerGroup);
    Leaflet.polyline(pathPoints, { color, weight: isPrimaryLink ? 3 : 2, opacity: 0.95 * opacityFactor, interactive: false, className: `mesh-link-flow mesh-link-flow--${isPrimaryLink ? 'primary' : 'secondary'}` }).addTo(this.linkLayerGroup);
    const hoverTarget = Leaflet.polyline(pathPoints, { color, weight: 18, opacity: 0, className: 'mesh-link-hover-target' }).addTo(this.linkLayerGroup);
    hoverTarget.bindTooltip(this.buildLinkTooltipElement(link, fromNode, toNode), { sticky: true, className: 'mesh-tooltip mesh-tooltip--link', direction: 'top', offset: [0, -6] });
  }

  buildLinkTooltipElement(link, fromNode, toNode) {
    const tooltip = document.createElement('div');
    tooltip.append(createTextElement('div', 'mesh-tooltip__title', `${fromNode.name}  ↔  ${toNode.name}`));
    const details = [];
    if (Number.isFinite(link.snr)) details.push(`${formatSnr(link.snr)} · ${link.signalQuality.label}`);
    else if (link.kind === LINK_KIND_COMPANION_DIRECT) details.push('Heard directly, signal not reported');
    else if (link.kind === LINK_KIND_SEEN_IN_ROUTES) details.push('Seen in message routes, signal not reported');
    else if (link.kind === LINK_KIND_RELAYED_CLIENT) details.push('Adverts arrive through your repeater');
    else details.push(UNKNOWN_SIGNAL_QUALITY.label);
    if (Number.isFinite(link.snrOfRadioAtNodeDb)) details.push(`hears your radio at ${formatSnr(link.snrOfRadioAtNodeDb)}`);
    if (Number.isFinite(link.packetCount)) details.push(`${link.packetCount} ${link.packetCount === 1 ? 'packet' : 'packets'} relayed`);
    if (Number.isFinite(link.distanceKm)) details.push(formatDistance(link.distanceKm));
    if (Number.isFinite(link.lastHeardMs)) details.push(`heard ${formatElapsedTimeSince(link.lastHeardMs)}`);
    tooltip.append(createTextElement('div', 'mesh-tooltip__detail', details.join(' · ')));
    return tooltip;
  }

  addNodeMarkerToMap(node, index) {
    const sizePx = MARKER_SIZE_BY_ROLE[node.role] ?? 26;
    const isOwnNode = node.role === NODE_ROLE_COMPANION || node.role === NODE_ROLE_OWN_REPEATER;
    const markerColor = node.role === NODE_ROLE_COMPANION ? COMPANION_COLOR
      : node.role === NODE_ROLE_OWN_REPEATER ? OWN_REPEATER_COLOR
      : node.role === NODE_ROLE_NEIGHBOUR ? this.networkModel.links.find((link) => link.fromNodeId === node.id && link.kind === LINK_KIND_REPEATER_NEIGHBOUR)?.signalQuality.color ?? SEEN_IN_ROUTES_LINK_COLOR
      : node.role === NODE_ROLE_RELAYED_CLIENT ? RELAYED_CLIENT_COLOR : HEARD_NODE_COLOR;
    const isStale = node.contact?.contactState === 'stale';
    const icon = Leaflet.divIcon({
      className: 'node-marker-anchor',
      iconSize: [sizePx, sizePx],
      iconAnchor: [sizePx / 2, sizePx / 2],
      html: `<div class="node-marker node-marker--${node.role}${isStale ? ' node-marker--stale' : ''}" style="--marker-color:${markerColor};--marker-size:${sizePx}px;--marker-delay:${Math.min(index, 30) * 35}ms">${isOwnNode ? '<span class="node-marker__pulse"></span><span class="node-marker__pulse node-marker__pulse--late"></span>' : ''}<span class="node-marker__body">${buildIconSvgMarkup(findIconPathForNode(node), Math.round(sizePx * 0.5))}</span></div>`,
    });
    const marker = Leaflet.marker([node.latitude, node.longitude], { icon, zIndexOffset: MARKER_STACK_ORDER_BY_ROLE[node.role] ?? 0, keyboard: false, riseOnHover: true }).addTo(this.nodeLayerGroup);
    const labelOptions = {
      permanent: isOwnNode,
      direction: node.role === NODE_ROLE_COMPANION ? 'bottom' : 'top',
      offset: buildLabelOffsetForDirection(node.role === NODE_ROLE_COMPANION ? 'bottom' : 'top', sizePx / 2),
      className: `mesh-tooltip mesh-tooltip--node${isOwnNode ? ' mesh-tooltip--own' : ''}`,
    };
    if (isOwnNode || node.role === NODE_ROLE_NEIGHBOUR) this.markerLabels.push({ marker, node, sizePx, labelOptions, isAlwaysPermanent: isOwnNode });
    marker.bindTooltip(createTextElement('span', '', node.name), labelOptions);
    marker.on('click', (event) => {
      Leaflet.DomEvent.stopPropagation(event);
      this.selectNode(node.id);
    });
  }

  // Markers and labels are smaller on a small-scale map, where the nodes are near each other.
  applyMarkerScaleForZoomLevel() {
    const zoomProgress = Math.min(1, Math.max(0, (this.leafletMap.getZoom() - SMALL_ZOOM_LEVEL) / (FULL_MARKER_SIZE_ZOOM_LEVEL - SMALL_ZOOM_LEVEL)));
    this.labelScale = LABEL_SCALE_AT_SMALL_ZOOM + (1 - LABEL_SCALE_AT_SMALL_ZOOM) * zoomProgress;
    const mapContainerStyle = this.leafletMap.getContainer().style;
    mapContainerStyle.setProperty('--map-zoom-scale', String(MARKER_SCALE_AT_SMALL_ZOOM + (1 - MARKER_SCALE_AT_SMALL_ZOOM) * zoomProgress));
    mapContainerStyle.setProperty('--map-label-scale', String(this.labelScale));
  }

  estimateLabelBox(latLng, labelText, markerRadiusPx, direction) {
    const point = this.leafletMap.latLngToContainerPoint(latLng);
    const labelScale = this.labelScale ?? 1;
    const width = (labelText.length * LABEL_WIDTH_PER_CHARACTER_PX + LABEL_HORIZONTAL_PADDING_PX) * labelScale;
    const height = LABEL_HEIGHT_PX * labelScale;
    const distance = markerRadiusPx + LABEL_GAP_FROM_MARKER_PX;
    if (direction === 'right' || direction === 'left') {
      const left = direction === 'right' ? point.x + distance : point.x - distance - width;
      return { left, right: left + width, top: point.y - height / 2, bottom: point.y + height / 2 };
    }
    const top = direction === 'bottom' ? point.y + distance : point.y - distance - height;
    return { left: point.x - width / 2, right: point.x + width / 2, top, bottom: top + height };
  }

  // Permanent labels can cover each other. The labels of your nodes always show. A neighbour label shows
  // permanently only when it has free space; the strongest neighbours get the space first.
  showNeighbourLabelsThatDoNotOverlap() {
    if (!this.leafletMap || !this.markerLabels) return;
    const estimateLabelBox = (markerLabel) => this.estimateLabelBox(markerLabel.marker.getLatLng(), markerLabel.node.name, markerLabel.sizePx / 2, markerLabel.labelOptions.direction);
    const boxesOverlap = labelBoxesOverlap;
    const occupiedBoxes = this.markerLabels.filter((markerLabel) => markerLabel.isAlwaysPermanent).map(estimateLabelBox);
    const neighbourLabels = this.markerLabels.filter((markerLabel) => !markerLabel.isAlwaysPermanent)
      .sort((first, second) => (second.node.snrAtOwnRepeater ?? Number.NEGATIVE_INFINITY) - (first.node.snrAtOwnRepeater ?? Number.NEGATIVE_INFINITY));
    for (const neighbourLabel of neighbourLabels) {
      const labelBox = estimateLabelBox(neighbourLabel);
      const hasFreeSpace = !occupiedBoxes.some((occupiedBox) => boxesOverlap(labelBox, occupiedBox));
      if (hasFreeSpace) occupiedBoxes.push(labelBox);
      if (neighbourLabel.labelOptions.permanent === hasFreeSpace) continue;
      neighbourLabel.labelOptions.permanent = hasFreeSpace;
      neighbourLabel.marker.unbindTooltip();
      neighbourLabel.marker.bindTooltip(createTextElement('span', '', neighbourLabel.node.name), neighbourLabel.labelOptions);
    }
  }

  addNetworkDirectoryDotsToMap(model) {
    const publicKeysInModel = new Set(model.nodes.map((node) => node.publicKey));
    for (const directoryNode of this.nodeDirectory.listNodesWithPosition()) {
      if (publicKeysInModel.has(directoryNode.publicKey)) continue;
      const dot = Leaflet.circleMarker([directoryNode.latitude, directoryNode.longitude], {
        renderer: this.directoryRenderer, radius: 3.2, weight: 1, color: 'rgba(148,163,184,0.75)', fillColor: 'rgba(148,163,184,0.55)', fillOpacity: 1,
      }).addTo(this.directoryLayerGroup);
      dot.bindTooltip(createTextElement('span', '', directoryNode.name), { direction: 'top', className: 'mesh-tooltip mesh-tooltip--node' });
      dot.on('click', (event) => {
        Leaflet.DomEvent.stopPropagation(event);
        this.selectedDirectoryNode = { ...directoryNode, id: `directory:${directoryNode.publicKey}`, role: null, isDirectoryOnly: true };
        this.selectNode(this.selectedDirectoryNode.id);
      });
    }
  }

  drawHighlightedRoute() {
    if (!this.leafletMap) return;
    this.routeLayerGroup.clearLayers();
    if (!this.shownMessageRoute) this.drawEstimatedAdvertRouteOfSelectedNode();
    else if (!this.messageRouteAwaitsMapMove) this.drawShownMessageRoute();
  }

  drawShownMessageRoute() {
    const companionNode = this.networkModel?.companionNode;
    if (!companionNode || !hasValidPosition(companionNode)) return;
    const { senderNode, copies } = this.shownMessageRoute;
    const animatesDrawIn = this.messageRouteDrawInIsPending;
    this.messageRouteDrawInIsPending = false;
    const pulseDelayMs = animatesDrawIn ? MESSAGE_ROUTE_DRAW_IN_MS : 0;
    const setAnimationVariables = (layer, routeLengthPx) => {
      const element = layer.getElement();
      if (!element) return;
      element.style.setProperty('--route-length', `${Math.ceil(routeLengthPx)}px`);
      element.style.setProperty('--route-draw-ms', `${MESSAGE_ROUTE_DRAW_IN_MS}ms`);
      element.style.setProperty('--route-pulse-delay', `${pulseDelayMs}ms`);
    };
    const labelledRelayPublicKeys = new Set();
    const occupiedLabelBoxes = (this.markerLabels ?? []).filter((markerLabel) => markerLabel.isAlwaysPermanent)
      .map((markerLabel) => this.estimateLabelBox(markerLabel.marker.getLatLng(), markerLabel.node.name, markerLabel.sizePx / 2, markerLabel.labelOptions.direction));
    const chooseFreeLabelDirection = (latLng, labelText, markerRadiusPx) => {
      const candidates = LABEL_DIRECTIONS_BY_PREFERENCE.map((direction) => ({ direction, box: this.estimateLabelBox(latLng, labelText, markerRadiusPx, direction) }));
      const freeCandidate = candidates.find((candidate) => !occupiedLabelBoxes.some((occupiedBox) => labelBoxesOverlap(candidate.box, occupiedBox)));
      if (!freeCandidate) return null;
      occupiedLabelBoxes.push(freeCandidate.box);
      return freeCandidate.direction;
    };

    copies.forEach((copy, copyIndex) => {
      const isShortestCopy = copyIndex === 0;
      const positions = [senderNode, ...copy.hops.map((hop) => hop.relayNode), companionNode].filter(hasValidPosition);
      if (positions.length < 2) return;
      // Each position gets the share of the route length that lies before it. A hop appears when the line reaches it.
      const routePoints = [];
      const cumulativeDistancesKm = [0];
      for (let index = 1; index < positions.length; index += 1) {
        const segmentPoints = buildCurvedPathBetweenPositions(positions[index - 1], positions[index], MESSAGE_ROUTE_SEGMENT_CURVATURE, MESSAGE_ROUTE_SEGMENT_POINT_COUNT);
        routePoints.push(...(index === 1 ? segmentPoints : segmentPoints.slice(1)));
        cumulativeDistancesKm.push(cumulativeDistancesKm[index - 1] + calculateDistanceKm(positions[index - 1], positions[index]));
      }
      const totalDistanceKm = cumulativeDistancesKm.at(-1) || 1;
      const appearDelayMsByPublicKey = new Map(positions.map((position, index) => [position.publicKey, animatesDrawIn ? (cumulativeDistancesKm[index] / totalDistanceKm) * MESSAGE_ROUTE_DRAW_IN_MS : 0]));

      if (!isShortestCopy) {
        const secondaryLine = Leaflet.polyline(routePoints, { color: MESSAGE_ROUTE_SECONDARY_COLOR, weight: 2, opacity: 0.7, interactive: false, className: `mesh-link-flow mesh-link-flow--route-secondary${animatesDrawIn ? ' message-route-late' : ''}` }).addTo(this.routeLayerGroup);
        setAnimationVariables(secondaryLine, 0);
      } else {
        const glow = Leaflet.polyline(routePoints, { color: '#ffffff', weight: 9, opacity: 0.15, interactive: false, className: animatesDrawIn ? 'message-route-late' : '' }).addTo(this.routeLayerGroup);
        const line = Leaflet.polyline(routePoints, { color: MESSAGE_ROUTE_COLOR, weight: 3.2, opacity: 0.95, interactive: false, className: `message-route-line${animatesDrawIn ? ' message-route-line--drawing' : ''}` }).addTo(this.routeLayerGroup);
        const pulse = Leaflet.polyline(routePoints, { color: '#ffffff', weight: 5, opacity: 1, interactive: false, className: 'message-route-pulse' }).addTo(this.routeLayerGroup);
        const routeLengthPx = line.getElement()?.getTotalLength?.() ?? 0;
        for (const layer of [glow, line, pulse]) setAnimationVariables(layer, routeLengthPx);
        const arrivalRipple = Leaflet.circleMarker([companionNode.latitude, companionNode.longitude], { radius: 13, weight: 2.5, color: MESSAGE_ROUTE_COLOR, fill: false, interactive: false, className: 'message-route-arrival' }).addTo(this.routeLayerGroup);
        setAnimationVariables(arrivalRipple, routeLengthPx);
      }

      // The first and the last relay get label space before the relays between them.
      const hopsByLabelPriority = isShortestCopy ? [copy.hops[0], copy.hops.at(-1), ...copy.hops.slice(1, -1)].filter(Boolean) : copy.hops;
      for (const hop of hopsByLabelPriority) {
        if (!hop.relayNode || labelledRelayPublicKeys.has(hop.relayNode.publicKey)) continue;
        labelledRelayPublicKeys.add(hop.relayNode.publicKey);
        const appearDelayMs = appearDelayMsByPublicKey.get(hop.relayNode.publicKey) ?? 0;
        const hopDot = Leaflet.circleMarker([hop.relayNode.latitude, hop.relayNode.longitude], {
          radius: isShortestCopy ? ROUTE_HOP_DOT_RADIUS_PX : ROUTE_HOP_DOT_RADIUS_PX - 1, weight: 2, color: isShortestCopy ? MESSAGE_ROUTE_COLOR : MESSAGE_ROUTE_SECONDARY_COLOR, fillColor: '#1e1b4b', fillOpacity: 1,
          className: animatesDrawIn ? 'message-route-hop' : '',
        }).addTo(this.routeLayerGroup);
        hopDot.getElement()?.style.setProperty('animation-delay', `${appearDelayMs}ms`);
        // Your own nodes already have a permanent label.
        const knownNodeRole = this.networkModel.nodesById.get(hop.relayNode.publicKey)?.role;
        if (knownNodeRole === NODE_ROLE_OWN_REPEATER || knownNodeRole === NODE_ROLE_COMPANION) continue;
        const freeLabelDirection = isShortestCopy ? chooseFreeLabelDirection(hopDot.getLatLng(), hop.relayNode.name, ROUTE_HOP_DOT_RADIUS_PX) : null;
        const hopLabelDirection = freeLabelDirection ?? 'top';
        hopDot.bindTooltip(createTextElement('span', '', hop.relayNode.name), { permanent: freeLabelDirection !== null, direction: hopLabelDirection, offset: buildLabelOffsetForDirection(hopLabelDirection, ROUTE_HOP_DOT_RADIUS_PX), className: `mesh-tooltip mesh-tooltip--node mesh-tooltip--route-hop${animatesDrawIn && isShortestCopy ? ' message-route-hop' : ''}` });
        if (isShortestCopy) hopDot.getTooltip()?.getElement()?.style.setProperty('animation-delay', `${appearDelayMs}ms`);
      }
    });

    if (hasValidPosition(senderNode) && !this.networkModel.nodesById.has(senderNode.publicKey)) {
      const senderDot = Leaflet.circleMarker([senderNode.latitude, senderNode.longitude], { radius: ROUTE_HOP_DOT_RADIUS_PX + 1, weight: 2, color: '#ffffff', fillColor: MESSAGE_ROUTE_COLOR, fillOpacity: 1 }).addTo(this.routeLayerGroup);
      const senderLabelDirection = chooseFreeLabelDirection(senderDot.getLatLng(), senderNode.name, ROUTE_HOP_DOT_RADIUS_PX + 1) ?? 'top';
      senderDot.bindTooltip(createTextElement('span', '', senderNode.name), { permanent: true, direction: senderLabelDirection, offset: buildLabelOffsetForDirection(senderLabelDirection, ROUTE_HOP_DOT_RADIUS_PX + 1), className: 'mesh-tooltip mesh-tooltip--node mesh-tooltip--route-hop' });
    }
  }

  listPositionsOfMessageRoute(resolvedRoute) {
    return [resolvedRoute.senderNode, this.networkModel?.companionNode, ...resolvedRoute.copies.flatMap((copy) => copy.hops.map((hop) => hop.relayNode))].filter(hasValidPosition);
  }

  calculateMapPaddingAroundOverlays() {
    const mapSize = this.leafletMap.getSize();
    const horizontalPadding = Math.min(70, mapSize.x * 0.1);
    const verticalPadding = Math.min(80, mapSize.y * 0.14);
    // The left column covers a part of the map when a list is open.
    return { left: this.isListOpenInLeftColumn() ? LEFT_COLUMN_WIDTH_PX + horizontalPadding * 0.6 : horizontalPadding, right: horizontalPadding, vertical: verticalPadding, mapSize };
  }

  // The map stays where it is when the route is in view and large enough to read.
  isRouteEasyToSeeInCurrentMapView(positions) {
    const padding = this.calculateMapPaddingAroundOverlays();
    const points = positions.map((position) => this.leafletMap.latLngToContainerPoint([position.latitude, position.longitude]));
    const isEachPointInsideVisibleArea = points.every((point) => point.x >= padding.left * 0.6 && point.x <= padding.mapSize.x - padding.right * 0.5 && point.y >= padding.vertical * 0.5 && point.y <= padding.mapSize.y - padding.vertical * 0.5);
    const routeWidthPx = Math.max(...points.map((point) => point.x)) - Math.min(...points.map((point) => point.x));
    const routeHeightPx = Math.max(...points.map((point) => point.y)) - Math.min(...points.map((point) => point.y));
    const isLargeEnough = Math.max(routeWidthPx, routeHeightPx) >= Math.min(padding.mapSize.x, padding.mapSize.y) * MESSAGE_ROUTE_MINIMUM_SHARE_OF_MAP;
    return isEachPointInsideVisibleArea && (isLargeEnough || this.leafletMap.getZoom() >= MESSAGE_ROUTE_MAXIMUM_ZOOM_LEVEL);
  }

  drawEstimatedAdvertRouteOfSelectedNode() {
    const route = this.findEstimatedRouteForSelectedNode();
    if (!route || route.positions.length < 2) return;
    const routePoints = route.positions.map((position) => [position.latitude, position.longitude]);
    Leaflet.polyline(routePoints, { color: '#ffffff', weight: 7, opacity: 0.16, interactive: false }).addTo(this.routeLayerGroup);
    Leaflet.polyline(routePoints, { color: '#f0abfc', weight: 2.5, opacity: 0.95, interactive: false, className: 'mesh-link-flow mesh-link-flow--route' }).addTo(this.routeLayerGroup);
    for (const hop of route.hops) {
      if (!hop.relayNode) continue;
      const hopDot = Leaflet.circleMarker([hop.relayNode.latitude, hop.relayNode.longitude], { radius: 5, weight: 2, color: '#f0abfc', fillColor: '#1e1b4b', fillOpacity: 1, interactive: true }).addTo(this.routeLayerGroup);
      hopDot.bindTooltip(createTextElement('span', '', hop.relayNode.name), { direction: 'top', className: 'mesh-tooltip mesh-tooltip--node' });
    }
  }

  findSelectedNode() {
    if (!this.selectedNodeId) return null;
    if (this.selectedDirectoryNode?.id === this.selectedNodeId) return this.selectedDirectoryNode;
    return this.networkModel?.nodesById.get(this.selectedNodeId) ?? null;
  }

  findEstimatedRouteForSelectedNode() {
    const selectedNode = this.findSelectedNode();
    if (!selectedNode || selectedNode.isDirectoryOnly || !this.networkModel) return null;
    return estimateAdvertRouteToCompanion(this.networkModel, selectedNode, this.nodeDirectory);
  }

  fitMapToLinkedNodes() {
    if (!this.leafletMap || !this.networkModel) return;
    const mapSize = this.leafletMap.getSize();
    if (mapSize.x === 0 || mapSize.y === 0) return;
    const linkedNodeIds = new Set(this.networkModel.links.filter((link) => link.isDrawable).flatMap((link) => [link.fromNodeId, link.toNodeId]));
    let nodesToFit = this.networkModel.nodes.filter((node) => hasValidPosition(node) && (linkedNodeIds.has(node.id) || node.role === NODE_ROLE_COMPANION || node.role === NODE_ROLE_OWN_REPEATER));
    // A radio without a position and without links still shows the contacts that have a position.
    if (nodesToFit.length === 0) nodesToFit = this.networkModel.nodes.filter((node) => hasValidPosition(node) && !node.isDirectoryOnly);
    if (nodesToFit.length === 0) return;
    this.hasFittedMapToNetwork = true;
    if (nodesToFit.length === 1) {
      this.leafletMap.setView([nodesToFit[0].latitude, nodesToFit[0].longitude], SINGLE_NODE_ZOOM_LEVEL, { animate: true });
      return;
    }
    const bounds = Leaflet.latLngBounds(nodesToFit.map((node) => [node.latitude, node.longitude]));
    const horizontalPadding = Math.min(70, mapSize.x * 0.1);
    const verticalPadding = Math.min(80, mapSize.y * 0.14);
    // The left column covers a part of the map when a list is open.
    const leftPadding = this.isListOpenInLeftColumn() ? LEFT_COLUMN_WIDTH_PX + horizontalPadding * 0.6 : horizontalPadding;
    this.leafletMap.flyToBounds(bounds, { paddingTopLeft: [leftPadding, verticalPadding], paddingBottomRight: [horizontalPadding, verticalPadding], maxZoom: 13, duration: 0.9 });
  }

  // ---- Interaction ----

  selectNode(nodeId) {
    if (nodeId === null) {
      this.selectedDirectoryNode = null;
    } else if (this.shownMessageRoute) {
      this.closeShownMessageRoute();
    }
    this.selectedNodeId = nodeId;
  }


  // ---- Message route ----

  resolveMessageRouteToRelayNodes(messageRoute) {
    const companionNode = this.networkModel?.companionNode;
    if (!companionNode || !Array.isArray(messageRoute?.routes) || messageRoute.routes.length === 0) return null;
    const relayCandidates = listRelayCandidates(this.networkModel.nodes, this.nodeDirectory);
    const knownSender = this.networkModel.nodes.find((node) => node.name === messageRoute.senderName && node !== companionNode) ?? this.nodeDirectory.findNodeByName(messageRoute.senderName);
    const senderNode = hasValidPosition(knownSender) ? knownSender : null;
    return {
      senderName: messageRoute.senderName,
      timestampMs: messageRoute.timestampMs,
      heardCopyCount: messageRoute.routes.length,
      senderNode,
      copies: messageRoute.routes.slice(0, MAXIMUM_SHOWN_MESSAGE_COPIES).map((route) => ({ snr: route.snr, hops: resolveHopIdsToRelayNodes(route.hopIds, companionNode, relayCandidates, senderNode?.publicKey) })),
    };
  }

  showMessageRouteOnMap(messageRoute) {
    const resolvedRoute = this.resolveMessageRouteToRelayNodes(messageRoute);
    if (!resolvedRoute) return;
    this.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    this.presentMessageRoute(resolvedRoute, true);
  }

  hideMessageRouteOnMap() {
    if (!this.shownMessageRoute) return;
    this.messageRouteAwaitsMapMove = false;
    this.shownMessageRoute = null;
    window.clearTimeout(this.returnToPreviousMapViewTimer);
    this.returnToPreviousMapViewTimer = window.setTimeout(() => {
      const previousView = this.mapViewBeforeMessageRoute;
      this.mapViewBeforeMessageRoute = null;
      if (previousView && !this.shownMessageRoute) this.leafletMap?.flyTo(previousView.center, previousView.zoom, { duration: 0.7 });
    }, MESSAGE_ROUTE_RETURN_TO_PREVIOUS_VIEW_DELAY_MS);
  }

  presentMessageRoute(resolvedRoute, animatesDrawIn) {
    window.clearTimeout(this.returnToPreviousMapViewTimer);
    window.clearTimeout(this.messageRouteMapMoveTimer);
    this.selectNode(null);
    this.messageRouteDrawInIsPending = animatesDrawIn;
    this.messageRouteAwaitsMapMove = false;
    const routePositions = this.leafletMap ? this.listPositionsOfMessageRoute(resolvedRoute) : [];
    const mapMustMove = routePositions.length >= 2 && !this.isRouteEasyToSeeInCurrentMapView(routePositions);
    if (mapMustMove) {
      // The route is drawn after the map stops, so the animation starts in the final view.
      if (!this.mapViewBeforeMessageRoute) this.mapViewBeforeMessageRoute = { center: this.leafletMap.getCenter(), zoom: this.leafletMap.getZoom() };
      this.messageRouteAwaitsMapMove = true;
      const drawRouteAfterMapMove = () => {
        if (!this.messageRouteAwaitsMapMove || this.shownMessageRoute !== resolvedRoute) return;
        this.messageRouteAwaitsMapMove = false;
        window.clearTimeout(this.messageRouteMapMoveTimer);
        this.drawHighlightedRoute();
      };
      this.leafletMap.once('moveend', drawRouteAfterMapMove);
      this.messageRouteMapMoveTimer = window.setTimeout(drawRouteAfterMapMove, MESSAGE_ROUTE_MAP_MOVE_TIMEOUT_MS);
      const padding = this.calculateMapPaddingAroundOverlays();
      this.leafletMap.flyToBounds(Leaflet.latLngBounds(routePositions.map((position) => [position.latitude, position.longitude])), { paddingTopLeft: [padding.left, padding.vertical], paddingBottomRight: [padding.right, padding.vertical], maxZoom: MESSAGE_ROUTE_MAXIMUM_ZOOM_LEVEL, duration: 0.6 });
    }
    if (this.shownMessageRoute === resolvedRoute) this.drawHighlightedRoute();
    else this.shownMessageRoute = resolvedRoute;
  }

  // The chat hears this event too, and closes the hop list of the message.
  closeShownMessageRoute() {
    window.dispatchEvent(new CustomEvent(HIDE_MESSAGE_ROUTE_EVENT));
  }

  recenterMapOnNetwork() {
    this.userHasMovedMap = false;
    this.fitMapToLinkedNodes();
  }

  toggleNetworkDirectory() {
    this.showsNetworkDirectory = !this.showsNetworkDirectory;
  }

  isListOpenInLeftColumn() {
    return Boolean(this.showsRelayedSenderPanel) || this.showsRepeaterReachPanel || this.showsRadioRangePanel;
  }

  // The left column has room for one list.
  showOnlyListInLeftColumn({ relayedSenders = false, repeaterReach = false, radioRange = false }) {
    this.showsRelayedSenderPanel = relayedSenders;
    this.showsRepeaterReachPanel = repeaterReach;
    this.showsRadioRangePanel = radioRange;
    this.panelErrorText = '';
    if (!this.userHasMovedMap) this.fitMapToLinkedNodes();
  }

  toggleRelayedSenderPanel() {
    this.showOnlyListInLeftColumn({ relayedSenders: !this.showsRelayedSenderPanel });
  }

  toggleRepeaterReachPanel() {
    this.showOnlyListInLeftColumn({ repeaterReach: !this.showsRepeaterReachPanel });
  }

  toggleRadioRangePanel() {
    this.showOnlyListInLeftColumn({ radioRange: !this.showsRadioRangePanel });
  }

  listNeighboursOfOwnRepeater() {
    const model = this.networkModel;
    if (!model?.ownRepeaterNode) return [];
    return model.links
      .filter((link) => (link.kind === LINK_KIND_REPEATER_NEIGHBOUR || link.kind === LINK_KIND_SEEN_IN_ROUTES) && link.toNodeId === model.ownRepeaterNode.id)
      .map((link) => ({ node: model.nodesById.get(link.fromNodeId), link }))
      .filter((neighbour) => neighbour.node);
  }

  async runMeasurementCommand(commandName, parameters = {}) {
    this.panelErrorText = '';
    try {
      await sharedMeshClient.runCommand(commandName, parameters);
    } catch (error) {
      this.panelErrorText = error?.message ?? String(error);
    }
  }

  startReachTestToNeighbour(neighbourNode) {
    this.runMeasurementCommand('testReachOfOwnRepeaterToNeighbour', { neighbourPublicKeyPrefix: neighbourNode.publicKey.slice(0, KEY_PREFIX_LENGTH_IN_COMMAND) });
  }

  showNodeOnMap(node) {
    this.selectNode(node.id);
    if (!hasValidPosition(node)) return;
    this.userHasMovedMap = true;
    this.leafletMap?.flyTo([node.latitude, node.longitude], Math.max(this.leafletMap.getZoom(), SINGLE_NODE_ZOOM_LEVEL), { duration: 0.7 });
  }

  showRelayedSenderOnMap(relayedSender) {
    const node = relayedSender.nodeId ? this.networkModel?.nodesById.get(relayedSender.nodeId) : null;
    if (!node) return;
    this.userHasMovedMap = true;
    this.selectNode(node.id);
    this.leafletMap?.flyTo([node.latitude, node.longitude], Math.max(this.leafletMap.getZoom(), RELAYED_SENDER_FOCUS_ZOOM_LEVEL), { duration: 0.7 });
  }

  requestDirectConversationWithSelectedNode() {
    const selectedNode = this.findSelectedNode();
    if (!selectedNode) return;
    window.dispatchEvent(new CustomEvent(OPEN_DIRECT_CONVERSATION_EVENT, { detail: { publicKeyPrefix: selectedNode.publicKey.slice(0, 12), name: selectedNode.name } }));
  }

  // ---- Rendering ----

  render() {
    const model = this.networkModel;
    const neighbourLinkCount = model?.links.filter((link) => link.kind === LINK_KIND_REPEATER_NEIGHBOUR || link.kind === LINK_KIND_SEEN_IN_ROUTES).length ?? 0;
    const heardNodeCount = model?.nodes.filter((node) => node.contact).length ?? 0;
    const relayedSenders = model?.relayedSenders ?? [];
    return html`
      <div class="panel map-panel">
        <div id="leaflet-map"></div>
        <div class="left-column">
          <div class="map-title">
            <span class="map-title__name">Mesh map</span>
            <span class="map-title__counts">${neighbourLinkCount} repeater ${neighbourLinkCount === 1 ? 'link' : 'links'} · ${heardNodeCount} ${heardNodeCount === 1 ? 'node' : 'nodes'} heard</span>
          </div>
          ${this.showsRelayedSenderPanel ? this.renderRelayedSenderPanel(relayedSenders) : nothing}
          ${this.showsRepeaterReachPanel ? this.renderRepeaterReachPanel() : nothing}
          ${this.showsRadioRangePanel ? this.renderRadioRangePanel() : nothing}
          <div class="left-column__spacer"></div>
          ${this.renderLegend()}
        </div>
        <div class="map-overlay map-overlay--top-right">
          <button class="icon-button" title="Zoom in" @click=${() => this.leafletMap?.zoomIn()}>${renderIcon(mdiPlus)}</button>
          <button class="icon-button" title="Zoom out" @click=${() => this.leafletMap?.zoomOut()}>${renderIcon(mdiMinus)}</button>
          <button class="icon-button" title="Fit the map to your links" @click=${this.recenterMapOnNetwork}>${renderIcon(mdiCrosshairsGps)}</button>
          <button class="icon-button" title="Show all known nodes in the region" aria-pressed=${this.showsNetworkDirectory ? 'true' : 'false'} @click=${this.toggleNetworkDirectory}>${renderIcon(mdiLayersOutline)}</button>
          <button class="icon-button" title="Find the repeaters that hear your radio" aria-pressed=${this.showsRadioRangePanel ? 'true' : 'false'} @click=${this.toggleRadioRangePanel}>${renderIcon(mdiRadar)}</button>
          <button class="icon-button" title="Test how well your repeater reaches its neighbours" aria-pressed=${this.showsRepeaterReachPanel ? 'true' : 'false'} @click=${this.toggleRepeaterReachPanel}>${renderIcon(mdiAccessPointNetwork)}</button>
          <button class="icon-button icon-button--with-badge" title="Show who was heard through your repeater" aria-pressed=${this.showsRelayedSenderPanel ? 'true' : 'false'} @click=${this.toggleRelayedSenderPanel}>
            ${renderIcon(mdiAccountMultipleOutline)}${relayedSenders.length > 0 ? html`<span class="icon-button__badge">${relayedSenders.length > 99 ? '99+' : relayedSenders.length}</span>` : nothing}
          </button>
        </div>
        ${this.shownMessageRoute ? this.renderMessageRouteBar() : this.renderNodeInspector()}
        ${model?.companionNode && !hasValidPosition(model.companionNode) ? html`<button class="position-hint" @click=${() => window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_EVENT))}>The radio has no position. Set where it is to see it on the map.</button>` : nothing}
      </div>
    `;
  }

  renderRelayedSenderPanel(relayedSenders) {
    const repeaterName = this.networkModel?.ownRepeaterNode?.name ?? 'your repeater';
    return html`
      <div class="relayed-senders">
        <div class="relayed-senders__heading">Heard through your repeater</div>
        ${relayedSenders.length === 0 ? html`<p class="relayed-senders__empty">No one yet.</p>` : nothing}
        <div class="relayed-senders__list">
          ${relayedSenders.map((relayedSender) => this.renderRelayedSenderRow(relayedSender))}
        </div>
      </div>
    `;
  }

  renderRelayedSenderRow(relayedSender) {
    const details = [formatElapsedTimeSince(relayedSender.lastHeardMs)];
    if (Number.isFinite(relayedSender.fewestHops)) details.push(`${relayedSender.fewestHops} ${relayedSender.fewestHops === 1 ? 'hop' : 'hops'}`);
    details.push(`${relayedSender.messageCount} ${relayedSender.messageCount === 1 ? 'message' : 'messages'}`);
    return html`
      <button class="relayed-sender" ?disabled=${!relayedSender.nodeId} style="--name-hue:${calculateNameHue(relayedSender.name)}"
        title=${relayedSender.nodeId ? 'Show on the map' : 'No position is known for this sender'} @click=${() => this.showRelayedSenderOnMap(relayedSender)}>
        <span class="relayed-sender__avatar">${buildInitials(relayedSender.name)}</span>
        <span class="relayed-sender__text">
          <span class="relayed-sender__name">${relayedSender.name}</span>
          <span class="relayed-sender__detail">${details.join(' \u00b7 ')}</span>
        </span>
        ${relayedSender.nodeId ? html`<span class="relayed-sender__pin">${renderIcon(mdiMapMarkerOutline, 16)}</span>` : nothing}
      </button>
    `;
  }

  renderRepeaterReachPanel() {
    const neighbours = this.listNeighboursOfOwnRepeater();
    const ownRepeaterNode = this.networkModel?.ownRepeaterNode;
    const reachTest = sharedMeshClient.repeaterReachTest;
    const monitor = sharedMeshClient.repeaterMonitor?.repeaterPublicKey === ownRepeaterNode?.publicKey ? sharedMeshClient.repeaterMonitor : null;
    const canSearchForNeighbours = Boolean(monitor?.hasLogin) && monitor.hasAdminRights !== false;
    const searchTitle = monitor?.isSearchingForNeighbours ? 'Your repeater looks for its neighbours' : monitor?.neighbourSearchProblem ? `The search failed: ${monitor.neighbourSearchProblem}` : 'Ask your repeater to find its neighbours';
    const hintText = !ownRepeaterNode ? 'Choose your repeater in the settings.' : neighbours.length === 0 ? 'No neighbour is known yet.' : `A test sends ${reachTest?.traceCountPerTest ?? 3} packets through your repeater.`;
    return html`
      <div class="measurement-panel">
        <div class="measurement-panel__heading">
          <span>Reach of your repeater</span>
          ${canSearchForNeighbours ? html`<button class="measurement-panel__action${monitor.isSearchingForNeighbours ? ' measurement-panel__action--busy' : ''}${monitor.neighbourSearchProblem ? ' measurement-panel__action--failed' : ''}" ?disabled=${monitor.isSearchingForNeighbours || !sharedMeshClient.connection.isConnected}
            title=${searchTitle} @click=${() => this.runMeasurementCommand('searchForNeighboursOfOwnRepeater')}>${renderIcon(mdiRadar, 15)}</button>` : nothing}
        </div>
        <p class="measurement-panel__hint">${hintText}</p>
        ${this.panelErrorText ? html`<p class="measurement-panel__hint measurement-panel__hint--error">${this.panelErrorText}</p>` : nothing}
        <div class="measurement-panel__list">
          ${neighbours.map((neighbour) => this.renderRepeaterReachRow(neighbour, ownRepeaterNode, reachTest))}
        </div>
      </div>
    `;
  }

  renderRepeaterReachRow({ node, link }, ownRepeaterNode, reachTest) {
    const reachResult = findReachResultForNeighbour(reachTest, ownRepeaterNode.publicKey, node.publicKey);
    const runningTest = findRunningReachTestForNeighbour(reachTest, ownRepeaterNode.publicKey, node.publicKey);
    const returnedPercentage = calculateReturnedPercentageOfReachResult(reachResult);
    const lines = describeReachResultInLines({
      reachResult, runningTest, traceCountPerTest: reachTest?.traceCountPerTest, spreadingFactor: sharedMeshClient.companion?.spreadingFactor,
      textWithoutResult: Number.isFinite(link.snr) ? `Your repeater hears it at ${formatSnr(link.snr)}` : 'Seen relaying to your repeater',
    });
    return html`
      <div class="measurement-row" style="--measurement-color:${findHealthColor(returnedPercentage)}">
        <button class="measurement-row__main" title="Show on the map" @click=${() => this.showNodeOnMap(node)}>
          <span class="measurement-row__score">${Number.isFinite(returnedPercentage) ? html`${returnedPercentage}<small>%</small>` : '?'}</span>
          <span class="measurement-row__text">
            <span class="measurement-row__name">${node.name}</span>
            ${lines.map((line) => html`<span class="measurement-row__detail">${line}</span>`)}
          </span>
        </button>
        <button class="measurement-row__action${runningTest ? ' measurement-row__action--running' : ''}" title="Test the reach to ${node.name}" ?disabled=${Boolean(reachTest?.runningTest) || !sharedMeshClient.connection.isConnected}
          @click=${() => this.startReachTestToNeighbour(node)}>${renderIcon(runningTest ? mdiAccessPointNetwork : mdiPlay, 15)}</button>
      </div>
    `;
  }

  renderRadioRangePanel() {
    const rangeSearch = sharedMeshClient.radioRangeSearch;
    const resultOfLastSearch = rangeSearch?.resultOfLastSearch;
    const hintText = rangeSearch?.isSearching ? 'Listening for answers…'
      : resultOfLastSearch ? `${resultOfLastSearch.nodes.length} answered · ${formatElapsedTimeSince(resultOfLastSearch.searchedAtMs)}`
        : 'A search sends two small packets to the nodes in range.';
    return html`
      <div class="measurement-panel">
        <div class="measurement-panel__heading">
          <span>In range of your radio</span>
          <button class="measurement-panel__action${rangeSearch?.isSearching ? ' measurement-panel__action--busy' : ''}" ?disabled=${Boolean(rangeSearch?.isSearching) || !sharedMeshClient.connection.isConnected}
            title="Find the repeaters that hear your radio" @click=${() => this.runMeasurementCommand('searchForNodesInDirectRangeOfRadio')}>${renderIcon(mdiRadar, 15)}</button>
        </div>
        <p class="measurement-panel__hint">${hintText}</p>
        ${rangeSearch?.problem || this.panelErrorText ? html`<p class="measurement-panel__hint measurement-panel__hint--error">${rangeSearch?.problem || this.panelErrorText}</p>` : nothing}
        <div class="measurement-panel__list">
          ${(resultOfLastSearch?.nodes ?? []).map((nodeInRange) => this.renderRadioRangeRow(nodeInRange))}
        </div>
      </div>
    `;
  }

  // The percentage is the signal margin of the radio at the node. It tells how well the node hears the radio.
  renderRadioRangeRow(nodeInRange) {
    const node = this.networkModel?.nodes.find((candidate) => candidate.publicKey === nodeInRange.publicKey) ?? null;
    const name = node?.name ?? this.nodeDirectory.findNodeByPublicKeyPrefix(nodeInRange.publicKey)?.name ?? nodeInRange.publicKey.slice(0, KEY_CHARACTERS_IN_PLACEHOLDER_NAME).toUpperCase();
    const heardPercentage = calculateSignalHealthPercentage(nodeInRange.snrOfRadioAtNodeDb, sharedMeshClient.companion?.spreadingFactor);
    return html`
      <div class="measurement-row" style="--measurement-color:${findHealthColor(heardPercentage)}">
        <button class="measurement-row__main" ?disabled=${!node} title=${node && hasValidPosition(node) ? 'Show on the map' : 'No position is known for this node'} @click=${() => this.showNodeOnMap(node)}>
          <span class="measurement-row__score">${Number.isFinite(heardPercentage) ? html`${heardPercentage}<small>%</small>` : '?'}</span>
          <span class="measurement-row__text">
            <span class="measurement-row__name">${name}</span>
            <span class="measurement-row__detail">Hears you at ${formatSnr(nodeInRange.snrOfRadioAtNodeDb)}</span>
            <span class="measurement-row__detail">You hear it at ${formatSnr(nodeInRange.snrOfNodeAtRadioDb)}</span>
          </span>
        </button>
      </div>
    `;
  }

  renderLegend() {
    return html`
      <div class="legend">
        <div class="legend__heading">Signal (SNR)</div>
        ${SIGNAL_QUALITY_LEVELS.map((level) => html`
          <div class="legend__row"><span class="legend__swatch" style="--swatch-color:${level.color}"></span><span>${level.label}</span><span class="legend__range">${level.rangeLabel}</span></div>
        `)}
        <div class="legend__row"><span class="legend__swatch" style="--swatch-color:${SEEN_IN_ROUTES_LINK_COLOR}"></span><span>Seen relaying</span><span class="legend__range">no SNR</span></div>
        <div class="legend__row"><span class="legend__swatch legend__swatch--dashed" style="--swatch-color:${HEARD_NODE_COLOR}"></span><span>Heard</span><span class="legend__range">no SNR</span></div>
      </div>
    `;
  }

  renderMessageRouteBar() {
    const { senderName, timestampMs, copies, heardCopyCount } = this.shownMessageRoute;
    const shortestHopCount = copies[0]?.hops.length ?? 0;
    const facts = [shortestHopCount === 0 ? 'heard directly' : `${shortestHopCount} ${shortestHopCount === 1 ? 'hop' : 'hops'}`];
    if (heardCopyCount > 1) facts.push(`${heardCopyCount} copies heard`);
    if (Number.isFinite(copies[0]?.snr)) facts.push(`SNR ${formatSnr(copies[0].snr)}`);
    facts.push(formatElapsedTimeSince(timestampMs));
    return html`
      <aside class="route-bar">
        <span class="route-bar__dot"></span>
        <div class="route-bar__text">
          <div class="route-bar__title">Route from ${senderName}</div>
          <div class="route-bar__facts">${facts.join(' \u00b7 ')}</div>
        </div>
        <button class="icon-button" title="Hide the route" @click=${this.closeShownMessageRoute}>${renderIcon(mdiClose, 16)}</button>
      </aside>
    `;
  }

  renderNodeInspector() {
    const node = this.findSelectedNode();
    if (!node) return nothing;
    const companionNode = this.networkModel?.companionNode;
    const distanceKm = companionNode && hasValidPosition(companionNode) && hasValidPosition(node) && node !== companionNode ? calculateDistanceKm(companionNode, node) : Number.NaN;
    const route = this.findEstimatedRouteForSelectedNode();
    const contact = node.contact;
    const canReceiveDirectMessage = node.role !== NODE_ROLE_COMPANION && node.type === NODE_TYPE_CLIENT && !node.isDirectoryOnly;
    const facts = [];
    facts.push(['Type', NODE_TYPE_LABELS[node.type] ?? 'Node']);
    if (Number.isFinite(distanceKm)) facts.push(['Distance from home', formatDistance(distanceKm)]);
    if (Number.isFinite(node.snrAtOwnRepeater)) facts.push(['SNR at your repeater', formatSnr(node.snrAtOwnRepeater)]);
    if (Number.isFinite(node.lastHeardByOwnRepeaterMs)) facts.push(['Heard by your repeater', formatElapsedTimeSince(node.lastHeardByOwnRepeaterMs)]);
    const reachResult = findReachResultForNeighbour(sharedMeshClient.repeaterReachTest, this.networkModel?.ownRepeaterNode?.publicKey, node.publicKey);
    if (Number.isFinite(reachResult?.snrAtNeighbourDb)) facts.push(['Hears your repeater at', `${formatSnr(reachResult.snrAtNeighbourDb)}, ${reachResult.returnedCount} of ${reachResult.sentCount} test packets`]);
    if (Number.isFinite(node.snrOfRadioAtNodeDb)) facts.push(['Hears your radio at', `${formatSnr(node.snrOfRadioAtNodeDb)}, ${formatElapsedTimeSince(node.answeredRangeSearchAtMs)}`]);
    if (Number.isFinite(node.snrOfNodeAtRadioDb)) facts.push(['Your radio hears it at', formatSnr(node.snrOfNodeAtRadioDb)]);
    if (contact) facts.push(['Hops to companion', contact.advertPathLength === null ? (contact.outPathLength >= 0 ? String(contact.outPathLength) : 'unknown') : contact.advertPathLength === 0 ? 'direct' : String(contact.advertPathLength)]);
    if (Number.isFinite(node.lastAdvertMs)) facts.push(['Last advert', formatElapsedTimeSince(node.lastAdvertMs)]);
    if (contact) facts.push(['Contact', contact.isSavedOnCompanion ? 'saved on companion' : 'discovered only']);
    if (node.positionIsSetOnDashboard) facts.push(['Position', 'set in this app only']);
    else if (node.positionIsFromDirectory || node.isDirectoryOnly) facts.push(['Position', 'from the public MeshCore map']);
    if (Number.isFinite(node.packetsRelayedToOwnRepeater)) facts.push(['Relayed to your repeater', `${node.packetsRelayedToOwnRepeater} ${node.packetsRelayedToOwnRepeater === 1 ? 'packet' : 'packets'}, last ${formatElapsedTimeSince(node.lastRelayedToOwnRepeaterMs)}`]);
    if (node.relayedSender) facts.push(['Heard through your repeater', `${formatElapsedTimeSince(node.relayedSender.lastHeardMs)}, ${node.relayedSender.messageCount} ${node.relayedSender.messageCount === 1 ? 'message' : 'messages'}`]);
    facts.push(['Key', node.publicKey.slice(0, 12)]);
    return html`
      <aside class="inspector">
        <header class="inspector__header">
          <div>
            <div class="inspector__role">${node.isDirectoryOnly ? 'Known node, not heard by you' : ROLE_LABELS[node.role] ?? 'Node'}</div>
            <div class="inspector__name">${node.name}</div>
          </div>
          <button class="icon-button" title="Close" @click=${() => this.selectNode(null)}>${renderIcon(mdiClose, 18)}</button>
        </header>
        <dl class="inspector__facts">
          ${facts.map(([label, value]) => html`<div class="inspector__fact"><dt>${label}</dt><dd>${value}</dd></div>`)}
        </dl>
        ${route ? html`
          <div class="inspector__route">
            <div class="inspector__route-heading">Estimated advert route</div>
            <div class="inspector__route-hops">
              <span class="route-hop route-hop--end">${node.name}</span>
              ${route.hops.map((hop) => html`<span class="route-hop__arrow">›</span><span class="route-hop${hop.relayNode ? '' : ' route-hop--unknown'}">${hop.relayNode?.name ?? hop.hopHash.toUpperCase()}</span>`)}
              <span class="route-hop__arrow">›</span><span class="route-hop route-hop--end">${companionNode?.name ?? 'Companion'}</span>
            </div>
          </div>` : nothing}
        ${canReceiveDirectMessage ? html`<button class="inspector__action" @click=${this.requestDirectConversationWithSelectedNode}>${renderIcon(mdiMessageTextOutline, 18)}<span>Send a direct message</span></button>` : nothing}
      </aside>
    `;
  }

  static styles = [
    dashboardSharedStyles,
    unsafeCSS(leafletStyles),
    css`
      :host {
        display: block;
        height: 100%;
        min-height: 420px;
      }
      .map-panel {
        position: relative;
        height: 100%;
        min-height: inherit;
        isolation: isolate;
      }
      #leaflet-map {
        position: absolute;
        inset: 0;
        background: var(--mesh-surface-sunken);
        z-index: 0;
        font-family: inherit;
      }
      :host([dark]) #leaflet-map {
        background: #0b0f17;
      }
      .leaflet-container {
        font-family: inherit;
      }
      .leaflet-control-attribution {
        background: color-mix(in srgb, var(--mesh-surface) 75%, transparent) !important;
        color: var(--mesh-text-muted) !important;
        border-radius: 8px 0 0 0;
        font-size: 10px;
        backdrop-filter: blur(6px);
      }
      .leaflet-control-attribution a {
        color: inherit !important;
      }
      .map-overlay {
        position: absolute;
        z-index: 500;
        display: flex;
        gap: 8px;
        pointer-events: none;
      }
      .map-overlay > * {
        pointer-events: auto;
      }
      .left-column {
        position: absolute;
        z-index: 500;
        top: 14px;
        left: 14px;
        bottom: 14px;
        width: min(${LEFT_COLUMN_WIDTH_PX}px, calc(100% - 78px));
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 10px;
        pointer-events: none;
      }
      .left-column > * { pointer-events: auto; }
      .left-column .left-column__spacer { flex: 1; min-height: 0; pointer-events: none; }
      .map-overlay--top-right { top: 14px; right: 14px; flex-direction: column; }
      .map-overlay .icon-button {
        backdrop-filter: blur(10px);
        box-shadow: var(--mesh-shadow);
      }
      .map-title, .legend, .inspector, .relayed-senders, .measurement-panel {
        background: color-mix(in srgb, var(--mesh-surface) 80%, transparent);
        border: 1px solid var(--mesh-border);
        backdrop-filter: blur(14px) saturate(1.3);
        -webkit-backdrop-filter: blur(14px) saturate(1.3);
        box-shadow: var(--mesh-shadow);
      }
      .map-title {
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding: 10px 14px;
        border-radius: var(--mesh-radius-medium);
      }
      .map-title__name {
        font-size: 15px;
        font-weight: 650;
        letter-spacing: 0.01em;
      }
      .map-title__counts {
        font-size: 12px;
        color: var(--mesh-text-muted);
      }
      .icon-button--with-badge { position: relative; }
      .icon-button__badge {
        position: absolute;
        top: -5px;
        right: -5px;
        min-width: 17px;
        height: 17px;
        padding: 0 4px;
        border-radius: 9px;
        background: #f472b6;
        color: #3b0a24;
        font-size: 10.5px;
        font-weight: 750;
        display: grid;
        place-items: center;
      }
      .relayed-senders {
        width: 100%;
        min-height: 0;
        flex: 0 1 auto;
        display: flex;
        flex-direction: column;
        padding: 10px 8px 8px;
        border-radius: var(--mesh-radius-medium);
        animation: relayed-senders-in 0.3s var(--mesh-ease-out) both;
      }
      @keyframes relayed-senders-in {
        from { opacity: 0; transform: translateX(-10px); }
      }
      .relayed-senders__heading {
        padding: 0 6px 6px;
        font-size: 10.5px;
        font-weight: 650;
        text-transform: uppercase;
        letter-spacing: 0.08em;
        color: #f472b6;
      }
      .relayed-senders__empty {
        margin: 0;
        padding: 0 6px 4px;
        font-size: 11.5px;
        line-height: 1.45;
        color: var(--mesh-text-muted);
      }
      .relayed-senders__list {
        min-height: 0;
        overflow-y: auto;
        display: grid;
        gap: 2px;
        scrollbar-width: thin;
        scrollbar-color: var(--mesh-border) transparent;
      }
      .relayed-sender {
        display: flex;
        align-items: center;
        gap: 8px;
        width: 100%;
        padding: 5px 6px;
        border: 1px solid transparent;
        border-radius: 10px;
        background: transparent;
        text-align: left;
        cursor: pointer;
        transition: background 0.18s, border-color 0.18s;
      }
      .relayed-sender:hover:not(:disabled) { background: var(--mesh-surface-raised); border-color: var(--mesh-border); }
      .relayed-sender:disabled { cursor: default; }
      .relayed-sender__avatar {
        flex: none;
        width: 26px;
        height: 26px;
        border-radius: 50%;
        display: grid;
        place-items: center;
        font-size: 10px;
        font-weight: 700;
        color: #fff;
        background: linear-gradient(135deg, hsl(var(--name-hue) 70% 48%), hsl(calc(var(--name-hue) + 40) 70% 38%));
      }
      .relayed-sender__text { min-width: 0; flex: 1; display: grid; }
      .relayed-sender__name { font-size: 12.5px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .relayed-sender__detail { font-size: 10.5px; color: var(--mesh-text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .relayed-sender__pin { color: #f472b6; display: grid; }
      .measurement-panel {
        width: 100%;
        min-height: 0;
        flex: 0 1 auto;
        display: flex;
        flex-direction: column;
        padding: 8px 8px 8px;
        border-radius: var(--mesh-radius-medium);
        animation: relayed-senders-in 0.3s var(--mesh-ease-out) both;
      }
      .measurement-panel__heading {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-height: 26px;
        padding: 0 2px 4px 6px;
        font-size: 10.5px;
        font-weight: 650;
        text-transform: uppercase;
        letter-spacing: 0.08em;
        color: var(--mesh-accent-text);
      }
      .measurement-panel__action, .measurement-row__action {
        flex: none;
        width: 26px;
        height: 26px;
        display: grid;
        place-items: center;
        border: none;
        border-radius: 8px;
        background: color-mix(in srgb, var(--mesh-accent) 14%, transparent);
        color: var(--mesh-accent-text);
        cursor: pointer;
        transition: background 0.18s, transform 0.18s var(--mesh-ease-out);
      }
      .measurement-panel__action:hover:not(:disabled), .measurement-row__action:hover:not(:disabled) { background: color-mix(in srgb, var(--mesh-accent) 28%, transparent); transform: scale(1.08); }
      .measurement-panel__action:disabled, .measurement-row__action:disabled { cursor: default; opacity: 0.45; }
      .measurement-panel__action--failed { background: color-mix(in srgb, var(--mesh-danger) 18%, transparent); color: var(--mesh-danger); }
      .measurement-panel__action--busy { opacity: 1 !important; }
      .measurement-panel__action--busy .icon { animation: measurement-search-spin 1.6s linear infinite; }
      @keyframes measurement-search-spin { to { transform: rotate(360deg); } }
      .measurement-panel__hint {
        margin: 0;
        padding: 0 6px 4px;
        font-size: 11.5px;
        line-height: 1.45;
        color: var(--mesh-text-muted);
      }
      .measurement-panel__hint--error { color: var(--mesh-danger); }
      .measurement-panel__list {
        min-height: 0;
        overflow-y: auto;
        display: grid;
        gap: 2px;
        scrollbar-width: thin;
        scrollbar-color: var(--mesh-border) transparent;
      }
      .measurement-row { display: flex; align-items: center; gap: 4px; }
      .measurement-row__main {
        flex: 1;
        min-width: 0;
        display: flex;
        align-items: flex-start;
        gap: 8px;
        padding: 5px 6px;
        border: 1px solid transparent;
        border-radius: 10px;
        background: transparent;
        text-align: left;
        cursor: pointer;
        transition: background 0.18s, border-color 0.18s;
      }
      .measurement-row__main:hover:not(:disabled) { background: var(--mesh-surface-raised); border-color: var(--mesh-border); }
      .measurement-row__main:disabled { cursor: default; }
      .measurement-row__score {
        flex: none;
        width: 36px;
        height: 26px;
        border-radius: 8px;
        display: grid;
        grid-auto-flow: column;
        place-content: center;
        align-items: baseline;
        font-size: 11.5px;
        font-weight: 750;
        font-variant-numeric: tabular-nums;
        color: var(--measurement-color);
        background: color-mix(in srgb, var(--measurement-color) 16%, transparent);
        border: 1px solid color-mix(in srgb, var(--measurement-color) 45%, transparent);
      }
      .measurement-row__score small { font-size: 8.5px; font-weight: 650; margin-left: 1px; }
      .measurement-row__text { min-width: 0; flex: 1; display: grid; }
      .measurement-row__name { font-size: 12.5px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .measurement-row__detail { font-size: 10.5px; line-height: 1.4; color: var(--mesh-text-muted); }
      .measurement-row__action--running { opacity: 1 !important; color: #f472b6; animation: measurement-test-pulse 1s ease-in-out infinite alternate; }
      @keyframes measurement-test-pulse { to { transform: scale(1.18); } }
      .legend {
        padding: 10px 12px;
        border-radius: var(--mesh-radius-medium);
        font-size: 11.5px;
        display: grid;
        gap: 5px;
        min-width: 172px;
      }
      .legend__heading {
        font-size: 10.5px;
        font-weight: 650;
        text-transform: uppercase;
        letter-spacing: 0.09em;
        color: var(--mesh-text-muted);
        margin-bottom: 2px;
      }
      .legend__row {
        display: grid;
        grid-template-columns: 26px 1fr auto;
        align-items: center;
        gap: 8px;
      }
      .legend__swatch {
        height: 4px;
        border-radius: 4px;
        background: var(--swatch-color);
        box-shadow: 0 0 8px var(--swatch-color);
      }
      .legend__swatch--dashed {
        background: repeating-linear-gradient(90deg, var(--swatch-color) 0 5px, transparent 5px 9px);
        box-shadow: none;
      }
      .legend__range {
        color: var(--mesh-text-muted);
        font-variant-numeric: tabular-nums;
      }
      .inspector {
        position: absolute;
        z-index: 600;
        right: 14px;
        bottom: 26px;
        width: min(320px, calc(100% - 28px));
        max-height: calc(100% - 100px);
        overflow: auto;
        padding: 14px;
        border-radius: var(--mesh-radius-large);
        animation: inspector-rise 0.32s var(--mesh-ease-out) both;
      }
      @keyframes inspector-rise {
        from { opacity: 0; transform: translateY(14px) scale(0.98); }
        to { opacity: 1; transform: none; }
      }
      .inspector__header {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 10px;
      }
      .inspector__role {
        font-size: 10.5px;
        font-weight: 650;
        text-transform: uppercase;
        letter-spacing: 0.09em;
        color: var(--mesh-accent-text);
      }
      .inspector__name {
        font-size: 17px;
        font-weight: 650;
        line-height: 1.25;
        margin-top: 2px;
        overflow-wrap: anywhere;
      }
      .position-hint {
        position: absolute;
        z-index: 550;
        left: 50%;
        top: 14px;
        transform: translateX(-50%);
        max-width: calc(100% - 180px);
        padding: 8px 14px;
        border-radius: 999px;
        border: 1px solid color-mix(in srgb, var(--mesh-warning) 60%, transparent);
        background: color-mix(in srgb, var(--mesh-surface) 86%, transparent);
        backdrop-filter: blur(12px);
        color: var(--mesh-text);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
      }
      .route-bar {
        position: absolute;
        z-index: 600;
        right: 14px;
        bottom: 26px;
        max-width: min(360px, calc(100% - 28px));
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 8px 8px 12px;
        border-radius: var(--mesh-radius-medium);
        background: color-mix(in srgb, var(--mesh-surface) 82%, transparent);
        border: 1px solid color-mix(in srgb, #f0abfc 55%, transparent);
        backdrop-filter: blur(14px) saturate(1.3);
        -webkit-backdrop-filter: blur(14px) saturate(1.3);
        box-shadow: var(--mesh-shadow);
        animation: inspector-rise 0.28s var(--mesh-ease-out) both;
      }
      .route-bar__dot {
        flex: none;
        width: 10px;
        height: 10px;
        border-radius: 50%;
        background: #f0abfc;
        animation: route-bar-dot 1.9s ease-out infinite;
      }
      @keyframes route-bar-dot {
        0% { box-shadow: 0 0 0 0 color-mix(in srgb, #f0abfc 70%, transparent); }
        70%, 100% { box-shadow: 0 0 0 9px transparent; }
      }
      .route-bar__text { min-width: 0; }
      .route-bar__title { font-size: 13px; font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .route-bar__facts { font-size: 11.5px; color: var(--mesh-text-muted); font-variant-numeric: tabular-nums; }
      .route-bar .icon-button { width: 30px; height: 30px; border-radius: 10px; }
      :host([route-active]) .mesh-link-base,
      :host([route-active]) .mesh-link-glow,
      :host([route-active]) .mesh-link-flow:not(.mesh-link-flow--route-secondary) {
        opacity: 0.16;
      }
      .mesh-link-base, .mesh-link-glow, .mesh-link-flow, .node-marker, .mesh-tooltip {
        transition: opacity 0.35s ease;
      }
      :host([route-active]) .node-marker--neighbour,
      :host([route-active]) .node-marker--heard,
      :host([route-active]) .node-marker--relayed-client {
        opacity: 0.4;
      }
      :host([route-active]) .mesh-tooltip--node:not(.mesh-tooltip--own):not(.mesh-tooltip--route-hop) {
        opacity: 0 !important;
      }
      .inspector__facts {
        margin: 12px 0 0;
        display: grid;
        gap: 6px;
      }
      .inspector__fact {
        display: flex;
        justify-content: space-between;
        gap: 12px;
        font-size: 12.5px;
      }
      .inspector__fact dt {
        color: var(--mesh-text-muted);
      }
      .inspector__fact dd {
        margin: 0;
        font-weight: 550;
        text-align: right;
        font-variant-numeric: tabular-nums;
      }
      .inspector__route {
        margin-top: 12px;
        padding-top: 10px;
        border-top: 1px solid var(--mesh-border);
      }
      .inspector__route-heading {
        font-size: 10.5px;
        font-weight: 650;
        text-transform: uppercase;
        letter-spacing: 0.09em;
        color: var(--mesh-text-muted);
        margin-bottom: 6px;
      }
      .inspector__route-hops {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px;
        font-size: 11.5px;
      }
      .route-hop {
        padding: 3px 7px;
        border-radius: 999px;
        background: color-mix(in srgb, #f0abfc 16%, transparent);
        border: 1px solid color-mix(in srgb, #f0abfc 40%, transparent);
      }
      .route-hop--end {
        background: var(--mesh-surface-raised);
        border-color: var(--mesh-border);
      }
      .route-hop--unknown {
        font-family: ui-monospace, monospace;
        opacity: 0.7;
      }
      .route-hop__arrow {
        color: var(--mesh-text-muted);
      }
      .inspector__action {
        margin-top: 14px;
        width: 100%;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        padding: 10px 12px;
        border-radius: 12px;
        border: none;
        background: linear-gradient(135deg, var(--mesh-accent), var(--mesh-accent-secondary));
        color: var(--mesh-on-accent);
        font-weight: 650;
        cursor: pointer;
        transition: transform 0.18s var(--mesh-ease-out), filter 0.18s;
      }
      .inspector__action:hover { filter: brightness(1.08); transform: translateY(-1px); }

      /* Links */
      .mesh-link-flow {
        stroke-linecap: round;
        animation: mesh-link-flow 1.6s linear infinite;
      }
      .mesh-link-flow--primary { stroke-dasharray: 2 14; }
      .mesh-link-flow--secondary { stroke-dasharray: 1 12; animation-duration: 2.6s; }
      .mesh-link-flow--route { stroke-dasharray: 8 10; animation-duration: 0.9s; filter: drop-shadow(0 0 4px #f0abfc); }
      .message-route-line {
        stroke-linecap: round;
        filter: drop-shadow(0 0 5px #f0abfc);
      }
      .message-route-line--drawing {
        stroke-dasharray: var(--route-length);
        stroke-dashoffset: var(--route-length);
        animation: message-route-draw var(--route-draw-ms) cubic-bezier(0.4, 0, 0.2, 1) forwards;
      }
      @keyframes message-route-draw {
        to { stroke-dashoffset: 0; }
      }
      .message-route-pulse {
        stroke-linecap: round;
        stroke-dasharray: 20px var(--route-length);
        stroke-dashoffset: 20px;
        animation: message-route-pulse 1.9s linear infinite both;
        animation-delay: var(--route-pulse-delay);
        filter: drop-shadow(0 0 5px #ffffff) drop-shadow(0 0 10px #f0abfc);
      }
      @keyframes message-route-pulse {
        from { stroke-dashoffset: 20px; }
        to { stroke-dashoffset: calc(-1 * var(--route-length)); }
      }
      .message-route-arrival {
        transform-box: fill-box;
        transform-origin: center;
        opacity: 0;
        animation: message-route-arrival 1.9s ease-out infinite;
        animation-delay: calc(var(--route-pulse-delay) + 1650ms);
      }
      @keyframes message-route-arrival {
        0% { transform: scale(0.5); opacity: 0.95; }
        60%, 100% { transform: scale(2.6); opacity: 0; }
      }
      .message-route-hop {
        animation: message-route-hop-in 0.45s var(--mesh-ease-out) both;
      }
      @keyframes message-route-hop-in {
        from { opacity: 0; }
      }
      .message-route-late {
        animation-name: message-route-hop-in, mesh-link-flow;
        animation-duration: 0.6s, 1.5s;
        animation-delay: var(--route-draw-ms), 0s;
        animation-timing-function: ease-out, linear;
        animation-iteration-count: 1, infinite;
        animation-fill-mode: both, none;
      }
      .mesh-link-flow--route-secondary { stroke-dasharray: 3 9; animation-duration: 1.5s; filter: none; }
      .mesh-link-glow { filter: blur(3px); }
      .mesh-link-hover-target { cursor: pointer; }
      @keyframes mesh-link-flow {
        to { stroke-dashoffset: -32; }
      }
      :host([first-paint]) .mesh-link-base, :host([first-paint]) .mesh-link-flow, :host([first-paint]) .mesh-link-glow {
        animation-name: mesh-link-appear, mesh-link-flow;
        animation-duration: 1.1s, 1.6s;
        animation-timing-function: ease-out, linear;
        animation-iteration-count: 1, infinite;
        animation-fill-mode: both, none;
      }
      @keyframes mesh-link-appear {
        from { opacity: 0; }
      }

      /* Markers */
      .node-marker-anchor {
        background: none;
        border: none;
      }
      .node-marker {
        position: relative;
        width: var(--marker-size);
        height: var(--marker-size);
        display: grid;
        place-items: center;
        cursor: pointer;
        transform: scale(var(--map-zoom-scale, 1));
      }
      .node-marker__body {
        position: relative;
        width: 100%;
        height: 100%;
        display: grid;
        place-items: center;
        border-radius: 50%;
        color: var(--marker-color);
        background: radial-gradient(circle at 30% 25%, color-mix(in srgb, var(--marker-color) 30%, #0f172a), #0b1220 75%);
        border: 2px solid var(--marker-color);
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--marker-color) 18%, transparent), 0 4px 10px -4px rgba(0, 0, 0, 0.7), 0 0 12px -2px color-mix(in srgb, var(--marker-color) 70%, transparent);
        transition: transform 0.22s var(--mesh-ease-out), box-shadow 0.22s;
      }
      .node-marker:hover .node-marker__body {
        transform: scale(1.14);
      }
      .node-marker--heard .node-marker__body {
        border-width: 1.5px;
        box-shadow: 0 4px 10px -4px rgba(0, 0, 0, 0.7);
      }
      .node-marker--stale .node-marker__body {
        opacity: 0.55;
        filter: saturate(0.4);
      }
      :host([first-paint]) .node-marker__body {
        animation: node-marker-pop 0.55s var(--mesh-ease-out) both;
        animation-delay: var(--marker-delay);
      }
      @keyframes node-marker-pop {
        0% { transform: scale(0); opacity: 0; }
        70% { transform: scale(1.18); opacity: 1; }
        100% { transform: scale(1); }
      }
      .node-marker__pulse {
        position: absolute;
        inset: 0;
        border-radius: 50%;
        border: 2px solid var(--marker-color);
        animation: node-marker-pulse 2.8s ease-out infinite;
        pointer-events: none;
      }
      .node-marker__pulse--late { animation-delay: 1.4s; }
      @keyframes node-marker-pulse {
        0% { transform: scale(1); opacity: 0.75; }
        100% { transform: scale(2.7); opacity: 0; }
      }

      /* Tooltips */
      .mesh-tooltip {
        background: color-mix(in srgb, #0b1220 88%, transparent);
        color: #f1f5f9;
        border: 1px solid rgba(148, 163, 184, 0.28);
        border-radius: 7px;
        padding: calc(2px * var(--map-label-scale, 1)) calc(7px * var(--map-label-scale, 1));
        font-size: calc(10px * var(--map-label-scale, 1));
        font-weight: 550;
        box-shadow: 0 6px 14px -8px rgba(0, 0, 0, 0.8);
        white-space: nowrap;
      }
      .mesh-tooltip::before { display: none; }
      .mesh-tooltip--own {
        font-size: calc(10.5px * var(--map-label-scale, 1));
        font-weight: 700;
        border-color: rgba(34, 211, 238, 0.55);
      }
      .mesh-tooltip--route-hop { border-color: rgba(240, 171, 252, 0.6); }
      .mesh-tooltip--link { padding: 6px 9px; font-size: 11px; }
      .mesh-tooltip.leaflet-tooltip-left, .mesh-tooltip.leaflet-tooltip-right { margin-left: 0; margin-right: 0; }
      .mesh-tooltip__title { font-weight: 650; }
      .mesh-tooltip__detail { font-weight: 450; color: #cbd5e1; margin-top: 2px; }

      @media (max-width: 600px) {
        .legend { font-size: 10.5px; min-width: 150px; padding: 8px 10px; }
        .legend__range { display: none; }
        .legend__row { grid-template-columns: 22px 1fr; }
        .inspector { right: 10px; left: 10px; width: auto; bottom: 22px; }
      }
    `,
  ];
}
