export type ThemeMode = 'light' | 'dark' | 'system';

export type Account = {
  id: string;
  email: string;
  displayName: string;
  avatarUrl?: string;
  connected: boolean;
  needsReauth: boolean;
};

export type Label = {
  id: string;
  accountId: string;
  name: string;
  type: 'system' | 'user';
  color?: string;
  textColor?: string;
  unread: number;
  total: number;
  hidden: boolean;
};

export type Address = { name?: string; email: string };

export type ThreadSummary = {
  accountId: string;
  threadId: string;
  latestId: string;
  subject: string;
  snippet: string;
  participants: readonly string[];
  fromEmail: string;
  count: number;
  date: string;
  unread: boolean;
  starred: boolean;
  important: boolean;
  hasAttachments: boolean;
  labelIds: readonly string[];
  draftId?: string;
};

export type ThreadPage = {
  threads: readonly ThreadSummary[];
  total: number;
  moreRemote: boolean;
};

export type ThreadQuery = {
  accountId: string;
  labelId: string;
  offset: number;
  limit: number;
};

export type Attachment = {
  id: string;
  partId: string;
  filename: string;
  mimeType: string;
  size: number;
  contentId?: string;
  inline: boolean;
};

export type Message = {
  id: string;
  accountId: string;
  threadId: string;
  from: Address;
  to: readonly Address[];
  cc: readonly Address[];
  bcc: readonly Address[];
  replyTo: readonly Address[];
  subject: string;
  snippet: string;
  date: string;
  labelIds: readonly string[];
  unread: boolean;
  starred: boolean;
  hasAttachments: boolean;
  messageIdHeader?: string;
  references?: string;
  bodyHtml?: string;
  bodyText?: string;
  bodyLoaded: boolean;
  attachments: readonly Attachment[];
  draftId?: string;
  listUnsubscribe?: string;
};

export type Thread = {
  accountId: string;
  threadId: string;
  subject: string;
  messages: readonly Message[];
  labelIds: readonly string[];
};

export type ThreadRef = { accountId: string; threadId: string };
export type MessageRef = { accountId: string; messageId: string };

export type AttachmentInput = {
  name: string;
  mimeType: string;
  data?: string;
  path?: string;
  size?: number;
};

export type ComposeInput = {
  accountId: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  html: string;
  text: string;
  attachments: AttachmentInput[];
  threadId?: string;
  inReplyTo?: string;
  references?: string;
  draftId?: string;
};

export type QueueStatus =
  'pending' | 'rejected' | 'sending' | 'sent' | 'discarded';

export type QueueItem = {
  id: string;
  status: QueueStatus;
  accountId: string;
  fromEmail: string;
  to: readonly string[];
  cc: readonly string[];
  bcc: readonly string[];
  subject: string;
  bodyText: string;
  bodyHtml: string;
  attachments: readonly AttachmentInput[];
  threadId?: string;
  inReplyTo?: string;
  references?: string;
  replyToMessageId?: string;
  agent: string;
  note: string;
  feedback: string;
  error?: string;
  sentMessageId?: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  decidedAt?: string;
};

export type QueueInput = {
  accountId: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  bodyText: string;
  bodyHtml: string;
  attachments: AttachmentInput[];
  agent: string;
  note: string;
};

export type QueueCounts = { pending: number; rejected: number };

export type Preferences = {
  version?: number;
  googleClientId: string;
  theme: ThemeMode;
  surfaceColor: string;
  accentColor: string;
  density: 'comfortable' | 'compact';
  readingPane: 'right' | 'none';
  autostart: boolean;
  runInBackground: boolean;
  notificationsEnabled: boolean;
  mutedAccountIds: readonly string[];
  notifyQueue: boolean;
  syncIntervalMinutes: number;
  undoSendSeconds: number;
  loadRemoteImages: boolean;
  runMailScripts: boolean;
  markReadOnOpen: boolean;
  keyboardShortcuts: boolean;
  defaultAccountId: string;
  signatures: Readonly<Record<string, string>>;
  agentReadAccess: boolean;
};

export type SyncState = {
  status: 'idle' | 'syncing' | 'offline' | 'error';
  lastSyncedAt?: string;
  message?: string;
};

