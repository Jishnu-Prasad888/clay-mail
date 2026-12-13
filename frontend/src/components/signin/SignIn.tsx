import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Check,
  ChevronDown,
  CircleAlert,
  Copy,
  ExternalLink,
  FileJson,
  KeyRound,
  LockKeyhole,
  RefreshCw,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import type { Account, OAuthConfiguration } from '../../domain';
import { errorMessage } from '../../lib/error';
import { ipc } from '../../lib/ipc';
import { Dialog } from '../ui/Dialog';
import { AgentAvatar } from '../Avatar';
import { BrandMark } from '../BrandMark';
import { useSignIn, type SignInState, type Stage } from './useSignIn';

const cloudLinks = {
  project: 'https://console.cloud.google.com/projectcreate',
  gmailApi:
    'https://console.cloud.google.com/apis/library/gmail.googleapis.com',
  auth: 'https://console.cloud.google.com/auth/overview',
  audience: 'https://console.cloud.google.com/auth/audience',
  scopes: 'https://console.cloud.google.com/auth/scopes',
  clients: 'https://console.cloud.google.com/auth/clients',
} as const;

function CloudLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <button
      type="button"
      className="link-button"
      onClick={() => void ipc.openUrl(href)}
    >
      {children} <ExternalLink size={13} aria-hidden="true" />
    </button>
  );
}

/** The six Google Cloud steps, written so a first-timer can follow them. */
export function SetupSteps() {
  return (
    <ol className="setup-guide">
      <li>
        <strong>Create a Google Cloud project</strong>
        <p>Any name works, for example “My mail”.</p>
        <CloudLink href={cloudLinks.project}>Create project</CloudLink>
      </li>
      <li>
        <strong>Turn on the Gmail API</strong>
        <p>Open the link with your new project selected and click Enable.</p>
        <span className="setup-guide__links">
          <CloudLink href={cloudLinks.gmailApi}>Gmail API</CloudLink>
        </span>
      </li>
      <li>
        <strong>Set up the consent screen</strong>
        <p>
          Click Get started, enter an app name and your email, choose{' '}
          <em>External</em>, and finish.
        </p>
        <CloudLink href={cloudLinks.auth}>Open Google Auth Platform</CloudLink>
      </li>
      <li>
        <strong>Add yourself as a test user</strong>
        <p>
          Under Audience → Test users, add every Google account you’ll sign in
          with.
        </p>
        <p>
          While the app is in testing, Google ends each sign-in after 7 days and
          you reconnect once a week. To avoid that, click <em>Publish app</em>{' '}
          on the same page. You don’t need to have it verified for your own use.
        </p>
        <CloudLink href={cloudLinks.audience}>Open Audience</CloudLink>
      </li>
      <li>
        <strong>Create a Desktop app client</strong>
        <p>
          Under Clients, click Create client, pick <em>Desktop app</em>, then
          download the JSON file.
        </p>
        <CloudLink href={cloudLinks.clients}>Open Clients</CloudLink>
      </li>
      <li>
        <strong>Bring the file back here</strong>
        <p>
          Drop the downloaded <code>client_secret_….json</code> file into this
          window.
        </p>
      </li>
    </ol>
  );
}

