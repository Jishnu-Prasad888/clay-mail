import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  Account,
  AppSnapshot,
  AttachmentInput,
  Label,
  Message,
  OpenTarget,
  Preferences,
  QueueItem,
  QueueInput,
  QueueStatus,
  SearchPage,
  Thread,
  ThreadRef,
  ThreadSummary,
} from './domain';
import { Composer } from './components/Composer';
import { LoadingState } from './components/LoadingState';
import { ConfirmDialog } from './components/Prompts';
import { ComposeButton, PageHeader } from './components/PageHeader';
import { QueuePage } from './components/QueuePage';
import { ScopePicker } from './components/ScopePicker';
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
import { Snackbars } from './components/ui/Snackbar';
import { hasOpenLayer } from './components/ui/layers';
import { resolveTheme, useAppearance } from './hooks/useAppearance';
import { useMediaQuery } from './hooks/useMediaQuery';
import { useToasts } from './hooks/useToasts';
import {
  editDraft,
  inConversation,
  newDraft,
  reopened,
  replyDraft,
  toInput,
  type ComposeDraft,
} from './lib/compose';
import { errorMessage } from './lib/error';
import { ipc } from './lib/ipc';
import { keyTaken } from './lib/keys';
import { FOLDERS, labelCount, labelName } from './lib/labels';
import { plural } from './lib/format';
import { parseMailto, type MailtoLink } from './lib/mailto';

const PAGE_SIZE = 50;
/** How many more results an account is asked for at a time. */
const SEARCH_STEP = 100;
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
  /** Search only: accounts whose results come from this computer. */
  local?: SearchPage['local'];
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