export type OAuthConfiguration = {
  clientId: string;
  clientSecretConfigured: boolean;
};

export type AppSnapshot = {
  accounts: readonly Account[];
  labels: readonly Label[];
  preferences: Preferences;
  oauthConfiguration: OAuthConfiguration;
  syncState: SyncState;
  queue: QueueCounts;
};

export type AuthProgress = {
  stage:
    | 'browser'
    | 'exchanging'
    | 'profile'
    | 'syncing'
    | 'done'
    | 'error'
    | 'cancelled';
  url?: string;
  email?: string;
  message?: string;
};

export type CLIInfo = {
  path: string;
  found: boolean;
  installPath: string;
  installed: boolean;
  onPath: boolean;
  database: string;
};

/** Where a notification click should take the user. */
export type OpenTarget =
  | { kind: 'message'; accountId: string; threadId: string }
  | { kind: 'inbox'; accountId?: string }
  | { kind: 'queue'; id?: string }
  | { kind: 'drafts' };

export type AppEvents = {
  'sync-state-changed': SyncState;
  'data-changed': string[];
  'app-error': string;
  'auth-progress': AuthProgress;
  'open-target': OpenTarget;
  'tray-action': string;
};

export type IpcClient = {
  bootstrap: () => Promise<AppSnapshot>;
  listThreads: (query: ThreadQuery) => Promise<ThreadPage>;
  loadOlder: (accountId: string, labelId: string) => Promise<boolean>;
  search: (accountId: string, query: string) => Promise<ThreadSummary[]>;
  getThread: (accountId: string, threadId: string) => Promise<Thread>;
  contacts: (query: string) => Promise<Address[]>;
  modifyThreads: (
    threads: readonly ThreadRef[],
    add: readonly string[],
    remove: readonly string[],
  ) => Promise<number>;
  modifyMessages: (
    messages: readonly MessageRef[],
    add: readonly string[],
    remove: readonly string[],
  ) => Promise<number>;
  starThread: (thread: ThreadRef, starred: boolean) => Promise<void>;
  trashThreads: (threads: readonly ThreadRef[]) => Promise<number>;
  untrashThreads: (threads: readonly ThreadRef[]) => Promise<number>;
  deleteForever: (threads: readonly ThreadRef[]) => Promise<void>;
  undo: (token: number) => Promise<void>;
  send: (input: ComposeInput) => Promise<number>;
  saveDraft: (input: ComposeInput) => Promise<string>;
  discardDraft: (accountId: string, draftId: string) => Promise<void>;
  saveAttachment: (
    accountId: string,
    messageId: string,
    attachmentId: string,
    filename: string,
  ) => Promise<string>;
  openPath: (path: string) => Promise<void>;
  listQueue: (statuses: readonly QueueStatus[]) => Promise<QueueItem[]>;
  approveQueueItem: (id: string) => Promise<number>;
  rejectQueueItem: (id: string, feedback: string) => Promise<QueueItem>;
  updateQueueItem: (id: string, input: QueueInput) => Promise<QueueItem>;
  requeueItem: (id: string) => Promise<QueueItem>;
  discardQueueItem: (id: string) => Promise<QueueItem>;
  restoreQueueItem: (id: string) => Promise<QueueItem>;
  deleteQueueItem: (id: string) => Promise<void>;
  startGoogleAuth: (loginHint?: string) => {
    done: Promise<Account>;
    cancel: () => void;
  };
  removeAccount: (id: string) => Promise<void>;
  syncNow: () => Promise<SyncState>;
  updatePreferences: (input: Preferences) => Promise<Preferences>;
  updateGoogleOAuthConfiguration: (
    clientId: string,
    clientSecret?: string,
  ) => Promise<OAuthConfiguration>;
  importOAuthClientFile: (contents: string) => Promise<OAuthConfiguration>;
  cliInfo: () => Promise<CLIInfo>;
  installCli: () => Promise<CLIInfo>;
  openUrl: (url: string) => Promise<void>;
  appVersion: () => Promise<string>;
  on: <K extends keyof AppEvents>(
    name: K,
    handler: (data: AppEvents[K]) => void,
  ) => () => void;
};
