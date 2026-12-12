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
  /** 'pass': Gmail confirmed that the mail comes from the From address. */
  senderCheck?: string;
};

export type Thread = {
  accountId: string;
  threadId: string;
  subject: string;
  messages: readonly Message[];
  labelIds: readonly string[];
  /** Why content that is missing couldn't be downloaded. */
  error?: string;
};

export type SearchPage = {
  threads: readonly ThreadSummary[];
  /** Gmail has more results than were asked for. */
  more: boolean;
  /** Accounts searched only in the mail stored here, and why. */
  local: readonly { accountId: string; message: string }[];
};

export type ThreadRef = { accountId: string; threadId: string };
export type MessageRef = { accountId: string; messageId: string };

export type AttachmentInput = {
  name: string;
  mimeType: string;
  data?: string;
  path?: string;
  size?: number;
  // An attachment of a received message or draft, when forwarding or
  // reopening a draft.
  accountId?: string;
  messageId?: string;
  attachmentId?: string;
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
  /** Addresses, in lower case, whose mail may load images and run scripts. */
  allowedSenders: readonly string[];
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
  /** The link at installPath points to a file that is gone. */
  broken: boolean;
  /** installPath holds a file Clay Mail didn't put there. */
  blocked: boolean;
  database: string;
};

/** Where a notification click should take the user. */
export type OpenTarget =
  | { kind: 'message'; accountId: string; threadId: string }
  | { kind: 'inbox'; accountId?: string }
  | { kind: 'queue'; id?: string }
  | { kind: 'drafts' }
  /** A mailto link is waiting: see launchLink. */
  | { kind: 'compose' };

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
  /** Finds up to limit messages an account. */
  search: (
    accountId: string,
    query: string,
    limit: number,
  ) => Promise<SearchPage>;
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
  /** Deletes what the conversations have in Trash or Spam ('' for both). */
  deleteForever: (
    threads: readonly ThreadRef[],
    labelId: string,
  ) => Promise<void>;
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
  /** Sends the given revision; refused when the agent changed it since. */
  approveQueueItem: (id: string, revision: number) => Promise<number>;
  openQueueAttachment: (id: string, path: string) => Promise<void>;
  rejectQueueItem: (id: string, feedback: string) => Promise<QueueItem>;
  updateQueueItem: (
    id: string,
    revision: number,
    input: QueueInput,
  ) => Promise<QueueItem>;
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
  cacheSize: () => Promise<number>;
  clearCache: () => Promise<void>;
  /** Returns the new list of allowed senders. */
  setSenderAllowed: (
    email: string,
    allowed: boolean,
  ) => Promise<readonly string[]>;
  openUrl: (url: string) => Promise<void>;
  /** The mailto link the app was opened with, once. */
  launchLink: () => Promise<string>;
  appVersion: () => Promise<string>;
  on: <K extends keyof AppEvents>(
    name: K,
    handler: (data: AppEvents[K]) => void,
  ) => () => void;
};
