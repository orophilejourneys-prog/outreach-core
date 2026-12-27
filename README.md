# Outreach Core

Small JavaScript utilities for reviewing draft recipients, tracking independent requests and resuming paged imports. All state stays with the caller. The module has no mail transport, persistence, telemetry or runtime package dependencies.

## Try it

Run `node --test test.mjs` with Node.js 22 or newer. No install step is needed. Import `index.mjs` directly in an ES module.

```js
import {indexContacts, pendingRequests, closeRequest} from './index.mjs';

const email = 'reader@example.invalid';
const alias = 'previous@example.invalid';
const contacts = indexContacts([{email, aliases: [alias], blocked: false}]);

const decision = contacts.draft({
  email,
  account: 'inbox',
  complete: true,
  drafts: [{email: alias, account: 'second-inbox', id: 'draft-9'}]
});
// decision is 'duplicate'

const requests = [{id: 'q1', email, kind: 'advice'}, {id: 'q2', email, kind: 'review'}];
const next = closeRequest(requests, 'q1', 1000);
console.log(pendingRequests(next).map(item => item.id)); // ['q2']
```

## Decision rules

- Supply a fresh snapshot of contacts with explicit boolean `blocked` values. Include only confirmed aliases. Simple ASCII addresses are compared case-insensitively with dots and plus tags retained. Unsupported contact rows throw. Stop for review on any error.
- `status(email)` returns `known`, `unknown`, `ambiguous` or `blocked`. An overlapping address links rows for risk checks only. A block takes priority across the full chain. No record is merged.
- `draft(...)` also checks direct recipients of pending drafts across accounts. Pass `complete: true` only after a successful, exhaustive read. Only `create` and `update` pass the check. For updates supply `editId` and the exact account and recipient. All other results pause the operation.
- Rebuild the snapshot at the point of action. The host is responsible for consent, permission checks, concurrency control and atomic writes. A successful draft decision provides no permission to contact anyone.
- Requests require unique string IDs. Omit `closedAt` for open work. `closeRequest` returns an array with just the selected row closed at a positive integer timestamp. Persist it successfully before reporting completion. `pendingRequests` excludes closed and explicitly informational (`kind: 'info'`) items. Treat unknown kinds as manual review.

## Paged imports

```js
import {scanPages} from './index.mjs';

const stored = new Map();
const read = offset => offset === 0
  ? {items: [{id: 'a'}], next: 1}
  : {items: [{id: 'b'}], next: null};
const commit = items => { for (const item of items) stored.set(item.id, item); };
const first = await scanPages({read, commit, limit: 1});
if (!first.complete) await scanPages({read, commit, cursor: first.cursor});
```

Use stable pages and explicit `next: null` at the end. Cursors can be nonempty strings or nonnegative integers. The first cursor defaults to zero. The default budget is eight pages per call. Retain the same query and resume at the returned cursor when incomplete. Reject failed reads and writes. On error retry the last saved checkpoint with idempotent writes. Mutable offset-based sources require a separate reconciliation pass.

## License

MIT. The internal queue is adapted from [yocto-queue 1.2.2](https://github.com/sindresorhus/yocto-queue/tree/72a8fa96a9d389765cdf2bb9c6daba8302fc375d). Its original MIT notice is in `index.mjs`. All tests use invented records.
