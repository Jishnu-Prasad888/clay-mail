/* eslint-disable @typescript-eslint/require-await -- Demo commands deliberately mirror async IPC. */
import type {
  Account,
  Address,
  AppEvents,
  AppSnapshot,
  Attachment,
  ComposeInput,
  IpcClient,
  Label,
  Message,
  Preferences,
  QueueItem,
  QueueStatus,
  ThreadRef,
  ThreadSummary,
} from '../domain';
import boardingMail from './demo-mail/boarding.html?raw';
import metricsMail from './demo-mail/metrics.html?raw';
import newsletterMail from './demo-mail/newsletter.html?raw';
import { parseAddress } from './format';
import { htmlToText } from './text';

/** An in-memory backend for `?demo`, so the UI runs in a plain browser. */

export const demoPreferences: Preferences = {
  googleClientId: 'demo.apps.googleusercontent.com',
  theme: 'system',
  surfaceColor: '#f8fafd',
  accentColor: '#4085f5',
  density: 'comfortable',
  readingPane: 'right',
  autostart: false,
  runInBackground: true,
  notificationsEnabled: true,
  mutedAccountIds: [],
  notifyQueue: true,
  syncIntervalMinutes: 1,
  undoSendSeconds: 10,
  loadRemoteImages: false,
  runMailScripts: false,
  markReadOnOpen: true,
  keyboardShortcuts: true,
  defaultAccountId: '',
  signatures: {},
  agentReadAccess: true,
};

const accounts: Account[] = [
  {
    id: 'acc-home',
    email: 'sam.rivera@example.com',
    displayName: 'Sam Rivera',
    connected: true,
    needsReauth: false,
  },
  {
    id: 'acc-work',
    email: 'sam@northwind.dev',
    displayName: 'Sam Rivera',
    connected: true,
    needsReauth: false,
  },
];

const SYSTEM = [
  'INBOX',
  'STARRED',
  'IMPORTANT',
  'SENT',
  'DRAFT',
  'SPAM',
  'TRASH',
  'UNREAD',
  'CATEGORY_SOCIAL',
  'CATEGORY_PROMOTIONS',
  'CATEGORY_UPDATES',
  'CATEGORY_FORUMS',
  'CATEGORY_PERSONAL',
];

function labelsFor(accountId: string, user: [string, string, string][]) {
  const out: Label[] = SYSTEM.map((id) => ({
    id,
    accountId,
    name: id,
    type: 'system',
    unread: 0,
    total: 0,
    hidden: false,
  }));
  for (const [id, name, color] of user) {
    out.push({
      id,
      accountId,
      name,
      type: 'user',
      color,
      textColor: '#ffffff',
      unread: 0,
      total: 0,
      hidden: false,
    });
  }
  return out;
}

const html = (body: string) =>
  `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5">${body}</div>`;

type Seed = {
  account: 'home' | 'work';
  thread: string;
  from: Address;
  to?: Address[];
  cc?: Address[];
  subject: string;
  body: string;
  minutesAgo: number;
  labels: string[];
  attachments?: Omit<Attachment, 'partId' | 'inline'>[];
};

const me = { home: accounts[0], work: accounts[1] };