/** Names what a view lists; the same key needs no new list. */
function keyOf(view: View): string {
  switch (view.page) {
    case 'mail':
      return `mail:${view.accountId}:${view.labelId}`;
    case 'search':
      return `search:${view.accountId}:${view.query}`;
    case 'queue':
      return `queue:${view.tab}`;
    default:
      return view.page;
  }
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
    `(max-width: ${sidebarOpen ? '1099' : '919'}px)`,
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
  // Composers that are being sent, or saved before they close.
  const [busy, setBusy] = useState<ReadonlyMap<number, 'sending' | 'closing'>>(
    new Map(),
  );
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
  const { toasts, show, hide } = useToasts();
  // Where to go once the user has given up unsaved edits to a queued draft.
  const [leaving, setLeaving] = useState<View>();
  const unsavedEdit = useRef(false);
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

  // The rows on screen. Search results arrive at once and are paged here.
  const pageThreads = useMemo(
    () =>
      view.page === 'search'
        ? list.threads.slice(offset, offset + PAGE_SIZE)
        : list.threads,
    [view.page, list.threads, offset],
  );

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
    launch: (): void => undefined,
    pageThreads: [] as readonly ThreadSummary[],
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
      pageThreads,
    };
  });

  // ---- Lists ---------------------------------------------------------------
  const listRequest = useRef(0);
  const searchLimit = useRef(SEARCH_STEP);
  // The view a search was started from, to go back to.
  const beforeSearch = useRef<View>(undefined);
  // Loaders never set state before their first await: callers that want a
  // spinner set it themselves (see go and paging).
  const loadList = useCallback(() => {
    const current = live.current.view;
    if (current.page !== 'mail' && current.page !== 'search')
      return Promise.resolve();
    const request = ++listRequest.current;
    const fetched: Promise<Omit<ListState, 'loading'>> =
      current.page === 'mail'
        ? ipc.listThreads({
            accountId: current.accountId,
            labelId: current.labelId,
            offset: live.current.offset,
            limit: PAGE_SIZE,
          })
        : ipc
            .search(current.accountId, current.query, searchLimit.current)
            .then((found) => ({
              threads: found.threads,
              total: found.threads.length,
              moreRemote: found.more,
              local: found.local,
            }));
    return fetched.then(
      (page) => {
        if (request !== listRequest.current) return;
        setList({
          threads: page.threads,
          total: page.total,
          moreRemote: page.moreRemote,
          loading: false,
          local: page.local,
        });
      },
      (reason: unknown) => {
        if (request !== listRequest.current) return;
        setList((l) => ({ ...l, loading: false }));
        fail(reason, 'Could not load mail.');
      },
    );
  }, [fail]);

  const viewKey = keyOf(view);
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
          inConversation(c, next),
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
  const leave = useCallback(
    (next: View) => {
      unsavedEdit.current = false;
      setLeaving(undefined);
      const from = live.current.view;
      if (next.page === 'search') {
        searchLimit.current = SEARCH_STEP;
        if (from.page !== 'search') beforeSearch.current = from;
      }
      // Open messages would cover the buttons of these pages.
      if (
        next.page !== from.page &&
        (next.page === 'queue' || next.page === 'settings')
      )
        setComposers((current) =>
          current.map((c) => (c.inline ? c : { ...c, minimized: true })),
        );
      setView(next);
      setOffset(0);
      setSelected(new Set());
      setCursor(0);
      closeThread();
      // Another list is loaded by the effects above; the same one isn't.
      const same = keyOf(next) === keyOf(from);
      if (next.page === 'mail' || next.page === 'search') {
        if (!same || live.current.offset > 0)
          setList((l) => ({ ...l, loading: true }));
        else void loadList();
      }
      if (next.page === 'queue') {
        if (!same) setQueueLoading(true);
        else void loadQueue();
      }
      if (next.page === 'mail' && next.labelId === 'INBOX')
        setScope(next.accountId);
    },
    [closeThread, loadList, loadQueue],
  );
  const go = useCallback(
    (next: View) => {
      if (unsavedEdit.current) setLeaving(next);
      else leave(next);
    },
    [leave],
  );

  const openSummary = useCallback(
    (summary: OpenThread & { unread?: boolean }, index?: number) => {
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
      if (summary.unread && prefs?.markReadOnOpen !== false) {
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
        // New mail is what notifications are about.
        openSummary({
          accountId: target.accountId,
          threadId: target.threadId,
          unread: true,
        });
      } else if (target.kind === 'inbox') {
        go({
          page: 'mail',
          accountId: target.accountId ?? '',
          labelId: 'INBOX',
        });
      } else if (target.kind === 'queue') {
        go({ page: 'queue', tab: 'pending', id: target.id });
      } else if (target.kind === 'compose') {
        live.current.launch();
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
  // What can still be undone, oldest first, with the notice offering it.
  const undos = useRef<
    { token: number; until: number; toast: number; after?: () => void }[]
  >([]);
  const undo = useCallback(
    (token: number, after?: () => void) => {
      const entry = undos.current.find((u) => u.token === token);
      if (entry) hide(entry.toast);
      undos.current = undos.current.filter((u) => u.token !== token);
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
    [show, hide, fail, loadList, loadQueue],
  );
  /** seconds: how long a message waits before it is sent. */
  const offerUndo = useCallback(
    (
      message: string,
      token: number,
      { after, seconds }: { after?: () => void; seconds?: number } = {},
    ) => {
      if (token <= 0 || seconds === 0) {
        show(message);
        return;
      }
      const toast = show(message, {
        action: { label: 'Undo', run: () => undo(token, after) },
        ...(seconds ? { duration: seconds * 1000, pinned: true } : {}),
      });
      const now = Date.now();
      undos.current = [
        ...undos.current.filter((u) => u.until > now),
        { token, until: now + (seconds ?? 60) * 1000, toast, after },
      ];
    },
    [show, undo],
  );
  const undoLast = useCallback((): boolean => {
    const last = undos.current.filter((u) => u.until > Date.now()).at(-1);
    if (last) undo(last.token, last.after);
    return last !== undefined;
  }, [undo]);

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
                : await ipc.modifyThreads(refs, ['INBOX'], []);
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
      const v = live.current.view;
      try {
        await ipc.deleteForever(
          targets.map(refOf),
          v.page === 'mail' && (v.labelId === 'TRASH' || v.labelId === 'SPAM')
            ? v.labelId
            : '',
        );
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
  // Composers with changes that aren't in Gmail's Drafts yet.
  const dirty = useRef(new Set<number>());
  // The draft each composer is saved as. Every save waits for the one before
  // it, so this is never guessed.
  const saved = useRef(
    new Map<number, { accountId: string; draftId: string }>(),
  );
  const saving = useRef(new Map<number, Promise<unknown>>());
  const edits = useRef(new Map<number, number>());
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
    (draft: ComposeDraft, always = false) => {
      if (draft.draftId)
        saved.current.set(draft.key, {
          accountId: draft.accountId,
          draftId: draft.draftId,
        });
      setComposers((current) => {
        const existing =
          draft.draftId && current.find((c) => c.draftId === draft.draftId);
        if (existing)
          return current.map((c) =>
            c === existing ? { ...c, minimized: false } : c,
          );
        const next = [...current, draft];
        if (next.length > MAX_COMPOSERS && !always) {
          show('Close a message before opening another.');
          return current;
        }
        return next;
      });
    },
    [show],
  );

  const compose = useCallback(
    (link?: MailtoLink) => {
      const account = defaultAccount();
      if (!account) {
        show('Add a Google account first.');
        return;
      }
      openComposer(
        newDraft(
          account.id,
          live.current.snapshot?.preferences.signatures[account.id],
          link,
        ),
      );
    },
    [defaultAccount, openComposer, show],
  );

  useEffect(() => {
    live.current.compose = () => compose();
    // A mailto link the app was opened with; the backend hands it out once.
    live.current.launch = () =>
      void ipc.launchLink().then(
        (link) => {
          const parsed = parseMailto(link);
          if (parsed) compose(parsed);
        },
        () => undefined,
      );
  });
  const ready = accounts.length > 0;
  useEffect(() => {
    if (ready) live.current.launch();
  }, [ready]);

  const reply = useCallback(
    (message: Message, mode: ReplyMode) => {
      const account = live.current.snapshot?.accounts.find(
        (a) => a.id === message.accountId,
      );
      if (!account) return;
      // One reply at a time is written inside a conversation; another reply
      // to the same conversation while one is open opens as a window.
      const inlineTaken = live.current.composers.some((c) =>
        inConversation(c, message),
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

  const stopTimer = useCallback((key: number) => {
    clearTimeout(saveTimers.current.get(key));
    saveTimers.current.delete(key);
  }, []);
  const forgetComposer = useCallback(
    (key: number) => {
      stopTimer(key);
      for (const map of [saved, saving, edits]) map.current.delete(key);
      dirty.current.delete(key);
      setComposers((current) => current.filter((c) => c.key !== key));
    },
    [stopTimer],
  );
  const setComposerBusy = useCallback(
    (key: number, state?: 'sending' | 'closing') =>
      setBusy((current) => {
        const next = new Map(current);
        if (state) next.set(key, state);
        else next.delete(key);
        return next;
      }),
    [],
  );

  const saveDraftNow = useCallback((draft: ComposeDraft): Promise<void> => {
    const { key, accountId } = draft;
    const version = edits.current.get(key) ?? 0;
    const save = async () => {
      setSavingDrafts((s) => new Set(s).add(key));
      try {
        const before = saved.current.get(key);
        const own = before?.accountId === accountId;
        const draftId = await ipc.saveDraft(
          toInput(draft, own ? before.draftId : undefined),
        );
        saved.current.set(key, { accountId, draftId });
        if ((edits.current.get(key) ?? 0) === version)
          dirty.current.delete(key);
        setComposers((current) =>
          current.map((c) => (c.key === key ? { ...c, draftId } : c)),
        );
        setSavedDrafts((m) => new Map(m).set(key, Date.now()));
        // Moved to another account: the copy in the first one is outdated.
        if (before && !own)
          await ipc
            .discardDraft(before.accountId, before.draftId)
            .catch(() => undefined);
      } finally {
        setSavingDrafts((s) => {
          const next = new Set(s);
          next.delete(key);
          return next;
        });
      }
    };
    const done = (saving.current.get(key) ?? Promise.resolve()).then(save);
    saving.current.set(
      key,
      done.catch(() => undefined),
    );
    return done;
  }, []);

  const changeComposer = useCallback(
    (draft: ComposeDraft) => {
      const { key } = draft;
      dirty.current.add(key);
      edits.current.set(key, (edits.current.get(key) ?? 0) + 1);
      setComposers((current) =>
        current.map((c) =>
          // Saving and minimising happen on the side; keep their news.
          c.key === key
            ? { ...draft, draftId: c.draftId, minimized: c.minimized }
            : c,
        ),
      );
      stopTimer(key);
      saveTimers.current.set(
        key,
        setTimeout(() => {
          saveTimers.current.delete(key);
          const latest = live.current.composers.find((c) => c.key === key);
          if (latest)
            saveDraftNow(latest).catch((reason: unknown) =>
              fail(reason, 'Could not save the draft.'),
            );
        }, 4000),
      );
    },
    [saveDraftNow, stopTimer, fail],
  );

  // A message leaves the screen only once it is safe: sent, saved or thrown
  // away by the user.
  const sendComposer = useCallback(
    async (draft: ComposeDraft) => {
      const { key } = draft;
      stopTimer(key);
      setComposerBusy(key, 'sending');
      try {
        await saving.current.get(key);
        const stored = saved.current.get(key);
        const own = stored?.accountId === draft.accountId;
        const draftId = own ? stored.draftId : undefined;
        const token = await ipc.send(toInput(draft, draftId));
        if (stored && !own)
          ipc
            .discardDraft(stored.accountId, stored.draftId)
            .catch(() => undefined);
        forgetComposer(key);
        const seconds = live.current.snapshot?.preferences.undoSendSeconds ?? 0;
        offerUndo(seconds > 0 ? 'Sending…' : 'Message sent', token, {
          seconds,
          after: () => {
            const again = reopened({ ...draft, draftId });
            // It isn't in Drafts as it is now, so closing must save it.
            dirty.current.add(again.key);
            openComposer(again, true);
            show('Sending undone');
          },
        });
      } catch (reason) {
        dirty.current.add(key);
        fail(reason, 'Could not send the message.');
      } finally {
        setComposerBusy(key);
      }
    },
    [
      stopTimer,
      setComposerBusy,
      forgetComposer,
      offerUndo,
      openComposer,
      show,
      fail,
    ],
  );

  const closeComposer = useCallback(
    async (draft: ComposeDraft) => {
      const { key } = draft;
      stopTimer(key);
      const changed = dirty.current.has(key);
      if (!changed && !saving.current.has(key)) {
        forgetComposer(key);
        return;
      }
      setComposerBusy(key, 'closing');
      try {
        await saving.current.get(key);
        if (dirty.current.has(key)) await saveDraftNow(draft);
        forgetComposer(key);
        if (changed) show('Draft saved');
      } catch (reason) {
        fail(
          `The draft couldn’t be saved, so the message stays open. ${errorMessage(reason, '')}`,
        );
      } finally {
        setComposerBusy(key);
      }
    },
    [stopTimer, forgetComposer, setComposerBusy, saveDraftNow, show, fail],
  );

  const discardComposer = useCallback(
    async (draft: ComposeDraft) => {
      const { key } = draft;
      stopTimer(key);
      const pending = saving.current.get(key);
      const ids = saved.current;
      setComposers((current) => current.filter((c) => c.key !== key));
      // A save under way may still be creating the draft.
      await pending;
      const stored = ids.get(key);
      forgetComposer(key);
      try {
        if (stored) {
          await ipc.discardDraft(stored.accountId, stored.draftId);
          void loadList();
        }
        show('Draft discarded');
      } catch (reason) {
        fail(reason, 'Could not discard the draft.');
      }
    },
    [stopTimer, forgetComposer, show, loadList, fail],
  );
  const minimizeComposer = useCallback(
    (draft: ComposeDraft, minimized: boolean) =>
      setComposers((current) =>
        current.map((c) => (c.key === draft.key ? { ...c, minimized } : c)),
      ),
    [],
  );

  // Opening a conversation that is only a draft goes straight to the editor.
  const openFromList = useCallback(
    (summary: ThreadSummary) => {
      const index = live.current.pageThreads.indexOf(summary);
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
      // The next one to decide on, not one that is already being sent.
      const open = (i: QueueItem) => i.status !== 'sending';
      const nextId = (
        rest.slice(Math.max(index, 0)).find(open) ??
        [...rest].reverse().find(open) ??
        rest.at(0)
      )?.id;
      setView({ ...current, id: nextId });
      return rest;
    });
  }, []);

  const approve = useCallback(
    async (item: QueueItem) => {
      try {
        const token = await ipc.approveQueueItem(item.id, item.revision);
        queueSelectNext(item);
        offerUndo(`Sending “${item.subject || '(no subject)'}”`, token, {
          seconds: live.current.snapshot?.preferences.undoSendSeconds ?? 0,
          after: () => void refreshSnapshot(),
        });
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
    async (
      item: QueueItem,
      revision: number,
      input: QueueInput,
      then?: 'send' | 'requeue',
    ): Promise<boolean> => {
      let changed: QueueItem;
      try {
        changed = await ipc.updateQueueItem(item.id, revision, input);
      } catch (reason) {
        // The editor stays open with the edits.
        fail(reason, 'Could not save your changes.');
        return false;
      }
      setQueueItems((items) =>
        items.map((i) => (i.id === changed.id ? changed : i)),
      );
      if (then === 'send') await approve(changed);
      else if (then === 'requeue')
        await queueOp(
          () => ipc.requeueItem(item.id),
          changed,
          'Returned to the approval queue',
        );
      else {
        show('Changes saved');
        void loadQueue();
      }
      return true;
    },
    [approve, queueOp, show, loadQueue, fail],
  );

  const openQueueAttachment = useCallback(
    (item: QueueItem, attachment: AttachmentInput) => {
      ipc
        .openQueueAttachment(item.id, attachment.path ?? '')
        .catch((reason: unknown) =>
          fail(reason, 'Could not open the attachment.'),
        );
    },
    [fail],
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

  const allowSender = useCallback(
    (email: string, allowed: boolean) => {
      ipc.setSenderAllowed(email, allowed).then(
        (allowedSenders) => {
          setSnapshot((current) =>
            current ? { ...current, allowedSenders } : current,
          );
          show(
            allowed
              ? `Images and scripts are allowed in mail from ${email}`
              : `Images and scripts are off in mail from ${email}`,
          );
        },
        (reason: unknown) => fail(reason, 'Could not save the choice.'),
      );
    },
    [fail, show],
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
        compose(parseMailto(url));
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
    const inbox: View = { page: 'mail', accountId: scope, labelId: 'INBOX' };
    const onKey = (event: KeyboardEvent) => {
      if (keyTaken(event) || hasOpenLayer()) return;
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
      if (key === 'z') {
        if (undoLast()) handled();
        return;
      }
      if (s.view.page !== 'mail' && s.view.page !== 'search') return;

      const threads = s.pageThreads;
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
          // The list shows its keyboard cursor only while keys drive it.
          document.documentElement.dataset.nav = 'keys';
          if (s.open && threads.length) openSummary(threads[next], next);
          else setCursor(next);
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
          else if (s.view.page === 'search' && key === 'Escape')
            go(beforeSearch.current ?? inbox);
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
            s.view.page === 'mail' &&
              (s.view.labelId === 'TRASH' || s.view.labelId === 'SPAM')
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
    undoLast,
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
        : labelName(view.labelId, labels, view.accountId)
      : view.page === 'search'
        ? `Results for “${view.query}”`
        : '';
  const listLabel = view.page === 'mail' ? view.labelId : '';
  const splitPane = preferences.readingPane === 'right' && !tooNarrow;
  // A reply to the open conversation is drawn inside it; the rest float.
  const inlineComposer = thread
    ? composers.find((c) => inConversation(c, thread))
    : undefined;
  const floatingComposers = composers.filter((c) => c !== inlineComposer);
  // A draft being written shows in its composer, not among the messages too.
  const drafts = new Set(composers.map((c) => c.draftId));
  const shownThread = thread && {
    ...thread,
    messages: thread.messages.filter(
      (m) => !m.draftId || !drafts.has(m.draftId),
    ),
  };
  const notices = (list.local ?? []).map(({ accountId, message }) => {
    const email = accounts.find((a) => a.id === accountId)?.email ?? '';
    return `${email}: showing only mail stored on this computer (${message}).`;
  });
  const renderComposer = (
    draft: ComposeDraft,
    onPopOut?: (draft: ComposeDraft) => void,
  ) => (
    <Composer
      key={draft.key}
      draft={draft}
      accounts={accounts}
      signatures={preferences.signatures}
      busy={busy.get(draft.key)}
      saving={savingDrafts.has(draft.key)}
      savedAt={savedDrafts.get(draft.key)}
      onChange={changeComposer}
      onSend={(d) => void sendComposer(d)}
      onClose={(d) => void closeComposer(d)}
      onDiscard={(d) => void discardComposer(d)}
      onMinimize={minimizeComposer}
      onError={(message) => show(message, { duration: 6000 })}
      onPopOut={onPopOut}
    />
  );
  const showList = !open || splitPane;
  const openKey = open ? threadKey(open) : undefined;
  const composeButton = <ComposeButton onClick={() => compose()} />;
  const counts =
    view.page === 'mail'
      ? labelCount(labels, view.labelId, view.accountId)
      : undefined;
  const listDetail =
    view.page === 'search'
      ? list.loading
        ? 'Searching…'
        : `${plural(list.total, 'conversation')}${list.moreRemote ? ' so far' : ''}`
      : counts?.unread && listLabel !== 'DRAFT'
        ? `${counts.unread.toLocaleString()} unread`
        : list.loading && list.total === 0
          ? 'Loading…'
          : plural(list.total, 'conversation');

  return (
    <div
      className="app-shell"
      data-sidebar={sidebarOpen ? 'open' : 'closed'}
      data-page={view.page}
      data-composing={
        floatingComposers.length === 0
          ? undefined
          : floatingComposers.every((c) => c.minimized)
            ? 'minimized'
            : 'open'
      }
    >
      <TopBar
        accounts={accounts}
        labels={labels}
        scope={scope}
        syncState={snapshot.syncState}
        searchQuery={view.page === 'search' ? view.query : ''}
        focusSearch={focusSearch}
        onSearch={(query) => go({ page: 'search', accountId: scope, query })}
        onCloseSearch={() =>
          go(
            beforeSearch.current ?? {
              page: 'mail',
              accountId: scope,
              labelId: 'INBOX',
            },
          )
        }
        onMenu={() => setSidebarOpen((o) => !o)}
        onSync={syncNow}
        onView={go}
      />
      <ReauthBanner accounts={accounts} onReconnect={startSignIn} />
      <Sidebar
        open={sidebarOpen}
        view={view}
        scope={scope}
        accounts={accounts}
        labels={labels}
        queue={snapshot.queue}
        onView={go}
        onShortcuts={() => setShortcutsOpen(true)}
      />
      <main className="main-surface">
        {(view.page === 'mail' || view.page === 'search') && (
          <PageHeader
            title={
              accounts.length > 1 && listLabel === 'INBOX' && !scope
                ? 'All inboxes'
                : listTitle
            }
            detail={listDetail}
          >
            <ScopePicker
              accounts={accounts}
              scope={scope}
              onScope={(accountId) =>
                go({ page: 'mail', accountId, labelId: 'INBOX' })
              }
              onAddAccount={() => startSignIn()}
              onManage={() => go({ page: 'settings', section: 'accounts' })}
              onReconnect={startSignIn}
            />
            {composeButton}
          </PageHeader>
        )}
        {view.page === 'settings' && (
          <PageHeader
            title="Settings"
            detail={version ? `Clay Mail ${version}` : undefined}
          >
            {composeButton}
          </PageHeader>
        )}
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
                notices={notices}
                olderText={
                  view.page === 'search'
                    ? 'Load more results'
                    : 'Load older mail from Gmail'
                }
                onOpen={openFromList}
                onCursor={setCursor}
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
                  setLoadingOlder(true);
                  if (view.page !== 'mail') {
                    searchLimit.current += SEARCH_STEP;
                    void loadList().finally(() => setLoadingOlder(false));
                    return;
                  }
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
                thread={shownThread}
                loading={threadLoading}
                error={threadError}
                accounts={accounts}
                labels={labels}
                allowImages={preferences.loadRemoteImages}
                allowScripts={preferences.runMailScripts}
                allowedSenders={snapshot.allowedSenders}
                onAllowSender={allowSender}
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
                onRetry={() => void loadThread(open)}
                onLabel={(label, add) => void labelThreads([open], label, add)}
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
              narrow={tooNarrow}
              action={composeButton}
              onTab={(tab) => go({ page: 'queue', tab })}
              onSelect={(id) => {
                if (unsavedEdit.current) setLeaving({ ...view, id });
                else setView({ ...view, id });
              }}
              onUnsaved={(unsaved) => {
                unsavedEdit.current = unsaved;
              }}
              onOpenAttachment={openQueueAttachment}
              onError={(message) => show(message, { duration: 6000 })}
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
              onSave={saveQueueItem}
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
              allowedSenders={snapshot.allowedSenders}
              onAllowSender={allowSender}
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
      {leaving && (
        <ConfirmDialog
          title="Discard your changes?"
          message="Your edits to this draft haven’t been saved."
          confirm="Discard changes"
          cancel="Keep editing"
          danger
          onCancel={() => setLeaving(undefined)}
          onConfirm={() => leave(leaving)}
        />
      )}
      <Snackbars toasts={toasts} onHide={hide} />
    </div>
  );
}
