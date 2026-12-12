import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  Account,
  AppSnapshot,
  ComposeInput,
  Label,
  Message,
  OpenTarget,
  Preferences,
  QueueItem,
  QueueInput,
  QueueStatus,
  Thread,
  ThreadRef,
  ThreadSummary,
} from './domain';
import { Composer } from './components/Composer';
import { LoadingState } from './components/LoadingState';
import { ConfirmDialog } from './components/Prompts';
import { QueuePage } from './components/QueuePage';
import { SettingsPage } from './components/SettingsPage';
import { ShortcutsDialog } from './components/ShortcutsDialog';
import { Sidebar, type QueueTab, type View } from './components/Sidebar';
import { ThreadList, type ThreadAction } from './components/ThreadList';
import { threadKey } from './lib/threads';
import { ThreadView, type ReplyMode } from './components/ThreadView';
import { TopBar } from './components/TopBar';
import {
  Onboarding,
  ReauthBanner,
  SignInDialog,
} from './components/signin/SignIn';
import { useSignIn } from './components/signin/useSignIn';
import { Snackbar } from './components/ui/Snackbar';
import { resolveTheme, useAppearance } from './hooks/useAppearance';
import { useMediaQuery } from './hooks/useMediaQuery';
import { useToasts } from './hooks/useToasts';
import {
  editDraft,
  newDraft,
  replyDraft,
  type ComposeDraft,
} from './lib/compose';
import { errorMessage } from './lib/error';
import { ipc } from './lib/ipc';
import { FOLDERS, labelCount, labelName } from './lib/labels';
import { htmlToText } from './lib/text';

const PAGE_SIZE = 50;
const MAX_COMPOSERS = 3;
const QUEUE_STATUSES: Record<QueueTab, QueueStatus[]> = {
  pending: ['pending', 'sending'],
  rejected: ['rejected'],
  history: ['sent', 'discarded'],
};

type ListState = {
  threads: readonly ThreadSummary[];
  total: number;
  moreRemote: boolean;
  loading: boolean;
};

type OpenThread = { accountId: string; threadId: string };

const refOf = (t: { accountId: string; threadId: string }): ThreadRef => ({
  accountId: t.accountId,
  threadId: t.threadId,
});