const seeds: Seed[] = [
  {
    account: 'work',
    thread: 't-atlas',
    from: { name: 'Priya Natarajan', email: 'priya@northwind.dev' },
    cc: [{ name: 'Leo Park', email: 'leo@northwind.dev' }],
    subject: 'Atlas launch checklist — final pass',
    body: html(
      '<p>Hi Sam,</p><p>Attached is the final launch checklist for Atlas. Could you sign off on the <b>rollout plan</b> section by Thursday? Leo still needs the analytics dashboard link.</p><ul><li>Feature flags: done</li><li>Docs: in review</li><li>Support macros: pending</li></ul><p>Thanks!<br>Priya</p>',
    ),
    minutesAgo: 14,
    labels: ['INBOX', 'UNREAD', 'IMPORTANT', 'Label_atlas'],
    attachments: [
      {
        id: 'att-1',
        filename: 'atlas-launch-checklist.pdf',
        mimeType: 'application/pdf',
        size: 482113,
      },
    ],
  },
  {
    account: 'home',
    thread: 't-dinner',
    from: { name: 'Maya Chen', email: 'maya.chen@example.org' },
    subject: 'Dinner Saturday?',
    body: html(
      '<p>Hey! Are you and Alex free Saturday around 7? We’re trying the new Ethiopian place on 5th. I can book for four.</p><p>— Maya</p>',
    ),
    minutesAgo: 42,
    labels: ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL'],
  },
  {
    account: 'work',
    thread: 't-standup',
    from: { name: 'Leo Park', email: 'leo@northwind.dev' },
    subject: 'Re: Q3 planning doc',
    body: html(
      '<p>Added my comments in the doc. Main concern is the migration timeline — I think we need two extra weeks for the billing cutover.</p>',
    ),
    minutesAgo: 95,
    labels: ['INBOX', 'Label_atlas'],
  },
  {
    account: 'work',
    thread: 't-standup',
    from: { name: 'Sam Rivera', email: 'sam@northwind.dev' },
    to: [{ name: 'Leo Park', email: 'leo@northwind.dev' }],
    subject: 'Re: Q3 planning doc',
    body: html(
      '<p>Fair point. Let’s raise it at Thursday’s review and see if finance can live with it.</p>',
    ),
    minutesAgo: 60,
    labels: ['SENT'],
  },
  {
    account: 'work',
    thread: 't-metrics',
    from: { name: 'Northwind Metrics', email: 'metrics@northwind.dev' },
    subject: 'Atlas beta, week three',
    body: metricsMail,
    minutesAgo: 60 * 3,
    labels: ['INBOX', 'UNREAD', 'Label_atlas'],
  },
  {
    account: 'home',
    thread: 't-flight',
    from: { name: 'Skyway Airlines', email: 'noreply@skyway.example' },
    subject: 'Your trip to Lisbon: check-in is open',
    body: boardingMail,
    minutesAgo: 60 * 5,
    labels: ['INBOX', 'CATEGORY_UPDATES', 'Label_travel'],
  },
  {
    account: 'home',
    thread: 't-receipt',
    from: { name: 'Corner Books', email: 'orders@cornerbooks.example' },
    subject: 'Receipt for order #10442',
    body: html(
      '<img src="https://images.example.com/logo.png" alt="Corner Books" width="160"><p>Thanks for your order!</p><table><tr><td>The Overstory</td><td>$18.00</td></tr><tr><td>Shipping</td><td>$4.50</td></tr></table>',
    ),
    minutesAgo: 60 * 26,
    labels: ['INBOX', 'CATEGORY_UPDATES', 'Label_receipts'],
  },
  {
    account: 'work',
    thread: 't-security',
    from: { name: 'Northwind IT', email: 'it@northwind.dev' },
    subject: 'Action needed: rotate your SSH keys by Friday',
    body: html(
      '<p>As part of our quarterly security review, please rotate any SSH keys older than 90 days. Instructions are on the wiki.</p>',
    ),
    minutesAgo: 60 * 30,
    labels: ['INBOX', 'UNREAD', 'IMPORTANT'],
  },
  {
    account: 'home',
    thread: 't-newsletter',
    from: { name: 'The Weekly Bit', email: 'hello@weeklybit.example' },
    subject: 'Why SQLite writes everything down twice',
    body: newsletterMail,
    minutesAgo: 60 * 8,
    labels: ['INBOX', 'CATEGORY_PROMOTIONS'],
  },
  {
    account: 'home',
    thread: 't-mom',
    from: { name: 'Mom', email: 'linda.rivera@example.net' },
    subject: 'Photos from the lake',
    body: html(
      '<p>Here are the photos from last weekend! The one with the canoe is my favourite. Love you ❤️</p>',
    ),
    minutesAgo: 60 * 73,
    labels: ['INBOX', 'STARRED'],
    attachments: [
      {
        id: 'att-2',
        filename: 'lake-01.jpg',
        mimeType: 'image/jpeg',
        size: 2_400_112,
      },
      {
        id: 'att-3',
        filename: 'lake-02.jpg',
        mimeType: 'image/jpeg',
        size: 2_133_901,
      },
    ],
  },
  {
    account: 'work',
    thread: 't-invoice',
    from: { name: 'Hannah Ortiz', email: 'hannah@brightpath.example' },
    subject: 'Invoice 2026-031 for consulting (March)',
    body: html(
      '<p>Hi Sam, please find March’s invoice attached. Net 30 as usual. Let me know if anything looks off.</p><p>Best,<br>Hannah</p>',
    ),
    minutesAgo: 60 * 100,
    labels: ['INBOX'],
    attachments: [
      {
        id: 'att-4',
        filename: 'invoice-2026-031.pdf',
        mimeType: 'application/pdf',
        size: 88_211,
      },
    ],
  },
  {
    account: 'home',
    thread: 't-spam',
    from: { name: 'Prize Center', email: 'win@prizes.example' },
    subject: 'You have WON a $1000 gift card!!!',
    body: html('<p>Click here to claim.</p>'),
    minutesAgo: 60 * 12,
    labels: ['SPAM', 'UNREAD'],
  },
  {
    account: 'work',
    thread: 't-draft',
    from: { name: 'Sam Rivera', email: 'sam@northwind.dev' },
    to: [{ name: 'Priya Natarajan', email: 'priya@northwind.dev' }],
    subject: 'Rollout plan notes',
    body: html('<p>Quick notes before I sign off on the rollout plan:</p>'),
    minutesAgo: 20,
    labels: ['DRAFT'],
  },
];

