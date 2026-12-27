// SPDX-License-Identifier: MIT
// Outreach Core | offline decisions for human-reviewed drafts and request queues.
// Run the synthetic checks with node --test test.mjs

/*
Queue and Node adapted from yocto-queue 1.2.2, with unused methods and exports removed.
https://github.com/sindresorhus/yocto-queue/blob/72a8fa96a9d389765cdf2bb9c6daba8302fc375d/index.js

MIT License

Copyright (c) Sindre Sorhus <sindresorhus@gmail.com> (https://sindresorhus.com)

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
*/
class Node {
  value;
  next;

  constructor(value) {
    this.value = value;
  }
}

class Queue {
  #head;
  #tail;
  #size;

  constructor() {
    this.clear();
  }

  enqueue(value) {
    const node = new Node(value);

    if (this.#head) {
      this.#tail.next = node;
      this.#tail = node;
    } else {
      this.#head = node;
      this.#tail = node;
    }

    this.#size++;
  }

  dequeue() {
    const current = this.#head;
    if (!current) {
      return;
    }

    this.#head = this.#head.next;
    this.#size--;

    // Clean up tail reference when queue becomes empty
    if (!this.#head) {
      this.#tail = undefined;
    }

    return current.value;
  }

  clear() {
    this.#head = undefined;
    this.#tail = undefined;
    this.#size = 0;
  }

  get size() {
    return this.#size;
  }
}

const nonempty = s => typeof s === 'string' && s.trim().length > 0;

// Conservative comparison key for simple addresses, never a delivery address.
// Preserve dots and plus tags. Supply only confirmed aliases from the caller.
function key(value) {
  if (!nonempty(value) || /[\x00-\x1f\x7f]/.test(value)) return '';
  const s = value.trim().toLowerCase();
  if (s.length > 254 || !/^[a-z0-9_+.'%-]+@[a-z0-9.-]+$/.test(s)) return '';
  const [local, host] = s.split('@');
  if (local.length > 64 || /^\.|\.$|\.\./.test(local)) return '';
  const labels = host.split('.');
  return labels.length > 1 && labels.every(label =>
    label && label.length <= 63 && !/^-|-$/.test(label)) ? s : '';
}

/**
 * Index a snapshot of {email, aliases?: string[], blocked: boolean} rows.
 * Shared addresses cause review. A block anywhere in the connected component
 * wins. No contact is merged. Rebuild after edits and before a draft write.
 */
export function indexContacts(contacts) {
  if (!Array.isArray(contacts)) throw new TypeError('Expected contacts');
  const byAddress = new Map();
  for (const row of contacts) {
    const aliases = row?.aliases === undefined ? [] : row.aliases;
    if (!Array.isArray(aliases) || typeof row?.blocked !== 'boolean') {
      throw new TypeError('Expected explicit block state and a list of aliases');
    }
    const addresses = new Set([row.email, ...aliases].map(key));
    if (addresses.has('')) throw new TypeError('Unsupported contact address');
    const node = {addresses, blocked: row.blocked};
    for (const address of addresses) {
      if (!byAddress.has(address)) byAddress.set(address, []);
      byAddress.get(address).push(node);
    }
  }

  const groups = new Map();
  const queue = new Queue();
  for (const address of byAddress.keys()) {
    if (groups.has(address)) continue;
    const group = {status: 'known'};
    const seen = new Set();
    groups.set(address, group);
    queue.enqueue(address);
    while (queue.size) {
      for (const node of byAddress.get(queue.dequeue())) {
        if (seen.has(node)) continue;
        seen.add(node);
        if (node.blocked) group.status = 'blocked';
        else if (seen.size > 1 && group.status !== 'blocked') group.status = 'ambiguous';
        for (const other of node.addresses) {
          if (groups.has(other)) continue;
          groups.set(other, group);
          queue.enqueue(other);
        }
      }
    }
  }

  const status = email => groups.get(key(email))?.status ?? 'unknown';

  /**
   * drafts is the fresh list of pending direct recipients, one entry per
   * {email, account, id}. Use opaque, case-sensitive account and draft IDs.
   * Only "create" or "update" passes this check. Neither confers consent.
   */
  function draft({email, account, drafts, complete, editId} = {}) {
    const target = key(email);
    const group = groups.get(target);
    if (group?.status !== 'known') return status(email);
    if (complete !== true || !Array.isArray(drafts)) return 'incomplete';
    if (!nonempty(account) || (editId !== undefined && !nonempty(editId))) return 'review';
    let matched = false;
    for (const item of drafts) {
      const to = key(item?.email);
      if (!to || !nonempty(item.account)) return 'review';
      if (editId !== undefined && item.account === account && item.id === editId) {
        if (matched || to !== target) return 'review';
        matched = true;
      } else if (groups.get(to) === group) {
        return 'duplicate';
      }
    }
    if (editId === undefined) return 'create';
    return matched ? 'update' : 'review';
  }
  return Object.freeze({status, draft});
}

// Keep stable request IDs, independent of address or previous purchases.
// Only explicit 'info' is informational. Unclassified open items need review.
function validateRequests(rows) {
  if (!Array.isArray(rows)) throw new TypeError('Expected requests');
  const ids = new Set();
  for (const row of rows) {
    if (!nonempty(row?.id) || ids.has(row.id)) throw new Error('Missing or duplicate request ID');
    if (row.closedAt != null && !(Number.isSafeInteger(row.closedAt) && row.closedAt > 0)) {
      throw new TypeError('Expected positive closure timestamp');
    }
    ids.add(row.id);
  }
}

export function pendingRequests(rows) {
  validateRequests(rows);
  return rows.filter(row => row.closedAt == null && row.kind !== 'info');
}

export function closeRequest(rows, id, timestamp) {
  validateRequests(rows);
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) throw new TypeError('Invalid timestamp');
  const selected = rows.find(row => row.id === id);
  if (!selected) throw new RangeError('Request not found');
  if (selected.closedAt != null) return rows;
  return rows.map(row => row === selected ? {...row, closedAt: timestamp} : row);
}

/**
 * Process one bounded slice of a stable paginated source. read(cursor)
 * returns {items, next}, with null marking the end. commit(items) must
 * be idempotent and reject on failure. Save the returned cursor together
 * with the original query. Advance the time window only when complete.
 */
export async function scanPages({read, commit, cursor = 0, limit = 8}) {
  const valid = x => nonempty(x) || (Number.isSafeInteger(x) && x >= 0);
  if (!valid(cursor) || !Number.isSafeInteger(limit) || limit < 1) {
    throw new RangeError('Invalid cursor or limit');
  }
  const seen = new Set();
  for (let pages = 1; pages <= limit; pages++) {
    seen.add(cursor);
    const {items, next} = await read(cursor);
    if (!Array.isArray(items) || (next !== null && (!valid(next) || seen.has(next)))) {
      throw new Error('Invalid page or repeated cursor');
    }
    await commit(items);
    if (next === null) return {complete: true, cursor: null, pages};
    cursor = next;
  }
  return {complete: false, cursor, pages: limit};
}
