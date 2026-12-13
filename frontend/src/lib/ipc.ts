import { Events } from '@wailsio/runtime';
import * as Service from '../../bindings/github.com/Jishnu-Prasad888/clay-mail/mailservice';
import type {
  Account,
  Address,
  AppSnapshot,
  CLIInfo,
  IpcClient,
  OAuthConfiguration,
  Preferences,
  QueueItem,
  SearchPage,
  SyncState,
  Thread,
  ThreadPage,
} from '../domain';
import { createDemoClient } from './demo';

/** Reads a picked file as standard base64. */
export async function fileToBase64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

// Bindings return generated model classes; the app works with plain types of
// the same shape.
const as = <T>(promise: PromiseLike<unknown>): Promise<T> =>
  Promise.resolve(promise) as Promise<T>;
const done = (promise: PromiseLike<unknown>): Promise<void> =>
  Promise.resolve(promise).then(() => undefined);
const list = <T>(promise: PromiseLike<unknown>): Promise<T[]> =>
  Promise.resolve(promise).then((value) => (value ?? []) as T[]);

export function createWailsClient(): IpcClient {
  return {
    bootstrap: () => as<AppSnapshot>(Service.Bootstrap()),
    listThreads: (query) => as<ThreadPage>(Service.ListThreads(query)),
    loadOlder: (accountId, labelId) =>
      as<boolean>(Service.LoadOlder(accountId, labelId)),
    search: (accountId, query, limit) =>
      as<SearchPage>(Service.Search(accountId, query, limit)),
    getThread: (accountId, threadId) =>
      as<Thread>(Service.GetThread(accountId, threadId)),
    contacts: (query) => list<Address>(Service.Contacts(query)),
    modifyThreads: (threads, add, remove) =>
      as<number>(Service.ModifyThreads([...threads], [...add], [...remove])),
    modifyMessages: (messages, add, remove) =>
      as<number>(Service.ModifyMessages([...messages], [...add], [...remove])),
    starThread: (thread, starred) => done(Service.StarThread(thread, starred)),
    trashThreads: (threads) => as<number>(Service.TrashThreads([...threads])),
    untrashThreads: (threads) =>
      as<number>(Service.UntrashThreads([...threads])),
    deleteForever: (threads, labelId) =>
      done(Service.DeleteForever([...threads], labelId)),
    undo: (token) => done(Service.Undo(token)),
    send: (input) => as<number>(Service.Send(input)),
    saveDraft: (input) => as<string>(Service.SaveDraft(input)),
    discardDraft: (accountId, draftId) =>
      done(Service.DiscardDraft(accountId, draftId)),
    saveAttachment: (accountId, messageId, attachmentId, filename) =>
      as<string>(
        Service.SaveAttachment(accountId, messageId, attachmentId, filename),
      ),
    openPath: (path) => done(Service.OpenPath(path)),
    listQueue: (statuses) => list<QueueItem>(Service.ListQueue([...statuses])),
    approveQueueItem: (id, revision) =>
      as<number>(Service.ApproveQueueItem(id, revision)),
    openQueueAttachment: (id, path) =>
      done(Service.OpenQueueAttachment(id, path)),
    rejectQueueItem: (id, feedback) =>
      as<QueueItem>(Service.RejectQueueItem(id, feedback)),
    updateQueueItem: (id, revision, input) =>
      as<QueueItem>(Service.UpdateQueueItem(id, revision, input)),
    requeueItem: (id) => as<QueueItem>(Service.RequeueItem(id)),
    discardQueueItem: (id) => as<QueueItem>(Service.DiscardQueueItem(id)),
    restoreQueueItem: (id) => as<QueueItem>(Service.RestoreQueueItem(id)),
    deleteQueueItem: (id) => done(Service.DeleteQueueItem(id)),
    startGoogleAuth: (loginHint = '') => {
      const call = Service.StartGoogleAuth(loginHint);
      return {
        done: as<Account>(call),
        cancel: () => {
          void call.cancel();
          void Service.CancelGoogleAuth();
        },
      };
    },
    removeAccount: (id) => done(Service.RemoveAccount(id)),
    syncNow: () => as<SyncState>(Service.SyncNow()),
    updatePreferences: (input) =>
      as<Preferences>(Service.UpdatePreferences(input as never)),
    updateGoogleOAuthConfiguration: (clientId, clientSecret = '') =>
      as<OAuthConfiguration>(
        Service.UpdateGoogleOAuthConfiguration(clientId, clientSecret),
      ),
    importOAuthClientFile: (contents) =>
      as<OAuthConfiguration>(Service.ImportOAuthClientFile(contents)),
    cliInfo: () => as<CLIInfo>(Service.CLIInfo()),
    installCli: () => as<CLIInfo>(Service.InstallCLI()),
    cacheSize: () => as<number>(Service.CacheSize()),
    clearCache: () => done(Service.ClearCache()),
    setSenderAllowed: (email, allowed) =>
      as<readonly string[]>(Service.SetSenderAllowed(email, allowed)),
    openUrl: (url) => done(Service.OpenURL(url)),
    launchLink: () => as<string>(Service.LaunchLink()),
    appVersion: () => as<string>(Service.AppVersion()),
    on: (name, handler) =>
      Events.On(name, (event: { data: unknown }) => {
        handler(event.data as never);
      }),
  };
}

type BridgeWindow = Window & {
  webkit?: { messageHandlers?: unknown };
  chrome?: { webview?: unknown };
};

/** True when running inside the desktop app's webview. */
function hasNativeBridge(): boolean {
  const w = window as BridgeWindow;
  return Boolean(w.webkit?.messageHandlers ?? w.chrome?.webview);
}

export const isDemo =
  new URLSearchParams(window.location.search).has('demo') ||
  (import.meta.env.DEV && !hasNativeBridge());

export const ipc: IpcClient = isDemo
  ? createDemoClient(
      new URLSearchParams(window.location.search).get('demo') === 'first-run',
    )
  : createWailsClient();
