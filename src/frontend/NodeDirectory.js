import { hasValidPosition } from './geo-math.js';

export const DEFAULT_NODE_DIRECTORY_URL = './node-directory.json';

export class NodeDirectory {
  constructor() {
    this.nodes = [];
    this.generatedAt = null;
    this.loadPromise = null;
    this.prefixLookupCache = new Map();
  }

  loadFromUrl(directoryUrl) {
    if (!this.loadPromise) {
      this.loadPromise = fetch(directoryUrl)
        .then((response) => (response.ok ? response.json() : { nodes: [] }))
        .then((directory) => {
          this.nodes = directory.nodes ?? [];
          this.generatedAt = directory.generatedAt ?? null;
          this.prefixLookupCache.clear();
        })
        .catch(() => {
          this.nodes = [];
        });
    }
    return this.loadPromise;
  }

  reloadFromUrl(directoryUrl) {
    this.loadPromise = null;
    return this.loadFromUrl(directoryUrl);
  }

  findNodesByPublicKeyPrefix(publicKeyPrefix) {
    const prefix = String(publicKeyPrefix ?? '').toLowerCase();
    if (!prefix) return [];
    if (!this.prefixLookupCache.has(prefix)) this.prefixLookupCache.set(prefix, this.nodes.filter((node) => node.publicKey.startsWith(prefix)));
    return this.prefixLookupCache.get(prefix);
  }

  findNodeByPublicKeyPrefix(publicKeyPrefix) {
    return this.findNodesByPublicKeyPrefix(publicKeyPrefix)[0] ?? null;
  }

  findNodeByName(name) {
    return this.nodes.find((node) => node.name === name) ?? null;
  }

  listNodesWithPosition() {
    return this.nodes.filter(hasValidPosition);
  }
}

// The map and the chat use the same directory, so the page downloads it one time.
export const sharedNodeDirectory = new NodeDirectory();