// Older filler so paging and "load older" have something to show.
for (let index = 0; index < 34; index += 1) {
  seeds.push({
    account: index % 3 === 0 ? 'work' : 'home',
    thread: `t-old-${String(index)}`,
    from: {
      name: ['GitHub', 'Figma', 'Linear', 'Notion', 'Stripe'][index % 5],
      email: `notifications@${['github', 'figma', 'linear', 'notion', 'stripe'][index % 5]}.example`,
    },
    subject: [
      'Weekly digest',
      'New comment on your file',
      'Issue assigned to you',
      'Your workspace summary',
      'Payout sent',
    ][index % 5].concat(` (#${String(400 - index)})`),
    body: html(
      '<p>This is an automated update. Nothing to act on right now.</p>',
    ),
    minutesAgo: 60 * 120 + index * 60 * 19,
    labels: ['INBOX', 'CATEGORY_UPDATES'],
  });
}

type Stored = Message & { at: number };

type DemoStore = {
  snapshot: AppSnapshot;
  messages: Stored[];
  queue: QueueItem[];
  nextId: number;
  pendingSends: Map<number, ReturnType<typeof setTimeout>>;
  undos: Map<number, () => void>;
  listeners: Map<string, Set<(data: unknown) => void>>;
};

function seedMessages(): Stored[] {
  const now = Date.now();
  return seeds.map((seed, index) => {
    const account = me[seed.account];
    const at = now - seed.minutesAgo * 60_000;
    const bodyText = htmlToText(seed.body);
    return {
      id: `m-${String(index)}`,
      accountId: account.id,
      threadId: seed.thread,
      from: seed.from,
      to: seed.to ?? [{ name: account.displayName, email: account.email }],
      cc: seed.cc ?? [],
      bcc: [],
      replyTo: [],
      subject: seed.subject,
      snippet: bodyText.slice(0, 140),
      date: new Date(at).toISOString(),
      labelIds: seed.labels,
      unread: seed.labels.includes('UNREAD'),
      starred: seed.labels.includes('STARRED'),
      hasAttachments: Boolean(seed.attachments?.length),
      messageIdHeader: `<m-${String(index)}@demo>`,
      bodyHtml: seed.body,
      senderCheck: seed.from.email.startsWith('win@') ? 'none' : 'pass',
      bodyText,
      bodyLoaded: true,
      attachments: (seed.attachments ?? []).map((a) => ({
        ...a,
        partId: '1',
        inline: false,
      })),
      draftId: seed.labels.includes('DRAFT') ? `d-${String(index)}` : undefined,
      at,
    };
  });
}