/** Takes the client JSON by drop, picker or paste; or the ID and secret. */
export function ClientSetup({
  configuration,
  onConfigured,
}: {
  configuration: OAuthConfiguration;
  onConfigured: (configuration: OAuthConfiguration) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState(false);
  const [clientId, setClientId] = useState(configuration.clientId);
  const [secret, setSecret] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);

  const importText = async (text: string) => {
    setBusy(true);
    setError(undefined);
    try {
      onConfigured(await ipc.importOAuthClientFile(text));
    } catch (reason) {
      setError(
        errorMessage(reason, 'That file isn’t a Google OAuth client file.'),
      );
    } finally {
      setBusy(false);
    }
  };
  const importFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 64 * 1024) {
      setError('That file is too large to be an OAuth client file.');
      return;
    }
    await importText(await file.text());
  };

  // Pasting the JSON anywhere on the screen works too.
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement
      )
        return;
      const text = event.clipboardData?.getData('text') ?? '';
      if (text.includes('"client_id"')) {
        event.preventDefault();
        void importText(text);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
    // importText only uses stable setters and props.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="client-setup">
      <div
        className="drop-zone"
        data-dragging={dragging}
        data-busy={busy}
        role="button"
        tabIndex={0}
        aria-label="Choose your OAuth client JSON file"
        onClick={() => fileInput.current?.click()}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            fileInput.current?.click();
          }
        }}
        onDragOver={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setDragging(false);
          void importFile(event.dataTransfer.files[0]);
        }}
      >
        {busy ? (
          <span className="spinner" />
        ) : dragging ? (
          <Upload size={30} />
        ) : (
          <FileJson size={30} />
        )}
        <strong>
          {dragging
            ? 'Drop to use this file'
            : 'Drop your client_secret JSON file here'}
        </strong>
        <span>or click to choose it · you can also paste its contents</span>
        <input
          ref={fileInput}
          type="file"
          accept="application/json,.json"
          className="sr-only"
          tabIndex={-1}
          onChange={(event) => {
            void importFile(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
      </div>
      {error && (
        <p className="form-error" role="alert">
          <CircleAlert size={16} /> {error}
        </p>
      )}
      <button
        type="button"
        className="disclosure"
        aria-expanded={manual}
        onClick={() => setManual(!manual)}
      >
        <ChevronDown size={18} data-open={manual} /> Enter the client ID and
        secret instead
      </button>
      {manual && (
        <form
          className="manual-client"
          onSubmit={(event) => {
            event.preventDefault();
            setBusy(true);
            setError(undefined);
            ipc
              .updateGoogleOAuthConfiguration(
                clientId.trim(),
                secret.trim() || undefined,
              )
              .then(onConfigured)
              .catch((reason: unknown) =>
                setError(errorMessage(reason, 'Could not save the client.')),
              )
              .finally(() => setBusy(false));
          }}
        >
          <label className="outlined-field">
            <span>Client ID</span>
            <input
              value={clientId}
              spellCheck={false}
              placeholder="1234…apps.googleusercontent.com"
              onChange={(event) => setClientId(event.target.value)}
            />
          </label>
          <label className="outlined-field">
            <span>Client secret</span>
            <input
              type="password"
              value={secret}
              spellCheck={false}
              placeholder={
                configuration.clientSecretConfigured
                  ? 'Saved — leave blank to keep'
                  : 'GOCSPX-…'
              }
              onChange={(event) => setSecret(event.target.value)}
            />
          </label>
          <button
            type="submit"
            className="filled-button"
            disabled={
              busy ||
              !clientId.trim().endsWith('.apps.googleusercontent.com') ||
              (!secret.trim() && !configuration.clientSecretConfigured)
            }
          >
            Save client
          </button>
        </form>
      )}
    </div>
  );
}

const STEPS: { stage: Stage[]; label: string; detail: string }[] = [
  {
    stage: ['browser'],
    label: 'Sign in with your browser',
    detail: 'Choose your account and allow Gmail access',
  },
  {
    stage: ['exchanging', 'profile'],
    label: 'Securing your connection',
    detail: 'Exchanging a one-time code for access',
  },
  {
    stage: ['syncing', 'done'],
    label: 'Bringing in your mail',
    detail: 'Messages appear as they download',
  },
];

function stepIndex(stage: Stage): number {
  if (stage === 'idle') return -1;
  return STEPS.findIndex((step) => step.stage.includes(stage));
}

export function SignInProgress({
  progress,
  onCancel,
  onRetry,
  onContinue,
}: {
  progress: SignInState;
  onCancel: () => void;
  onRetry: () => void;
  onContinue: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const current = stepIndex(progress.stage);
  const failed = progress.stage === 'error';
  const finished = progress.stage === 'done' || progress.stage === 'syncing';

  return (
    <div className="signin-progress" aria-live="polite">
      <ol className="signin-steps">
        {STEPS.map((step, index) => {
          const state =
            failed && index === Math.max(0, current)
              ? 'error'
              : index < current || progress.stage === 'done'
                ? 'done'
                : index === current
                  ? 'active'
                  : 'waiting';
          return (
            <li key={step.label} data-state={state}>
              <span className="signin-steps__marker" aria-hidden="true">
                {state === 'done' ? (
                  <Check size={16} strokeWidth={3} />
                ) : state === 'error' ? (
                  <CircleAlert size={16} />
                ) : state === 'active' ? (
                  <span className="spinner spinner--small" />
                ) : (
                  index + 1
                )}
              </span>
              <span>
                <strong>{step.label}</strong>
                <small>
                  {index === 2 && progress.email && state !== 'waiting'
                    ? progress.email
                    : step.detail}
                </small>
              </span>
            </li>
          );
        })}
      </ol>

      {progress.stage === 'browser' && (
        <div className="signin-browser">
          <p>
            {progress.message ??
              'A browser window opened. Finish signing in there, then come back — this window updates by itself.'}
          </p>
          {progress.url && (
            <div className="signin-browser__actions">
              <button
                type="button"
                className="tonal-button"
                onClick={() => void ipc.openUrl(progress.url ?? '')}
              >
                <ExternalLink size={16} /> Open browser again
              </button>
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  void navigator.clipboard
                    .writeText(progress.url ?? '')
                    .then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    });
                }}
              >
                {copied ? <Check size={16} /> : <Copy size={16} />}{' '}
                {copied ? 'Link copied' : 'Copy link'}
              </button>
            </div>
          )}
        </div>
      )}

      {failed && (
        <div className="signin-error" role="alert">
          <p>{progress.message}</p>
        </div>
      )}

      <footer className="signin-progress__footer">
        {failed ? (
          <>
            <button type="button" className="text-button" onClick={onCancel}>
              Close
            </button>
            <button type="button" className="filled-button" onClick={onRetry}>
              <RefreshCw size={16} /> Try again
            </button>
          </>
        ) : finished ? (
          <button type="button" className="filled-button" onClick={onContinue}>
            {progress.stage === 'done'
              ? 'Done'
              : 'Continue — keep syncing in the background'}
          </button>
        ) : (
          <button type="button" className="text-button" onClick={onCancel}>
            Cancel
          </button>
        )}
      </footer>
    </div>
  );
}