function useSystemDark() {
  const [dark, setDark] = useState(
    () => window.matchMedia('(prefers-color-scheme: dark)').matches,
  );
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setDark(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return dark;
}

function toInput(draft: ComposeDraft): ComposeInput {
  return {
    accountId: draft.accountId,
    to: draft.to,
    cc: draft.cc,
    bcc: draft.bcc,
    subject: draft.subject,
    html: draft.html,
    text: htmlToText(draft.html),
    attachments: draft.attachments,
    threadId: draft.threadId,
    inReplyTo: draft.inReplyTo,
    references: draft.references,
    draftId: draft.draftId,
  };
}

/** Where a thread leaves the current list after an action. */
function leavesView(action: ThreadAction, labelId: string): boolean {
  switch (action) {
    case 'archive':
      return labelId === 'INBOX';
    case 'inbox':
    case 'untrash':
    case 'notspam':
      return labelId === 'TRASH' || labelId === 'SPAM';
    case 'trash':
    case 'spam':
    case 'delete':
      return true;
    case 'read':
      return labelId === 'UNREAD';
    case 'unstar':
      return labelId === 'STARRED';
    case 'unimportant':
      return labelId === 'IMPORTANT';
    default:
      return false;
  }
}

const ACTION_DONE: Partial<Record<ThreadAction, [string, string]>> = {
  archive: ['Conversation archived', 'conversations archived'],
  inbox: ['Conversation moved to Inbox', 'conversations moved to Inbox'],
  trash: ['Conversation moved to Trash', 'conversations moved to Trash'],
  untrash: ['Conversation moved to Inbox', 'conversations moved to Inbox'],
  spam: ['Conversation marked as spam', 'conversations marked as spam'],
  notspam: ['Conversation moved to Inbox', 'conversations moved to Inbox'],
  read: ['Conversation marked as read', 'conversations marked as read'],
  unread: ['Conversation marked as unread', 'conversations marked as unread'],
  important: ['Marked as important', 'conversations marked as important'],
  unimportant: [
    'Marked as not important',
    'conversations marked as not important',
  ],
};

export function App() {
  const [snapshot, setSnapshot] = useState<AppSnapshot>();
  const [bootError, setBootError] = useState<string>();
  const [onboarded, setOnboarded] = useState(false);
  const [version, setVersion] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  // The list and a readable email need about 800px side by side. With less
  // room the conversation takes the whole area, as with the split turned off.
  const tooNarrow = useMediaQuery(
    `(max-width: ${sidebarOpen ? '1079' : '829'}px)`,
  );
  const [view, setView] = useState<View>({
    page: 'mail',
    accountId: '',
    labelId: 'INBOX',
  });
  const [scope, setScope] = useState('');
  const [offset, setOffset] = useState(0);
  const [list, setList] = useState<ListState>({
    threads: [],
    total: 0,
    moreRemote: false,
    loading: true,
  });
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [cursor, setCursor] = useState(0);
  const [open, setOpen] = useState<OpenThread>();
  const [thread, setThread] = useState<Thread>();
  const [threadLoading, setThreadLoading] = useState(false);
  const [threadError, setThreadError] = useState<string>();
  const [composers, setComposers] = useState<ComposeDraft[]>([]);
  const [savingDrafts, setSavingDrafts] = useState<ReadonlySet<number>>(
    new Set(),
  );
  const [savedDrafts, setSavedDrafts] = useState<ReadonlyMap<number, number>>(
    new Map(),
  );
  const [queueItems, setQueueItems] = useState<QueueItem[]>([]);
  const [queueLoading, setQueueLoading] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [focusSearch, setFocusSearch] = useState(0);
  const [confirmDelete, setConfirmDelete] = useState<readonly ThreadRef[]>();
  const [reconnecting, setReconnecting] = useState<string>();
  const { toast, show, hide } = useToasts();
  const systemDark = useSystemDark();

  const preferences = snapshot?.preferences;
  useAppearance(preferences);
  const dark = preferences
    ? resolveTheme(preferences.theme, systemDark) === 'dark'
    : systemDark;
  const accounts = useMemo(() => snapshot?.accounts ?? [], [snapshot]);
  const labels = useMemo(() => snapshot?.labels ?? [], [snapshot]);

  const fail = useCallback(
    (reason: unknown, fallback = 'Something went wrong.') =>
      show(errorMessage(reason, fallback), { duration: 8000 }),
    [show],
  );

  // ---- Boot & snapshot -----------------------------------------------------
  const refreshSnapshot = useCallback(
    () =>
      ipc.bootstrap().then(
        (next) => {
          setSnapshot(next);
          setBootError(undefined);
        },
        (reason: unknown) =>
          setBootError(errorMessage(reason, 'Clay Mail could not start.')),
      ),
    [],
  );
  useEffect(() => {
    void refreshSnapshot();
    void ipc.appVersion().then(setVersion, () => undefined);
  }, [refreshSnapshot]);

  // The newest state, for event handlers and keyboard shortcuts.
  const live = useRef({
    view,
    open,
    thread,
    list,
    cursor,
    selected,
    composers,
    snapshot,
    offset,
    compose: (): void => undefined,
  });
  useEffect(() => {
    live.current = {
      ...live.current,
      view,
      open,
      thread,
      list,
      cursor,
      selected,
      composers,
      snapshot,
      offset,
    };
  });

  // ---- Lists ---------------------------------------------------------------
  const listRequest = useRef(0);
  // Loaders never set state before their first await: callers that want a
  // spinner set it themselves (see go and paging).
  const loadList = useCallback(() => {
    const current = live.current.view;
    if (current.page !== 'mail' && current.page !== 'search')
      return Promise.resolve();
    const request = ++listRequest.current;
    const fetched =
      current.page === 'mail'
        ? ipc.listThreads({
            accountId: current.accountId,
            labelId: current.labelId,
            offset: live.current.offset,
            limit: PAGE_SIZE,
          })
        : ipc.search(current.accountId, current.query).then((found) => ({
            threads: found,
            total: found.length,
            moreRemote: false,
          }));
    return fetched.then(
      (page) => {
        if (request !== listRequest.current) return;
        setList({
          threads: page.threads,
          total: page.total,
          moreRemote: page.moreRemote,
          loading: false,
        });
      },
      (reason: unknown) => {
        if (request !== listRequest.current) return;
        setList((l) => ({ ...l, loading: false }));
        fail(reason, 'Could not load mail.');
      },
    );
  }, [fail]);

  const viewKey =
    view.page === 'mail'
      ? `mail:${view.accountId}:${view.labelId}`
      : view.page === 'search'
        ? `search:${view.accountId}:${view.query}`
        : view.page;
  useEffect(() => {
    if (view.page === 'mail' || view.page === 'search') void loadList();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- viewKey stands for view
  }, [viewKey, offset, loadList]);

  // ---- Thread --------------------------------------------------------------
  const threadRequest = useRef(0);
  // The conversation on screen, known as soon as it is opened. A background
  // refresh may still hold the one before it and must not load that back.
  const opened = useRef<OpenThread>(undefined);
  const loadThread = useCallback(async (target: OpenThread, quiet = false) => {
    if (
      quiet &&
      (opened.current?.accountId !== target.accountId ||
        opened.current.threadId !== target.threadId)
    )
      return;
    const request = ++threadRequest.current;
    if (!quiet) {
      setThreadLoading(true);
      setThreadError(undefined);
    }
    try {
      const next = await ipc.getThread(target.accountId, target.threadId);
      if (request !== threadRequest.current) return;
      setThread(next);
    } catch (reason) {
      if (request !== threadRequest.current) return;
      if (!quiet) {
        setThread(undefined);
        setThreadError(
          errorMessage(reason, 'Could not open the conversation.'),
        );
      }
    } finally {
      if (request === threadRequest.current) setThreadLoading(false);
    }
  }, []);

  // Leaving a conversation drops a reply nobody typed in; one with changes
  // stays, as a window.
  const dropUntouchedReplies = useCallback((next?: OpenThread) => {
    setComposers((current) => {
      const kept = current.filter(
        (c) =>
          !c.inline ||
          c.draftId !== undefined ||
          dirty.current.has(c.key) ||
          (c.threadId === next?.threadId && c.accountId === next?.accountId),
      );
      return kept.length === current.length ? current : kept;
    });
  }, []);

  const closeThread = useCallback(() => {
    threadRequest.current++;
    opened.current = undefined;
    dropUntouchedReplies();
    setOpen(undefined);
    setThread(undefined);
    setThreadError(undefined);
  }, [dropUntouchedReplies]);

  // ---- Queue ---------------------------------------------------------------
  const queueRequest = useRef(0);
  const loadQueue = useCallback(() => {
    const current = live.current.view;
    if (current.page !== 'queue') return Promise.resolve();
    const request = ++queueRequest.current;
    return ipc
      .listQueue(QUEUE_STATUSES[current.tab])
      .then(
        (items) => {
          if (request === queueRequest.current) setQueueItems(items);
        },
        (reason: unknown) => fail(reason, 'Could not load the approval queue.'),
      )
      .finally(() => {
        if (request === queueRequest.current) setQueueLoading(false);
      });
  }, [fail]);
  const queueTab = view.page === 'queue' ? view.tab : undefined;
  useEffect(() => {
    if (queueTab) void loadQueue();
  }, [queueTab, loadQueue]);

  // ---- Navigation ----------------------------------------------------------
  const go = useCallback(
    (next: View) => {
      setView(next);
      setOffset(0);
      setSelected(new Set());
      setCursor(0);
      closeThread();
      if (next.page === 'mail' || next.page === 'search')
        setList((l) => ({ ...l, loading: true }));
      if (next.page === 'queue') setQueueLoading(true);
      if (next.page === 'mail' && next.labelId === 'INBOX')
        setScope(next.accountId);
    },
    [closeThread],
  );

  const openSummary = useCallback(
    (summary: ThreadSummary | OpenThread, index?: number) => {
      const target = {
        accountId: summary.accountId,
        threadId: summary.threadId,
      };
      if (index !== undefined) setCursor(index);
      opened.current = target;
      dropUntouchedReplies(target);
      setOpen(target);
      setThread(undefined);
      void loadThread(target);
      const prefs = live.current.snapshot?.preferences;
      if (
        'unread' in summary &&
        summary.unread &&
        prefs?.markReadOnOpen !== false
      ) {
        void ipc.modifyThreads([target], [], ['UNREAD']).then(
          () => loadList(),
          () => undefined,
        );
      }
    },
    [loadThread, loadList, dropUntouchedReplies],
  );

  const openTarget = useCallback(
    (target: OpenTarget) => {
      if (target.kind === 'message') {
        go({ page: 'mail', accountId: '', labelId: 'INBOX' });
        openSummary({ accountId: target.accountId, threadId: target.threadId });
        void ipc
          .modifyThreads(
            [{ accountId: target.accountId, threadId: target.threadId }],
            [],
            ['UNREAD'],
          )
          .catch(() => undefined);
      } else if (target.kind === 'inbox') {
        go({
          page: 'mail',
          accountId: target.accountId ?? '',
          labelId: 'INBOX',
        });
      } else if (target.kind === 'queue') {
        go({ page: 'queue', tab: 'pending', id: target.id });
      } else {
        go({ page: 'mail', accountId: '', labelId: 'DRAFT' });
      }
    },
    [go, openSummary],
  );

  // ---- Events from the backend ----------------------------------------------
  useEffect(() => {
    const offs = [
      ipc.on('data-changed', (scopes) => {
        if (
          scopes.some(
            (s) =>
              s === 'accounts' ||
              s === 'labels' ||
              s === 'queue' ||
              s === 'messages',
          )
        )
          void refreshSnapshot();
        if (scopes.includes('messages')) {
          void loadList();
          const current = live.current.open;
          if (current) void loadThread(current, true);
        }
        if (scopes.includes('queue')) void loadQueue();
      }),
      ipc.on('sync-state-changed', (syncState) =>
        setSnapshot((s) => (s ? { ...s, syncState } : s)),
      ),
      ipc.on('app-error', (message) => show(message, { duration: 8000 })),
      ipc.on('open-target', openTarget),
      ipc.on('tray-action', (action) => {
        if (action === 'compose') live.current.compose();
        else if (action === 'queue') go({ page: 'queue', tab: 'pending' });
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [refreshSnapshot, loadList, loadThread, loadQueue, show, openTarget, go]);

  // ---- Undo ------------------------------------------------------------------
  const lastUndo = useRef<{ token: number; after?: () => void }>(undefined);
  const undo = useCallback(
    (token: number, after?: () => void) => {
      if (lastUndo.current?.token === token) lastUndo.current = undefined;
      ipc
        .undo(token)
        .then(() => {
          show('Action undone');
          after?.();
          void loadList();
          void loadQueue();
        })
        .catch((reason: unknown) => fail(reason, 'Too late to undo.'));
    },
    [show, fail, loadList, loadQueue],
  );
  const offerUndo = useCallback(
    (message: string, token: number, after?: () => void) => {
      if (token > 0) lastUndo.current = { token, after };
      show(
        message,
        token > 0
          ? { action: { label: 'Undo', run: () => undo(token, after) } }
          : {},
      );
    },
    [show, undo],
  );

  // ---- Thread actions ---------------------------------------------------------
  const runAction = useCallback(
    async (
      action: ThreadAction,
      targets: readonly ThreadSummary[] | readonly ThreadRef[],
    ) => {
      if (targets.length === 0) return;
      if (action === 'delete') {
        setConfirmDelete(targets.map(refOf));
        return;
      }
      const refs = targets.map(refOf);
      const current = live.current;
      const labelId = current.view.page === 'mail' ? current.view.labelId : '';
      try {
        let token = 0;
        switch (action) {
          case 'archive':
            token = await ipc.modifyThreads(refs, [], ['INBOX']);
            break;
          case 'inbox':
            token =
              labelId === 'TRASH'
                ? await ipc.untrashThreads(refs)
                : await ipc.modifyThreads(refs, ['INBOX'], ['SPAM']);
            break;
          case 'trash':
            token = await ipc.trashThreads(refs);
            break;
          case 'untrash':
            token = await ipc.untrashThreads(refs);
            break;
          case 'spam':
            token = await ipc.modifyThreads(refs, ['SPAM'], ['INBOX']);
            break;
          case 'notspam':
            token = await ipc.modifyThreads(refs, ['INBOX'], ['SPAM']);
            break;
          case 'read':
            token = await ipc.modifyThreads(refs, [], ['UNREAD']);
            break;
          case 'unread':
            token = await ipc.modifyThreads(refs, ['UNREAD'], []);
            break;
          case 'star':
          case 'unstar':
            if (refs.length === 1)
              await ipc.starThread(refs[0], action === 'star');
            else
              token = await ipc.modifyThreads(
                refs,
                action === 'star' ? ['STARRED'] : [],
                action === 'star' ? [] : ['STARRED'],
              );
            break;
          case 'important':
            token = await ipc.modifyThreads(refs, ['IMPORTANT'], []);
            break;
          case 'unimportant':
            token = await ipc.modifyThreads(refs, [], ['IMPORTANT']);
            break;
        }
        const done = ACTION_DONE[action];
        if (done)
          offerUndo(
            refs.length === 1 ? done[0] : `${String(refs.length)} ${done[1]}`,
            token,
          );
        setSelected(new Set());
        // Leave the conversation when it no longer belongs to this list, or
        // when it was marked unread (Gmail goes back to the list).
        const openKey = current.open ? threadKey(current.open) : undefined;
        if (
          openKey &&
          refs.some((r) => threadKey(r) === openKey) &&
          (leavesView(action, labelId) || action === 'unread')
        ) {
          closeThread();
        }
        void loadList();
        if (current.open && !leavesView(action, labelId))
          void loadThread(current.open, true);
      } catch (reason) {
        fail(reason);
      }
    },
    [offerUndo, closeThread, loadList, loadThread, fail],
  );

  const deleteForever = useCallback(
    async (targets: readonly ThreadRef[]) => {
      try {
        await ipc.deleteForever(targets.map(refOf));
        show(
          targets.length === 1
            ? 'Conversation deleted forever'
            : `${String(targets.length)} conversations deleted forever`,
        );
        setSelected(new Set());
        const openKey = live.current.open
          ? threadKey(live.current.open)
          : undefined;
        if (openKey && targets.some((t) => threadKey(t) === openKey))
          closeThread();
        void loadList();
      } catch (reason) {
        fail(reason);
      }
    },
    [show, closeThread, loadList, fail],
  );

  const labelThreads = useCallback(
    async (targets: readonly ThreadRef[], label: Label, add: boolean) => {
      try {
        const token = await ipc.modifyThreads(
          targets.map(refOf),
          add ? [label.id] : [],
          add ? [] : [label.id],
        );
        offerUndo(
          add ? `Labeled “${label.name}”` : `Removed from “${label.name}”`,
          token,
        );
        void loadList();
      } catch (reason) {
        fail(reason);
      }
    },
    [offerUndo, loadList, fail],
  );

  // ---- Compose -----------------------------------------------------------------
  const saveTimers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const dirty = useRef(new Set<number>());
  const defaultAccount = useCallback((): Account | undefined => {
    const s = live.current.snapshot;
    if (!s) return undefined;
    const v = live.current.view;
    const scoped = v.page === 'mail' || v.page === 'search' ? v.accountId : '';
    return (
      s.accounts.find((a) => a.id === scoped) ??
      s.accounts.find((a) => a.id === s.preferences.defaultAccountId) ??
      s.accounts.at(0)
    );
  }, []);

  const openComposer = useCallback(
    (draft: ComposeDraft) => {
      setComposers((current) => {
        if (draft.draftId) {
          const existing = current.find((c) => c.draftId === draft.draftId);
          if (existing) return current;
        }
        const next = [...current, draft];
        if (next.length > MAX_COMPOSERS) {
          show('Close a message before opening another.');
          return current;
        }
        return next;
      });
    },
    [show],
  );

  const compose = useCallback(
    (to: string[] = []) => {
      const account = defaultAccount();
      if (!account) {
        show('Add a Google account first.');
        return;
      }
      openComposer(
        newDraft(
          account.id,
          live.current.snapshot?.preferences.signatures[account.id],
          to,
        ),
      );
    },
    [defaultAccount, openComposer, show],
  );

  useEffect(() => {
    live.current.compose = () => compose();
  });

  const reply = useCallback(
    (message: Message, mode: ReplyMode) => {
      const account = live.current.snapshot?.accounts.find(
        (a) => a.id === message.accountId,
      );
      if (!account) return;
      // One reply at a time is written inside a conversation; another reply
      // to the same conversation while one is open opens as a window.
      const inlineTaken = live.current.composers.some(
        (c) =>
          c.inline &&
          c.threadId === message.threadId &&
          c.accountId === message.accountId,
      );
      openComposer({
        ...replyDraft(
          message,
          mode,
          account,
          live.current.snapshot?.preferences.signatures[account.id],
        ),
        inline: !inlineTaken,
      });
    },
    [openComposer],
  );

  const forgetComposer = useCallback((key: number) => {
    const timer = saveTimers.current.get(key);
    if (timer) clearTimeout(timer);
    saveTimers.current.delete(key);
    dirty.current.delete(key);
    setComposers((current) => current.filter((c) => c.key !== key));
  }, []);

  const saveDraftNow = useCallback(
    async (draft: ComposeDraft): Promise<string | undefined> => {
      setSavingDrafts((s) => new Set(s).add(draft.key));
      try {
        const draftId = await ipc.saveDraft(toInput(draft));
        setComposers((current) =>
          current.map((c) => (c.key === draft.key ? { ...c, draftId } : c)),
        );
        setSavedDrafts((m) => new Map(m).set(draft.key, Date.now()));
        return draftId;
      } catch (reason) {
        fail(reason, 'Could not save the draft.');
        return undefined;
      } finally {
        setSavingDrafts((s) => {
          const next = new Set(s);
          next.delete(draft.key);
          return next;
        });
      }
    },
    [fail],
  );

  const changeComposer = useCallback(
    (draft: ComposeDraft) => {
      dirty.current.add(draft.key);
      setComposers((current) =>
        current.map((c) => (c.key === draft.key ? draft : c)),
      );
      const timers = saveTimers.current;
      const existing = timers.get(draft.key);
      if (existing) clearTimeout(existing);
      timers.set(
        draft.key,
        setTimeout(() => {
          timers.delete(draft.key);
          const latest = live.current.composers.find(
            (c) => c.key === draft.key,
          );
          if (latest) void saveDraftNow(latest);
        }, 4000),
      );
    },
    [saveDraftNow],
  );

  const sendComposer = useCallback(
    async (draft: ComposeDraft) => {
      forgetComposer(draft.key);
      try {
        const token = await ipc.send(toInput(draft));
        const seconds = live.current.snapshot?.preferences.undoSendSeconds ?? 0;
        show(seconds > 0 ? 'Sending…' : 'Message sent', {
          duration: seconds > 0 ? seconds * 1000 : undefined,
          action:
            seconds > 0 && token > 0
              ? {
                  label: 'Undo',
                  run: () =>
                    undo(token, () => {
                      openComposer({ ...draft, key: Date.now() });
                      show('Sending undone');
                    }),
                }
              : undefined,
        });
      } catch (reason) {
        openComposer(draft);
        fail(reason, 'Could not send the message.');
      }
    },
    [forgetComposer, show, undo, openComposer, fail],
  );

  const closeComposer = useCallback(
    (draft: ComposeDraft) => {
      const changed = dirty.current.has(draft.key);
      forgetComposer(draft.key);
      if (changed) {
        void saveDraftNow(draft).then((id) => id && show('Draft saved'));
      }
    },
    [forgetComposer, saveDraftNow, show],
  );

  const discardComposer = useCallback(
    (draft: ComposeDraft) => {
      forgetComposer(draft.key);
      const latestId =
        live.current.composers.find((c) => c.key === draft.key)?.draftId ??
        draft.draftId;
      if (latestId) {
        ipc
          .discardDraft(draft.accountId, latestId)
          .then(() => {
            show('Draft discarded');
            void loadList();
          })
          .catch((reason: unknown) =>
            fail(reason, 'Could not discard the draft.'),
          );
      } else show('Draft discarded');
    },
    [forgetComposer, show, loadList, fail],
  );

  // Opening a conversation that is only a draft goes straight to the editor.
  const openFromList = useCallback(
    (summary: ThreadSummary) => {
      const index = live.current.list.threads.indexOf(summary);
      if (summary.draftId && summary.count === 1) {
        setCursor(index);
        void ipc
          .getThread(summary.accountId, summary.threadId)
          .then((t) => {
            const message =
              t.messages.find((m) => m.draftId) ?? t.messages.at(-1);
            if (message) openComposer(editDraft(message));
          })
          .catch((reason: unknown) =>
            fail(reason, 'Could not open the draft.'),
          );
        return;
      }
      openSummary(summary, index);
    },
    [openSummary, openComposer, fail],
  );

  // ---- Queue actions --------------------------------------------------------------
  const queueSelectNext = useCallback((item: QueueItem) => {
    const current = live.current.view;
    if (current.page !== 'queue') return;
    setQueueItems((items) => {
      const index = items.findIndex((i) => i.id === item.id);
      const rest = items.filter((i) => i.id !== item.id);
      const nextId = rest.length
        ? rest[Math.min(Math.max(index, 0), rest.length - 1)].id
        : undefined;
      setView({ ...current, id: nextId });
      return rest;
    });
  }, []);

  const approve = useCallback(
    async (item: QueueItem) => {
      try {
        const token = await ipc.approveQueueItem(item.id);
        queueSelectNext(item);
        offerUndo(`Sending “${item.subject || '(no subject)'}”`, token);
        void refreshSnapshot();
      } catch (reason) {
        fail(reason, 'Could not send the draft.');
        void loadQueue();
      }
    },
    [queueSelectNext, offerUndo, refreshSnapshot, loadQueue, fail],
  );

  const queueOp = useCallback(
    async (
      op: () => Promise<unknown>,
      item: QueueItem,
      message: string,
      action?: { label: string; run: () => void },
    ) => {
      try {
        await op();
        queueSelectNext(item);
        show(message, action ? { action } : {});
        void refreshSnapshot();
        void loadQueue();
      } catch (reason) {
        fail(reason);
        void loadQueue();
      }
    },
    [queueSelectNext, show, refreshSnapshot, loadQueue, fail],
  );

  const saveQueueItem = useCallback(
    async (item: QueueItem, input: QueueInput, then?: 'send' | 'requeue') => {
      try {
        const saved = await ipc.updateQueueItem(item.id, input);
        if (then === 'send') await approve(saved);
        else if (then === 'requeue')
          await queueOp(
            () => ipc.requeueItem(item.id),
            saved,
            'Returned to the approval queue',
          );
        else {
          show('Changes saved');
          void loadQueue();
        }
      } catch (reason) {
        fail(reason, 'Could not save your changes.');
      }
    },
    [approve, queueOp, show, loadQueue, fail],
  );

  const openQueueThread = useCallback(
    (item: QueueItem) => {
      if (!item.threadId) return;
      go({ page: 'mail', accountId: item.accountId, labelId: 'ALL' });
      openSummary({ accountId: item.accountId, threadId: item.threadId });
    },
    [go, openSummary],
  );

  // ---- Preferences & accounts ---------------------------------------------------------
  const updatePreferences = useCallback(
    (patch: Partial<Preferences>) => {
      const s = live.current.snapshot;
      if (!s) return;
      const previous = s.preferences;
      const next = { ...previous, ...patch };
      setSnapshot((current) =>
        current ? { ...current, preferences: next } : current,
      );
      ipc
        .updatePreferences(next)
        .then((saved) =>
          setSnapshot((current) =>
            current ? { ...current, preferences: saved } : current,
          ),
        )
        .catch((reason: unknown) => {
          setSnapshot((current) =>
            current ? { ...current, preferences: previous } : current,
          );
          fail(reason, 'Could not save the setting.');
        });
    },
    [fail],
  );

  const signIn = useSignIn((account) => {
    void refreshSnapshot();
    show(`${account.email} is connected`);
  });
  const startSignIn = useCallback(
    (account?: Account) => {
      setReconnecting(account?.email);
      signIn.start(account?.email);
    },
    [signIn],
  );
  const removeAccount = useCallback(
    (account: Account) => {
      ipc
        .removeAccount(account.id)
        .then(() => {
          show(`${account.email} removed`);
          if (scope === account.id)
            go({ page: 'mail', accountId: '', labelId: 'INBOX' });
          void refreshSnapshot();
        })
        .catch((reason: unknown) =>
          fail(reason, 'Could not remove the account.'),
        );
    },
    [show, scope, go, refreshSnapshot, fail],
  );
  const syncNow = useCallback(() => {
    ipc
      .syncNow()
      .then((syncState) => {
        setSnapshot((s) => (s ? { ...s, syncState } : s));
        void loadList();
      })
      .catch((reason: unknown) => fail(reason, 'Sync failed.'));
  }, [loadList, fail]);

  const downloadAttachment = useCallback(
    (message: Message, attachmentId: string, filename: string) => {
      show(`Downloading ${filename}…`);
      ipc
        .saveAttachment(message.accountId, message.id, attachmentId, filename)
        .then((path) =>
          show(`Saved to ${path}`, {
            action: { label: 'Open', run: () => void ipc.openPath(path) },
          }),
        )
        .catch((reason: unknown) =>
          fail(reason, 'Could not download the attachment.'),
        );
    },
    [show, fail],
  );
  const openLink = useCallback(
    (url: string) => {
      if (url.toLowerCase().startsWith('mailto:')) {
        const address = decodeURIComponent(url.slice(7).split('?')[0]);
        compose(address ? [address] : []);
        return;
      }
      void ipc.openUrl(url).catch((reason: unknown) => fail(reason));
    },
    [compose, fail],
  );

  // ---- Keyboard shortcuts --------------------------------------------------------------
  const shortcutsEnabled = preferences?.keyboardShortcuts ?? true;
  useEffect(() => {
    if (!shortcutsEnabled) return;
    let pendingG = 0;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (
        target?.closest(
          'input, textarea, select, [contenteditable="true"], [role="dialog"], .composer',
        )
      )
        return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const s = live.current;
      const key = event.key;
      const handled = () => event.preventDefault();

      if (pendingG && Date.now() - pendingG < 1500) {
        pendingG = 0;
        const dest: Record<string, View> = {
          i: { page: 'mail', accountId: scope, labelId: 'INBOX' },
          s: { page: 'mail', accountId: scope, labelId: 'STARRED' },
          d: { page: 'mail', accountId: scope, labelId: 'DRAFT' },
          t: { page: 'mail', accountId: scope, labelId: 'SENT' },
          a: { page: 'mail', accountId: scope, labelId: 'ALL' },
          q: { page: 'queue', tab: 'pending' },
        };
        if (key in dest) {
          go(dest[key]);
          handled();
        }
        return;
      }
      if (key === '?') return (setShortcutsOpen(true), handled());
      if (key === '/') return (setFocusSearch((n) => n + 1), handled());
      if (key === 'c') return (compose(), handled());
      if (key === ',') return (go({ page: 'settings' }), handled());
      if (key === 'R') return (syncNow(), handled());
      if (key === 'g') {
        pendingG = Date.now();
        return;
      }
      if (key === 'z' && lastUndo.current) {
        const { token, after } = lastUndo.current;
        undo(token, after);
        return handled();
      }
      if (s.view.page !== 'mail' && s.view.page !== 'search') return;

      const threads = s.list.threads;
      const openRef = s.open;
      const openIndex = openRef
        ? threads.findIndex((t) => threadKey(t) === threadKey(openRef))
        : -1;
      const focusIndex =
        openIndex >= 0 ? openIndex : Math.min(s.cursor, threads.length - 1);
      const focused = threads[focusIndex] as ThreadSummary | undefined;
      const chosen = threads.filter((t) => s.selected.has(threadKey(t)));
      const targets =
        s.open && focused
          ? [focused]
          : chosen.length
            ? chosen
            : focused
              ? [focused]
              : [];
      const lastMessage = s.thread?.messages
        .filter((m) => !m.labelIds.includes('DRAFT'))
        .at(-1);

      switch (key) {
        case 'j':
        case 'k': {
          const next = Math.max(
            0,
            Math.min(threads.length - 1, focusIndex + (key === 'j' ? 1 : -1)),
          );
          if (s.open && threads[next]) openSummary(threads[next], next);
          else setCursor(next);
          // The list shows its keyboard cursor only while keys drive it.
          document.documentElement.dataset.nav = 'keys';
          break;
        }
        case 'o':
        case 'Enter':
          if (focused && !s.open) openFromList(focused);
          else return;
          break;
        case 'u':
        case 'Escape':
          if (s.open) closeThread();
          else if (s.selected.size) setSelected(new Set());
          else return;
          break;
        case 'x':
          if (!focused) return;
          setSelected((current) => {
            const next = new Set(current);
            const k = threadKey(focused);
            if (next.has(k)) next.delete(k);
            else next.add(k);
            return next;
          });
          break;
        case 'e':
          void runAction(
            focused?.labelIds.includes('INBOX') || !focused
              ? 'archive'
              : 'inbox',
            targets,
          );
          break;
        case '#':
          void runAction(
            s.view.page === 'mail' && s.view.labelId === 'TRASH'
              ? 'delete'
              : 'trash',
            targets,
          );
          break;
        case '!':
          void runAction('spam', targets);
          break;
        case 's':
          if (!focused) return;
          void runAction(focused.starred ? 'unstar' : 'star', [focused]);
          break;
        case 'I':
          void runAction('read', targets);
          break;
        case 'U':
          void runAction('unread', targets);
          break;
        case 'r':
        case 'a':
        case 'f':
          if (!lastMessage) return;
          reply(
            lastMessage,
            key === 'r' ? 'reply' : key === 'a' ? 'all' : 'forward',
          );
          break;
        default:
          return;
      }
      handled();
    };
    const onPointer = () => {
      delete document.documentElement.dataset.nav;
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointer);
    };
  }, [
    shortcutsEnabled,
    scope,
    go,
    compose,
    syncNow,
    undo,
    openSummary,
    openFromList,
    closeThread,
    runAction,
    reply,
  ]);

  // ---- Window title -------------------------------------------------------------------
  const unreadInbox = labelCount(labels, 'INBOX', scope).unread;
  const pendingQueue = snapshot?.queue.pending ?? 0;
  useEffect(() => {
    const parts = [];
    if (unreadInbox) parts.push(`Inbox (${String(unreadInbox)})`);
    if (pendingQueue) parts.push(`${String(pendingQueue)} to approve`);
    document.title = parts.length
      ? `${parts.join(' · ')} — Clay Mail`
      : 'Clay Mail';
  }, [unreadInbox, pendingQueue]);

  // ---- Render ---------------------------------------------------------------------------
  if (bootError && !snapshot) {
    return (
      <div className="boot-state" role="alert">
        <p>{bootError}</p>
        <button
          type="button"
          className="filled-button"
          onClick={() => void refreshSnapshot()}
        >
          Try again
        </button>
      </div>
    );
  }
  if (!snapshot || !preferences)
    return <LoadingState label="Opening Clay Mail" />;

  if (snapshot.accounts.length === 0 && !onboarded) {
    return (
      <Onboarding
        configuration={snapshot.oauthConfiguration}
        onConfigured={(oauthConfiguration) =>
          setSnapshot({ ...snapshot, oauthConfiguration })
        }
        onSignedIn={() => void refreshSnapshot()}
        onFinish={() => {
          setOnboarded(true);
          void refreshSnapshot();
        }}
      />
    );
  }

  const listTitle =
    view.page === 'mail'
      ? FOLDERS.some((f) => f.id === view.labelId) || view.labelId === 'ALL'
        ? (FOLDERS.find((f) => f.id === view.labelId)?.name ?? 'All Mail')
        : labelName(view.labelId, labels)
      : view.page === 'search'
        ? `Results for “${view.query}”`
        : '';
  const listLabel = view.page === 'mail' ? view.labelId : '';
  const pageThreads =
    view.page === 'search'
      ? list.threads.slice(offset, offset + PAGE_SIZE)
      : list.threads;
  const splitPane = preferences.readingPane === 'right' && !tooNarrow;
  // A reply to the open conversation is drawn inside it; the rest float.
  const inlineComposer = thread
    ? composers.find(
        (c) =>
          c.inline &&
          c.threadId === thread.threadId &&
          c.accountId === thread.accountId,
      )
    : undefined;
  const floatingComposers = composers.filter((c) => c !== inlineComposer);
  const renderComposer = (
    draft: ComposeDraft,
    onPopOut?: (draft: ComposeDraft) => void,
  ) => (
    <Composer
      key={draft.key}
      draft={draft}
      accounts={accounts}
      saving={savingDrafts.has(draft.key)}
      savedAt={savedDrafts.get(draft.key)}
      onChange={changeComposer}
      onSend={(d) => void sendComposer(d)}
      onClose={closeComposer}
      onDiscard={discardComposer}
      onError={(message) => show(message, { duration: 6000 })}
      onPopOut={onPopOut}
    />
  );
  const showList = !open || splitPane;
  const openKey = open ? threadKey(open) : undefined;

  return (
    <div
      className="app-shell"
      data-sidebar={sidebarOpen ? 'open' : 'closed'}
      data-page={view.page}
    >
      <TopBar
        accounts={accounts}
        scope={scope}
        syncState={snapshot.syncState}
        searchQuery={view.page === 'search' ? view.query : ''}
        focusSearch={focusSearch}
        onSearch={(query) =>
          query
            ? go({ page: 'search', accountId: scope, query })
            : go({ page: 'mail', accountId: scope, labelId: 'INBOX' })
        }
        onMenu={() => setSidebarOpen((o) => !o)}
        onSync={syncNow}
        onSettings={() => go({ page: 'settings', section: 'accounts' })}
        onShortcuts={() => setShortcutsOpen(true)}
        onScope={(accountId) =>
          go({ page: 'mail', accountId, labelId: 'INBOX' })
        }
        onAddAccount={() => startSignIn()}
        onReconnect={startSignIn}
      />
      <ReauthBanner accounts={accounts} onReconnect={startSignIn} />
      <Sidebar
        open={sidebarOpen}
        view={view}
        scope={scope}
        accounts={accounts}
        labels={labels}
        queue={snapshot.queue}
        onCompose={() => compose()}
        onView={go}
      />
      <main className="main-surface">
        {(view.page === 'mail' || view.page === 'search') && (
          <div
            className="view-slot mail-view"
            data-split={splitPane && Boolean(open)}
          >
            {showList && (
              <ThreadList
                title={listTitle}
                labelId={listLabel}
                threads={pageThreads}
                total={list.total}
                offset={offset}
                loading={list.loading}
                moreRemote={list.moreRemote}
                loadingOlder={loadingOlder}
                selected={selected}
                active={openKey}
                cursor={cursor}
                accounts={accounts}
                labels={labels}
                showAccount={
                  accounts.length > 1 &&
                  (view.page === 'search' ? !view.accountId : !view.accountId)
                }
                emptyText={
                  view.page === 'search'
                    ? 'No messages matched your search.'
                    : listLabel === 'INBOX'
                      ? 'Your inbox is empty. Nice.'
                      : `Nothing in ${listTitle}.`
                }
                onOpen={openFromList}
                onSelect={setSelected}
                onAction={(action, targets) => void runAction(action, targets)}
                onLabel={(targets, label, add) =>
                  void labelThreads(targets, label, add)
                }
                onPage={(direction) => {
                  setList((l) => ({ ...l, loading: true }));
                  setOffset((o) => Math.max(0, o + direction * PAGE_SIZE));
                  setSelected(new Set());
                  setCursor(0);
                }}
                onLoadOlder={() => {
                  if (view.page !== 'mail') return;
                  setLoadingOlder(true);
                  ipc
                    .loadOlder(view.accountId, view.labelId)
                    .then(() => {
                      // A full page means the older mail lands on the next one.
                      if (list.threads.length >= PAGE_SIZE)
                        setOffset((o) => o + PAGE_SIZE);
                      else void loadList();
                    })
                    .catch((reason: unknown) =>
                      fail(reason, 'Could not load older mail.'),
                    )
                    .finally(() => setLoadingOlder(false));
                }}
                onRefresh={syncNow}
              />
            )}
            {open && (
              <ThreadView
                thread={thread}
                loading={threadLoading}
                error={threadError}
                accounts={accounts}
                labels={labels}
                allowImages={preferences.loadRemoteImages}
                allowScripts={preferences.runMailScripts}
                dark={dark}
                fullWidth={!splitPane}
                onClose={closeThread}
                onAction={(action) =>
                  thread && void runAction(action, [thread])
                }
                onReply={reply}
                composer={
                  inlineComposer &&
                  renderComposer(inlineComposer, (d) =>
                    setComposers((current) =>
                      current.map((c) =>
                        c.key === d.key ? { ...d, inline: false } : c,
                      ),
                    ),
                  )
                }
                onEditDraft={(message) => openComposer(editDraft(message))}
                onStarMessage={(message, starred) => {
                  void ipc
                    .modifyMessages(
                      [{ accountId: message.accountId, messageId: message.id }],
                      starred ? ['STARRED'] : [],
                      starred ? [] : ['STARRED'],
                    )
                    .then(() => {
                      void loadThread(open, true);
                      void loadList();
                    }, fail);
                }}
                onUnreadFrom={(message) => {
                  if (!thread) return;
                  const from = thread.messages.findIndex(
                    (m) => m.id === message.id,
                  );
                  const refs = thread.messages
                    .slice(from)
                    .map((m) => ({ accountId: m.accountId, messageId: m.id }));
                  void ipc.modifyMessages(refs, ['UNREAD'], []).then(() => {
                    closeThread();
                    void loadList();
                  }, fail);
                }}
                onDownload={(message, attachment) =>
                  downloadAttachment(
                    message,
                    attachment.id,
                    attachment.filename,
                  )
                }
                onLink={openLink}
                onRemoveLabel={(labelId) => {
                  const label = labels.find(
                    (l) =>
                      l.id === labelId && l.accountId === thread?.accountId,
                  );
                  if (thread && label)
                    void labelThreads([refOf(thread)], label, false);
                }}
              />
            )}
          </div>
        )}
        {view.page === 'queue' && (
          <div className="view-slot">
            <QueuePage
              tab={view.tab}
              selectedId={view.id}
              items={queueItems}
              loading={queueLoading}
              accounts={accounts}
              counts={snapshot.queue}
              dark={dark}
              shortcuts={shortcutsEnabled}
              onTab={(tab) => go({ page: 'queue', tab })}
              onSelect={(id) => setView({ ...view, id })}
              onApprove={(item) => void approve(item)}
              onReject={(item, feedback) =>
                void queueOp(
                  () => ipc.rejectQueueItem(item.id, feedback),
                  item,
                  'Moved to Rejected — your agent can see your feedback',
                  {
                    label: 'View',
                    run: () =>
                      go({ page: 'queue', tab: 'rejected', id: item.id }),
                  },
                )
              }
              onSave={(item, input, then) =>
                void saveQueueItem(item, input, then)
              }
              onRequeue={(item) =>
                void queueOp(
                  () => ipc.requeueItem(item.id),
                  item,
                  'Returned to the approval queue',
                )
              }
              onDiscard={(item) =>
                void queueOp(
                  () => ipc.discardQueueItem(item.id),
                  item,
                  'Draft discarded',
                  {
                    label: 'Undo',
                    run: () =>
                      void ipc
                        .restoreQueueItem(item.id)
                        .then(() =>
                          item.status === 'pending'
                            ? ipc.requeueItem(item.id)
                            : undefined,
                        )
                        .then(() => {
                          void loadQueue();
                          void refreshSnapshot();
                        }, fail),
                  },
                )
              }
              onRestore={(item) =>
                void queueOp(
                  () => ipc.restoreQueueItem(item.id),
                  item,
                  'Restored to Rejected',
                )
              }
              onDelete={(item) =>
                void queueOp(
                  () => ipc.deleteQueueItem(item.id),
                  item,
                  'Removed from history',
                )
              }
              onOpenThread={openQueueThread}
              onLink={openLink}
            />
          </div>
        )}
        {view.page === 'settings' && (
          <div className="view-slot">
            <SettingsPage
              section={view.section}
              preferences={preferences}
              accounts={accounts}
              syncState={snapshot.syncState}
              oauthConfiguration={snapshot.oauthConfiguration}
              version={version}
              onUpdate={updatePreferences}
              onConfigured={(oauthConfiguration) =>
                setSnapshot({ ...snapshot, oauthConfiguration })
              }
              onAddAccount={() => startSignIn()}
              onReconnect={startSignIn}
              onRemove={removeAccount}
              onSync={syncNow}
              onError={(message) => show(message, { duration: 8000 })}
            />
          </div>
        )}
      </main>

      {floatingComposers.length > 0 && (
        <div className="composer-dock">
          {floatingComposers.map((draft) => renderComposer(draft))}
        </div>
      )}

      {signIn.progress.stage !== 'idle' && (
        <SignInDialog
          progress={signIn.progress}
          reconnecting={reconnecting}
          onCancel={signIn.cancel}
          onRetry={() => signIn.start(reconnecting)}
          onContinue={() => {
            signIn.reset();
            void refreshSnapshot();
          }}
        />
      )}
      {shortcutsOpen && (
        <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />
      )}
      {confirmDelete && (
        <ConfirmDialog
          title="Delete forever?"
          message={
            confirmDelete.length === 1
              ? 'This conversation will be permanently deleted from Gmail. This can’t be undone.'
              : `${String(confirmDelete.length)} conversations will be permanently deleted from Gmail. This can’t be undone.`
          }
          confirm="Delete forever"
          danger
          onCancel={() => setConfirmDelete(undefined)}
          onConfirm={() => {
            const targets = confirmDelete;
            setConfirmDelete(undefined);
            void deleteForever(targets);
          }}
        />
      )}
      <Snackbar toast={toast} onHide={hide} />
    </div>
  );
}