function seedQueue(): QueueItem[] {
  const now = Date.now();
  const iso = (minutes: number) =>
    new Date(now - minutes * 60_000).toISOString();
  const item = (partial: Partial<QueueItem> & { id: string }): QueueItem => ({
    status: 'pending',
    accountId: me.work.id,
    fromEmail: me.work.email,
    to: [],
    cc: [],
    bcc: [],
    subject: '',
    bodyText: '',
    bodyHtml: '',
    attachments: [],
    agent: 'agent',
    note: '',
    feedback: '',
    revision: 1,
    createdAt: iso(5),
    updatedAt: iso(5),
    ...partial,
  });
  return [
    item({
      id: 'q-7mx2kp9a',
      to: ['Priya Natarajan <priya@northwind.dev>'],
      cc: ['Leo Park <leo@northwind.dev>'],
      subject: 'Re: Atlas launch checklist — final pass',
      bodyText:
        'Hi Priya,\n\nThanks for pulling this together. The rollout plan looks good to me — signing off. Leo, the analytics dashboard is at https://dash.northwind.dev/atlas.\n\nOne small thing: can we add a rollback owner to the support macros section?\n\nBest,\nSam',
      agent: 'inbox-helper',
      note: 'Priya asked you to sign off on the rollout plan by Thursday. I drafted a sign-off and included the dashboard link Leo needs.',
      threadId: 't-atlas',
      replyToMessageId: 'm-0',
      createdAt: iso(6),
      updatedAt: iso(6),
    }),
    item({
      id: 'q-4fh8tw2c',
      accountId: me.home.id,
      fromEmail: me.home.email,
      to: ['Maya Chen <maya.chen@example.org>'],
      subject: 'Re: Dinner Saturday?',
      bodyText:
        'Hi Maya,\n\nSaturday at 7 works for us — please book for four! Looking forward to it.\n\nSam',
      agent: 'calendar-bot',
      note: 'Your calendar is free Saturday evening and Alex’s shared calendar shows nothing either.',
      threadId: 't-dinner',
      createdAt: iso(30),
      updatedAt: iso(30),
    }),
    item({
      id: 'q-9kd3re6n',
      to: ['Hannah Ortiz <hannah@brightpath.example>'],
      subject: 'Re: Invoice 2026-031 for consulting (March)',
      bodyText:
        'Hi Hannah,\n\nThanks — received. I’ve forwarded it to accounts payable and it should be paid within the usual 30 days.\n\nBest,\nSam',
      agent: 'finance-agent',
      note: 'Acknowledging the invoice. I also attached the PO it should be matched against.',
      attachments: [
        {
          name: 'PO-7781.pdf',
          mimeType: 'application/pdf',
          path: '/demo/PO-7781.pdf',
          size: 64_220,
        },
      ],
      createdAt: iso(55),
      updatedAt: iso(55),
    }),
    item({
      id: 'q-2bq6zn8h',
      status: 'rejected',
      to: ['all-hands@northwind.dev'],
      subject: 'Atlas is live 🎉',
      bodyText:
        'Team,\n\nAtlas is officially live for 100% of customers! Huge thanks to everyone who worked on this.\n\nSam',
      agent: 'inbox-helper',
      note: 'Drafted the launch announcement you mentioned in standup notes.',
      feedback:
        'Too early — we launch next week. Hold this and mention the docs team by name.',
      createdAt: iso(60 * 20),
      updatedAt: iso(60 * 18),
      decidedAt: iso(60 * 18),
    }),
    item({
      id: 'q-8vn4mc1x',
      status: 'sent',
      accountId: me.home.id,
      fromEmail: me.home.email,
      to: ['Corner Books <orders@cornerbooks.example>'],
      subject: 'Re: Receipt for order #10442',
      bodyText:
        'Hi, could you send an invoice with my billing address for this order? Thanks!',
      agent: 'finance-agent',
      sentMessageId: 'm-sent-1',
      createdAt: iso(60 * 30),
      updatedAt: iso(60 * 29),
      decidedAt: iso(60 * 29),
    }),
    item({
      id: 'q-3hy7pa5d',
      status: 'discarded',
      to: ['newsletter@weeklybit.example'],
      subject: 'Unsubscribe',
      bodyText: 'Please unsubscribe me.',
      agent: 'inbox-helper',
      createdAt: iso(60 * 50),
      updatedAt: iso(60 * 49),
      decidedAt: iso(60 * 49),
    }),
  ];
}

function createStore(firstRun: boolean): DemoStore {
  const labels = [
    ...labelsFor(me.home.id, [
      ['Label_travel', 'Travel', '#3c78d8'],
      ['Label_receipts', 'Receipts', '#16a766'],
    ]),
    ...labelsFor(me.work.id, [['Label_atlas', 'Projects/Atlas', '#8e63ce']]),
  ];
  const store: DemoStore = {
    snapshot: {
      accounts: firstRun ? [] : accounts,
      labels: firstRun ? [] : labels,
      preferences: { ...demoPreferences },
      oauthConfiguration: firstRun
        ? { clientId: '', clientSecretConfigured: false }
        : {
            clientId: demoPreferences.googleClientId,
            clientSecretConfigured: true,
          },
      syncState: { status: 'idle', lastSyncedAt: new Date().toISOString() },
      queue: { pending: 0, rejected: 0 },
      allowedSenders: [],
    },
    messages: firstRun ? [] : seedMessages(),
    queue: firstRun ? [] : seedQueue(),
    nextId: 1000,
    pendingSends: new Map(),
    undos: new Map(),
    listeners: new Map(),
  };
  recount(store);
  return store;
}

function hidden(m: Message, label: string): boolean {
  if (label === 'TRASH' || label === 'SPAM') return false;
  return m.labelIds.includes('TRASH') || m.labelIds.includes('SPAM');
}

function recount(store: DemoStore) {
  store.snapshot = {
    ...store.snapshot,
    labels: store.snapshot.labels.map((label) => {
      const threads = new Set<string>();
      const unread = new Set<string>();
      for (const m of store.messages) {
        if (m.accountId !== label.accountId) continue;
        if (!m.labelIds.includes(label.id) || hidden(m, label.id)) continue;
        threads.add(m.threadId);
        if (m.unread) unread.add(m.threadId);
      }
      const total = label.id === 'DRAFT' ? threads.size : threads.size;
      return {
        ...label,
        total,
        unread: label.id === 'DRAFT' ? total : unread.size,
      };
    }),
    queue: {
      pending: store.queue.filter((q) => q.status === 'pending').length,
      rejected: store.queue.filter((q) => q.status === 'rejected').length,
    },
  };
}