/** Account add / reconnect from inside the app. */
export function SignInDialog({
  progress,
  reconnecting,
  onCancel,
  onRetry,
  onContinue,
}: {
  progress: SignInState;
  reconnecting?: string;
  onCancel: () => void;
  onRetry: () => void;
  onContinue: () => void;
}) {
  return (
    <Dialog
      label="Sign in with Google"
      title={
        reconnecting ? `Reconnect ${reconnecting}` : 'Add a Google account'
      }
      className="signin-dialog"
      dismissible={false}
      onClose={onCancel}
    >
      <SignInProgress
        progress={progress}
        onCancel={onCancel}
        onRetry={onRetry}
        onContinue={onContinue}
      />
    </Dialog>
  );
}

/** A draft waiting for its approval, as a picture. */
function ApprovalScene() {
  return (
    <div className="onboarding__scene" aria-hidden="true">
      <div className="scene-draft">
        <div className="scene-draft__who">
          <AgentAvatar size={28} />
          <span>
            <b>inbox-helper</b> wrote a reply
          </span>
        </div>
        <strong>Re: Dinner Saturday?</strong>
        <p>
          Hi Maya, Saturday at 7 works for us. Please book for four. Looking
          forward to it!
        </p>
        <div className="scene-draft__actions">
          <span>
            <Check size={15} /> Approve & send
          </span>
          <span>Edit</span>
        </div>
      </div>
    </div>
  );
}

