import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const MAXIMUM_STORED_MESSAGES = 20000;
const REWRITE_WHEN_LINES_EXCEED_MESSAGES_BY = 2;

// The archive is a text file with one JSON message on each line. A changed message is written again as a new
// line, and the last line with an identifier is the current version. The file is rewritten at the start
// when it holds many old versions.
export class MessageArchive {
  constructor(archiveFilePath) {
    this.archiveFilePath = archiveFilePath;
    this.messagesById = new Map();
  }

  loadMessagesFromFile() {
    mkdirSync(dirname(this.archiveFilePath), { recursive: true });
    if (!existsSync(this.archiveFilePath)) return;
    let lineCount = 0;
    for (const line of readFileSync(this.archiveFilePath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      lineCount += 1;
      try {
        const message = JSON.parse(line);
        if (message?.id) this.messagesById.set(message.id, message);
      } catch {
        // A line that was cut by a power loss is not a message. The other lines are still good.
      }
    }
    const newestMessages = this.listMessagesOldestFirst().slice(-MAXIMUM_STORED_MESSAGES);
    const hasManyOldVersions = lineCount > newestMessages.length * REWRITE_WHEN_LINES_EXCEED_MESSAGES_BY;
    if (hasManyOldVersions || newestMessages.length < this.messagesById.size) {
      this.messagesById = new Map(newestMessages.map((message) => [message.id, message]));
      const temporaryFilePath = `${this.archiveFilePath}.tmp`;
      writeFileSync(temporaryFilePath, newestMessages.map((message) => JSON.stringify(message)).join('\n') + (newestMessages.length > 0 ? '\n' : ''));
      renameSync(temporaryFilePath, this.archiveFilePath);
    }
  }

  saveMessage(message) {
    this.messagesById.set(message.id, message);
    appendFileSync(this.archiveFilePath, `${JSON.stringify(message)}\n`);
  }

  findMessageById(messageId) {
    return this.messagesById.get(messageId) ?? null;
  }

  listMessagesOldestFirst() {
    return [...this.messagesById.values()].sort((first, second) => first.timestampMs - second.timestampMs);
  }
}