function summarize(store: DemoStore, ref: ThreadRef, label: string) {
  const msgs = store.messages
    .filter((m) => m.accountId === ref.accountId && m.threadId === ref.threadId)
    .filter((m) => !hidden(m, label))
    .sort((a, b) => a.at - b.at);
  if (msgs.length === 0) return undefined;
  const latest = msgs[msgs.length - 1];
  const account = accounts.find((a) => a.id === ref.accountId);
  const participants: string[] = [];
  for (const m of msgs) {
    if (m.labelIds.includes('DRAFT')) continue;
    const name =
      m.from.email === account?.email
        ? 'me'
        : (m.from.name ?? m.from.email.split('@')[0]);
    const index = participants.indexOf(name);
    if (index >= 0) participants.splice(index, 1);
    participants.push(name);
  }
  const summary: ThreadSummary = {
    accountId: ref.accountId,
    threadId: ref.threadId,
    latestId: latest.id,
    subject: msgs[0].subject,
    snippet: latest.snippet,
    participants,
    fromEmail: latest.from.email,
    count: msgs.length,
    date: latest.date,
    unread: msgs.some((m) => m.unread),
    starred: msgs.some((m) => m.starred),
    important: msgs.some((m) => m.labelIds.includes('IMPORTANT')),
    hasAttachments: msgs.some((m) => m.hasAttachments),
    labelIds: [...new Set(msgs.flatMap((m) => m.labelIds))],
    draftId: msgs.find((m) => m.draftId)?.draftId,
  };
  return { summary, at: latest.at };
}

function threadRefs(store: DemoStore, label: string, accountId: string) {
  const refs = new Map<string, ThreadRef>();
  for (const m of store.messages) {
    if (accountId && m.accountId !== accountId) continue;
    const match =
      label === 'ALL'
        ? !m.labelIds.includes('SPAM') && !m.labelIds.includes('TRASH')
        : m.labelIds.includes(label);
    if (match) {
      refs.set(`${m.accountId}/${m.threadId}`, {
        accountId: m.accountId,
        threadId: m.threadId,
      });
    }
  }
  return [...refs.values()];
}

function setLabels(m: Stored, labels: readonly string[]) {
  m.labelIds = [...new Set(labels)];
  m.unread = m.labelIds.includes('UNREAD');
  m.starred = m.labelIds.includes('STARRED');
}