/** First run: welcome → Google Cloud client → sign in → first sync. */
export function Onboarding({
  configuration,
  onConfigured,
  onSignedIn,
  onFinish,
}: {
  configuration: OAuthConfiguration;
  onConfigured: (configuration: OAuthConfiguration) => void;
  onSignedIn: (account: Account) => void;
  /** Leaves onboarding; the first sync keeps running in the background. */
  onFinish: () => void;
}) {
  const configured =
    Boolean(configuration.clientId) && configuration.clientSecretConfigured;
  const [step, setStep] = useState<'welcome' | 'client' | 'signin'>('welcome');
  const [guide, setGuide] = useState(false);
  const { progress, start, cancel } = useSignIn(onSignedIn);
  const signingIn = progress.stage !== 'idle';
  const finish = useRef(onFinish);
  useEffect(() => {
    finish.current = onFinish;
  });
  useEffect(() => {
    if (progress.stage !== 'done') return;
    const timer = setTimeout(() => finish.current(), 700);
    return () => clearTimeout(timer);
  }, [progress.stage]);

  const go = () => setStep(configured ? 'signin' : 'client');

  return (
    <main className="onboarding">
      <div className="onboarding__card" data-step={step}>
        <div className="onboarding__brand">
          <BrandMark />
        </div>

        {step === 'welcome' && (
          <section className="onboarding__step" key="welcome">
            <h1>Your Gmail, at home on your desktop</h1>
            <p className="onboarding__lead">
              Fast, private and offline-friendly, with every account in one
              place — and an approval queue for mail your agents write. Mail
              syncs straight between this computer and Google.
            </p>
            <ul className="onboarding__points">
              <li>
                <ShieldCheck size={20} /> Your sign-in stays in the system
                keyring
              </li>
              <li>
                <Bot size={20} /> Agents draft, you approve — nothing is sent
                without you
              </li>
              <li>
                <LockKeyhole size={20} /> Uses your own Google Cloud client
              </li>
            </ul>
            <button
              type="button"
              className="filled-button filled-button--large"
              data-autofocus
              onClick={go}
              autoFocus
            >
              Get started <ArrowRight size={18} />
            </button>
          </section>
        )}

        {step === 'client' && (
          <section className="onboarding__step" key="client">
            <p className="onboarding__eyebrow">Step 1 of 2</p>
            <h1>Connect your Google Cloud client</h1>
            <p className="onboarding__lead">
              Google requires desktop apps that read Gmail to have their own
              OAuth client. It takes about five minutes, once.
            </p>
            <ClientSetup
              configuration={configuration}
              onConfigured={(value) => {
                onConfigured(value);
                setStep('signin');
              }}
            />
            <button
              type="button"
              className="disclosure"
              aria-expanded={guide}
              onClick={() => setGuide(!guide)}
            >
              <ChevronDown size={18} data-open={guide} /> How do I get this
              file?
            </button>
            {guide && <SetupSteps />}
            <footer className="onboarding__nav">
              <button
                type="button"
                className="text-button"
                onClick={() => setStep('welcome')}
              >
                <ArrowLeft size={16} /> Back
              </button>
            </footer>
          </section>
        )}

        {step === 'signin' && (
          <section className="onboarding__step" key="signin">
            <p className="onboarding__eyebrow">
              {configured ? 'Almost there' : 'Step 2 of 2'}
            </p>
            <h1>
              {progress.stage === 'done'
                ? 'You’re all set'
                : signingIn
                  ? 'Signing you in'
                  : 'Sign in to Google'}
            </h1>
            {!signingIn ? (
              <>
                <p className="onboarding__lead">
                  Your browser will open so you can choose an account. Allow
                  access to Gmail, then come back here.
                </p>
                <button
                  type="button"
                  className="signin-button"
                  data-autofocus
                  autoFocus
                  onClick={() => start()}
                >
                  <KeyRound size={20} /> Sign in with Google
                </button>
                <p className="onboarding__hint">
                  See “Google hasn’t verified this app”? That’s expected for
                  your own client — choose Continue.
                </p>
                <footer className="onboarding__nav">
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => setStep('client')}
                  >
                    <ArrowLeft size={16} /> Change OAuth client
                  </button>
                </footer>
              </>
            ) : (
              <SignInProgress
                progress={progress}
                onCancel={cancel}
                onRetry={() => start()}
                onContinue={onFinish}
              />
            )}
          </section>
        )}
      </div>
      <ApprovalScene />
    </main>
  );
}

export function ReauthBanner({
  accounts,
  onReconnect,
}: {
  accounts: readonly Account[];
  onReconnect: (account: Account) => void;
}) {
  const expired = accounts.filter((account) => account.needsReauth);
  if (expired.length === 0) return null;
  return (
    <div className="banner" role="alert">
      <CircleAlert size={20} />
      <span>
        {expired.length === 1
          ? `Google access for ${expired[0].email} has expired. Its mail won’t sync until you reconnect.`
          : `Google access for ${String(expired.length)} accounts has expired.`}
        <small>
          Happens every week? Google does that while your Cloud app is in
          testing.{' '}
          <button
            type="button"
            className="link-button"
            onClick={() => void ipc.openUrl(cloudLinks.audience)}
          >
            Publish the app <ExternalLink size={12} aria-hidden="true" />
          </button>{' '}
          to stay signed in.
        </small>
      </span>
      <button
        type="button"
        className="text-button text-button--strong"
        onClick={() => onReconnect(expired[0])}
      >
        Reconnect
      </button>
    </div>
  );
}