export function createDemoClient(firstRun = false): IpcClient {
  const store = createStore(firstRun);
  const emit = <K extends keyof AppEvents>(name: K, data: AppEvents[K]) => {
    for (const handler of store.listeners.get(name) ?? []) handler(data);
  };
  const changed = (...kinds: string[]) => {
    recount(store);
    emit('data-changed', kinds);
  };
  const messagesOf = (threads: readonly ThreadRef[], includeHidden = false) =>
    store.messages.filter(
      (m) =>
        threads.some(
          (t) => t.accountId === m.accountId && t.threadId === m.threadId,
        ) &&
        (includeHidden ||
          (!m.labelIds.includes('TRASH') && !m.labelIds.includes('SPAM'))),
    );
  const modify = (
    targets: Stored[],
    add: readonly string[],
    remove: readonly string[],
  ) => {
    const before = targets.map((m) => [m, [...m.labelIds]] as const);
    for (const m of targets) {
      setLabels(m, [...m.labelIds.filter((l) => !remove.includes(l)), ...add]);
    }
    const token = store.nextId++;
    store.undos.set(token, () => {
      for (const [m, labels] of before) setLabels(m, labels);
    });
    changed('messages', 'labels');
    return token;
  };
  const queueItem = (id: string) => {
    const item = store.queue.find((q) => q.id === id);
    if (!item) throw new Error(`There's no queued message with the id ${id}`);
    return item;
  };
  const touch = (item: QueueItem, patch: Partial<QueueItem>) => {
    Object.assign(item, patch, { updatedAt: new Date().toISOString() });
    changed('queue');
    return { ...item };
  };
  const deliver = (input: ComposeInput, account: Account) => {
    const at = Date.now();
    const id = `m-${String(store.nextId++)}`;
    store.messages.push({
      id,
      accountId: account.id,
      threadId: input.threadId ?? `t-${id}`,
      from: { name: account.displayName, email: account.email },
      to: input.to.map(parseAddress),
      cc: input.cc.map(parseAddress),
      bcc: input.bcc.map(parseAddress),
      replyTo: [],
      subject: input.subject,
      snippet: (input.text || htmlToText(input.html)).slice(0, 140),
      date: new Date(at).toISOString(),
      labelIds: ['SENT'],
      unread: false,
      starred: false,
      hasAttachments: input.attachments.length > 0,
      bodyHtml: input.html,
      bodyText: input.text,
      bodyLoaded: true,
      attachments: input.attachments.map((a, index) => ({
        id: `${id}-a${String(index)}`,
        partId: String(index),
        filename: a.name,
        mimeType: a.mimeType,
        size: a.size ?? 0,
        inline: false,
      })),
      at,
    });
    if (input.draftId) {
      store.messages = store.messages.filter(
        (m) => m.draftId !== input.draftId,
      );
    }
    changed('messages', 'sent');
    return id;
  };

  const client: IpcClient = {
    bootstrap: async () => {
      recount(store);
      return structuredClone(store.snapshot);
    },
    listThreads: async ({ accountId, labelId, offset, limit }) => {
      const rows = threadRefs(store, labelId || 'INBOX', accountId)
        .map((ref) => summarize(store, ref, labelId))
        .filter((row) => row !== undefined)
        .sort((a, b) => b.at - a.at)
        .map((row) => row.summary);
      return {
        threads: rows.slice(offset, offset + limit),
        total: rows.length,
        moreRemote: false,
      };
    },
    loadOlder: async () => false,
    search: async (accountId, query, limit) => {
      const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
      const refs = new Map<string, ThreadRef>();
      for (const m of store.messages) {
        if (accountId && m.accountId !== accountId) continue;
        const text = [
          m.subject,
          m.from.name,
          m.from.email,
          m.bodyText,
          ...m.to.map((a) => a.email),
        ]
          .join(' ')
          .toLowerCase();
        if (terms.every((t) => text.includes(t))) {
          refs.set(m.threadId, {
            accountId: m.accountId,
            threadId: m.threadId,
          });
        }
      }
      const found = [...refs.values()]
        .map((ref) => summarize(store, ref, 'TRASH'))
        .filter((row) => row !== undefined)
        .sort((a, b) => b.at - a.at)
        .map((row) => row.summary);
      return {
        threads: found.slice(0, limit),
        more: found.length > limit,
        local: [],
      };
    },
    getThread: async (accountId, threadId) => {
      const messages = store.messages
        .filter((m) => m.accountId === accountId && m.threadId === threadId)
        .sort((a, b) => a.at - b.at);
      if (messages.length === 0) throw new Error('That conversation is gone.');
      return structuredClone({
        accountId,
        threadId,
        subject: messages[0].subject,
        messages,
        labelIds: [...new Set(messages.flatMap((m) => m.labelIds))],
      });
    },
    contacts: async (query) => {
      const seen = new Map<string, Address>();
      for (const m of store.messages) {
        for (const a of [m.from, ...m.to, ...m.cc]) {
          if (accounts.some((acc) => acc.email === a.email)) continue;
          if (
            `${a.name ?? ''} ${a.email}`
              .toLowerCase()
              .includes(query.toLowerCase())
          )
            seen.set(a.email, a);
        }
      }
      return [...seen.values()].slice(0, 8);
    },
    modifyThreads: async (threads, add, remove) =>
      modify(
        messagesOf(
          threads,
          remove.includes('SPAM') ||
            remove.includes('TRASH') ||
            add.includes('SPAM'),
        ),
        add,
        remove,
      ),
    modifyMessages: async (refs, add, remove) =>
      modify(
        store.messages.filter((m) =>
          refs.some((r) => r.messageId === m.id && r.accountId === m.accountId),
        ),
        add,
        remove,
      ),
    starThread: async (thread, starred) => {
      const msgs = messagesOf([thread]).sort((a, b) => a.at - b.at);
      if (starred) modify(msgs.slice(-1), ['STARRED'], []);
      else modify(msgs, [], ['STARRED']);
    },
    trashThreads: async (threads) => modify(messagesOf(threads), ['TRASH'], []),
    untrashThreads: async (threads) =>
      modify(messagesOf(threads, true), ['INBOX'], ['TRASH']),
    deleteForever: async (threads, labelId) => {
      const doomed = new Set(
        messagesOf(threads, true).filter((m) =>
          m.labelIds.some((l) =>
            labelId ? l === labelId : l === 'TRASH' || l === 'SPAM',
          ),
        ),
      );
      store.messages = store.messages.filter((m) => !doomed.has(m));
      changed('messages', 'labels');
    },
    undo: async (token) => {
      const pending = store.pendingSends.get(token);
      if (pending) {
        clearTimeout(pending);
        store.pendingSends.delete(token);
        store.undos.get(token)?.();
        store.undos.delete(token);
        return;
      }
      const undo = store.undos.get(token);
      if (!undo) throw new Error('This can’t be undone anymore');
      undo();
      store.undos.delete(token);
      changed('messages', 'labels', 'queue');
    },
    send: async (input) => {
      const account = accounts.find((a) => a.id === input.accountId);
      if (!account) throw new Error('Choose the account to send from');
      if (input.to.length + input.cc.length + input.bcc.length === 0)
        throw new Error('Add at least one recipient');
      const token = store.nextId++;
      store.pendingSends.set(
        token,
        setTimeout(() => {
          store.pendingSends.delete(token);
          deliver(input, account);
        }, store.snapshot.preferences.undoSendSeconds * 1000),
      );
      return token;
    },
    saveDraft: async (input) => {
      const draftId = input.draftId ?? `d-${String(store.nextId++)}`;
      const account = accounts.find((a) => a.id === input.accountId);
      const old = store.messages.find((m) => m.draftId === draftId);
      const id = `m-${String(store.nextId++)}`;
      store.messages = store.messages.filter((m) => m !== old);
      store.messages.push({
        id,
        accountId: input.accountId,
        threadId: input.threadId ?? old?.threadId ?? `t-${id}`,
        from: { name: account?.displayName, email: account?.email ?? '' },
        to: input.to.map(parseAddress),
        cc: input.cc.map(parseAddress),
        bcc: input.bcc.map(parseAddress),
        replyTo: [],
        subject: input.subject,
        snippet: input.text.slice(0, 140),
        date: new Date().toISOString(),
        labelIds: ['DRAFT'],
        unread: false,
        starred: false,
        hasAttachments: input.attachments.length > 0,
        bodyHtml: input.html,
        bodyText: input.text,
        bodyLoaded: true,
        attachments: input.attachments.map((a, index) => ({
          id: `${id}-a${String(index)}`,
          partId: String(index),
          filename: a.name,
          mimeType: a.mimeType,
          size: a.size ?? 0,
          inline: false,
        })),
        draftId,
        at: Date.now(),
      });
      changed('messages');
      return draftId;
    },
    discardDraft: async (_accountId, draftId) => {
      store.messages = store.messages.filter((m) => m.draftId !== draftId);
      changed('messages');
    },
    saveAttachment: async (_accountId, _messageId, _attachmentId, filename) =>
      `~/Downloads/${filename}`,
    openPath: async () => undefined,
    listQueue: async (statuses: readonly QueueStatus[]) =>
      store.queue
        .filter((q) => statuses.length === 0 || statuses.includes(q.status))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map((q) => ({ ...q })),
    openQueueAttachment: async () => undefined,
    approveQueueItem: async (id, revision) => {
      const item = queueItem(id);
      if (item.revision !== revision)
        throw new Error('This draft changed. Review it again.');
      if (item.status !== 'pending' && item.status !== 'rejected')
        throw new Error(`That message is ${item.status}`);
      const previous = item.status;
      touch(item, { status: 'sending', error: '' });
      const token = store.nextId++;
      const account =
        accounts.find((a) => a.id === item.accountId) ?? accounts[0];
      store.undos.set(token, () => touch(item, { status: previous }));
      store.pendingSends.set(
        token,
        setTimeout(() => {
          store.pendingSends.delete(token);
          const sentId = deliver(
            {
              accountId: account.id,
              to: [...item.to],
              cc: [...item.cc],
              bcc: [...item.bcc],
              subject: item.subject,
              html: item.bodyHtml,
              text: item.bodyText,
              attachments: [...item.attachments],
              threadId: item.threadId,
            },
            account,
          );
          touch(item, {
            status: 'sent',
            sentMessageId: sentId,
            decidedAt: new Date().toISOString(),
          });
        }, store.snapshot.preferences.undoSendSeconds * 1000),
      );
      return token;
    },
    rejectQueueItem: async (id, feedback) => {
      const item = queueItem(id);
      if (item.status !== 'pending')
        throw new Error(`That message is ${item.status}`);
      return touch(item, {
        status: 'rejected',
        feedback,
        decidedAt: new Date().toISOString(),
      });
    },
    updateQueueItem: async (id, revision, input) => {
      const item = queueItem(id);
      if (item.revision !== revision)
        throw new Error('This draft changed. Review it again.');
      if (item.status !== 'pending' && item.status !== 'rejected')
        throw new Error(`That message is ${item.status}`);
      const account = accounts.find((a) => a.id === input.accountId);
      return touch(item, {
        ...input,
        attachments: input.attachments.map((a) => ({
          ...a,
          path: a.path ?? `/demo/${a.name}`,
          data: undefined,
        })),
        fromEmail: account?.email ?? item.fromEmail,
        revision: item.revision + 1,
      });
    },
    requeueItem: async (id) => touch(queueItem(id), { status: 'pending' }),
    discardQueueItem: async (id) =>
      touch(queueItem(id), {
        status: 'discarded',
        decidedAt: new Date().toISOString(),
      }),
    restoreQueueItem: async (id) =>
      touch(queueItem(id), { status: 'rejected' }),
    deleteQueueItem: async (id) => {
      store.queue = store.queue.filter((q) => q.id !== id);
      changed('queue');
    },
    startGoogleAuth: () => {
      let cancelled = false;
      const done = new Promise<Account>((resolve, reject) => {
        emit('auth-progress', {
          stage: 'browser',
          url: 'https://accounts.google.com/',
        });
        setTimeout(() => {
          if (cancelled) return reject(new Error('cancelled'));
          emit('auth-progress', { stage: 'exchanging' });
          setTimeout(() => {
            if (cancelled) return reject(new Error('cancelled'));
            const fresh = createStore(false);
            Object.assign(store, {
              messages: fresh.messages,
              queue: fresh.queue,
            });
            store.snapshot = {
              ...store.snapshot,
              accounts,
              labels: fresh.snapshot.labels,
            };
            recount(store);
            emit('auth-progress', {
              stage: 'syncing',
              email: accounts[0].email,
            });
            resolve(accounts[0]);
            setTimeout(() => {
              emit('auth-progress', {
                stage: 'done',
                email: accounts[0].email,
              });
              changed('accounts', 'labels', 'messages', 'queue');
            }, 900);
          }, 700);
        }, 1200);
      });
      return {
        done,
        cancel: () => {
          cancelled = true;
        },
      };
    },
    removeAccount: async (id) => {
      store.snapshot = {
        ...store.snapshot,
        accounts: store.snapshot.accounts.filter((a) => a.id !== id),
        labels: store.snapshot.labels.filter((l) => l.accountId !== id),
      };
      store.messages = store.messages.filter((m) => m.accountId !== id);
      changed('accounts', 'labels', 'messages');
    },
    syncNow: async () => {
      emit('sync-state-changed', { status: 'syncing' });
      await new Promise((resolve) => setTimeout(resolve, 600));
      const state = {
        status: 'idle' as const,
        lastSyncedAt: new Date().toISOString(),
      };
      store.snapshot = { ...store.snapshot, syncState: state };
      emit('sync-state-changed', state);
      return state;
    },
    updatePreferences: async (input) => {
      store.snapshot = { ...store.snapshot, preferences: { ...input } };
      return { ...input };
    },
    updateGoogleOAuthConfiguration: async (clientId, clientSecret) => {
      const configuration = {
        clientId,
        clientSecretConfigured:
          Boolean(clientSecret) ||
          store.snapshot.oauthConfiguration.clientSecretConfigured,
      };
      store.snapshot = { ...store.snapshot, oauthConfiguration: configuration };
      return configuration;
    },
    importOAuthClientFile: async (contents) => {
      const parsed = JSON.parse(contents) as {
        installed?: { client_id: string };
      };
      if (!parsed.installed)
        throw new Error(
          'That file doesn’t contain a Desktop app OAuth client.',
        );
      const configuration = {
        clientId: parsed.installed.client_id,
        clientSecretConfigured: true,
      };
      store.snapshot = { ...store.snapshot, oauthConfiguration: configuration };
      return configuration;
    },
    cliInfo: async () => ({
      path: '/opt/clay-mail/claymail',
      found: true,
      installPath: '~/.local/bin/claymail',
      installed: false,
      onPath: false,
      broken: false,
      blocked: false,
      database: '~/.local/share/app.claymail.desktop/mail.sqlite3',
    }),
    installCli: async () => ({
      path: '/opt/clay-mail/claymail',
      found: true,
      installPath: '~/.local/bin/claymail',
      installed: true,
      onPath: true,
      broken: false,
      blocked: false,
      database: '~/.local/share/app.claymail.desktop/mail.sqlite3',
    }),
    cacheSize: async () => 48_300_000,
    clearCache: async () => undefined,
    setSenderAllowed: async (email, allowed) => {
      const list = new Set(store.snapshot.allowedSenders);
      if (allowed) list.add(email.toLowerCase());
      else list.delete(email.toLowerCase());
      store.snapshot.allowedSenders = [...list].sort();
      return store.snapshot.allowedSenders;
    },
    launchLink: async () => '',
    openUrl: async (url) => {
      window.open(url, '_blank', 'noopener');
    },
    appVersion: async () => 'demo',
    on: (name, handler) => {
      const set = store.listeners.get(name) ?? new Set();
      set.add(handler as (data: unknown) => void);
      store.listeners.set(name, set);
      return () => set.delete(handler as (data: unknown) => void);
    },
  };

  // Simulate an agent adding to the queue a little after start, so the
  // notification and live update paths can be seen in the demo.
  if (!firstRun) {
    setTimeout(() => {
      store.queue.push({
        id: 'q-5tr9wq3m',
        status: 'pending',
        accountId: me.work.id,
        fromEmail: me.work.email,
        to: ['Northwind IT <it@northwind.dev>'],
        cc: [],
        bcc: [],
        subject: 'Re: Action needed: rotate your SSH keys by Friday',
        bodyText:
          'Hi,\n\nDone — I rotated both of my keys this morning and removed the old ones from the bastion.\n\nThanks,\nSam',
        bodyHtml: '',
        attachments: [],
        agent: 'ops-agent',
        note: 'I rotated the keys via the ops runbook; this confirms it to IT.',
        feedback: '',
        revision: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      changed('queue');
    }, 20_000);
  }
  return client;
}
