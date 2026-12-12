import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { MoreHorizontal, ShieldAlert, ShieldCheck } from 'lucide-react';
import {
  buildEmailDoc,
  NOMINAL_HEIGHT,
  PING,
  type FrameMessage,
} from '../lib/emailDoc';
import { forwardKey } from '../lib/keys';

const PINGS = 8;

type MessageBodyProps = {
  html?: string;
  text?: string;
  allowImages: boolean;
  /** Let the mail run its own scripts inside the sandboxed frame. */
  allowScripts?: boolean;
  /** Mail in Spam: no images or scripts, and no way to turn them on. */
  spam?: boolean;
  /** Who sent the mail. Without one, its scripts can't be turned on. */
  sender?: {
    email: string;
    /** Gmail confirmed that the mail really comes from this address. */
    confirmed: boolean;
    /** The user allowed this sender before. */
    allowed: boolean;
    onAllow: () => void;
  };
  dark: boolean;
  /** Gets shortcut keys pressed inside the mail. */
  onKey?: (key: string, repeat: boolean) => void;
  onLink: (url: string) => void;
};

/**
 * Renders an email in a sandboxed frame that can't reach the app. Images from
 * the web and the mail's own scripts run only when allowed; links open in the
 * default browser.
 */
export function MessageBody({
  html,
  text,
  allowImages,
  allowScripts = false,
  spam = false,
  sender,
  dark,
  onKey = forwardKey,
  onLink,
}: MessageBodyProps) {
  // Allowed for as long as this mail is open.
  const [once, setOnce] = useState(false);
  // Anyone can write an allowed sender's address on a mail, so being on the
  // list only counts when Gmail confirmed it.
  const trusted = sender?.allowed === true && sender.confirmed;
  const showImages = !spam && (allowImages || once || trusted);
  // The mail's script replaced it with another page: show it again, without.
  const [left, setLeft] = useState(false);
  const scripts =
    (allowScripts || trusted || (once && sender !== undefined)) &&
    !spam &&
    !left;
  const [showQuoted, setShowQuoted] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState<number>();
  const [loaded, setLoaded] = useState(false);
  const doc = useMemo(
    () =>
      buildEmailDoc(html, text, {
        showImages,
        showQuoted,
        dark,
        scripts,
      }),
    [html, text, showImages, showQuoted, dark, scripts],
  );
  // Layout effects, not effects: the frame reports its height as soon as it has
  // parsed, which can be before passive effects run, and it won't repeat it.
  const token = useRef(doc.token);
  useLayoutEffect(() => {
    token.current = doc.token;
  });
  const link = useRef(onLink);
  const keys = useRef(onKey);
  useLayoutEffect(() => {
    link.current = onLink;
    keys.current = onKey;
  });

  // Each page that loads in the frame is asked whether it is still the mail.
  const pings = useRef<ReturnType<typeof setInterval>>(undefined);
  const settle = useCallback(() => {
    clearInterval(pings.current);
    pings.current = undefined;
  }, []);
  useEffect(() => settle, [settle, doc]);
  const check = () => {
    settle();
    if (!doc.live) return;
    let asked = 0;
    pings.current = setInterval(() => {
      if (asked++ < PINGS) {
        frame.current?.contentWindow?.postMessage(PING, '*');
        return;
      }
      settle();
      setLeft(true);
    }, 250);
  };

  // The app's frame script reports link clicks, shortcut keys and the mail's
  // height. Links open in the default browser (mailto opens the composer).
  useLayoutEffect(() => {
    const onMessage = (event: MessageEvent<unknown>) => {
      const iframe = frame.current;
      if (!iframe?.contentWindow || event.source !== iframe.contentWindow)
        return;
      // Mail scripts share the frame and can post too; only the app's frame
      // script knows this document's token.
      const data = event.data as Partial<FrameMessage> | null;
      if (data?.claymail !== token.current) return;
      if (data.type === 'height' && typeof data.value === 'number') {
        setHeight(Math.min(60_000, Math.max(24, Math.ceil(data.value))));
      } else if (data.type === 'link' && typeof data.href === 'string') {
        const href = data.href.trim();
        if (/^(https?:|mailto:)/i.test(href)) link.current(href);
      } else if (data.type === 'key' && typeof data.key === 'string') {
        keys.current(data.key, data.repeat === true);
      } else if (data.type === 'here') {
        settle();
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [settle]);

  // Scripts stay out of the notice when nothing here can turn them on.
  const noScripts = doc.blockedScripts && sender !== undefined && !left;
  const blocked =
    doc.blockedImages && noScripts
      ? 'Images from the web and scripts'
      : doc.blockedImages
        ? 'Images from the web'
        : noScripts
          ? 'Scripts'
          : undefined;

  return (
    <div className="message-body" data-plain={!html?.trim()}>
      {blocked && (
        <div className="images-bar">
          <ShieldCheck size={16} />
          <span>
            {spam
              ? `${blocked} are off in Spam. If this mail is safe, mark it as not spam.`
              : `${blocked} are off in this mail.`}
            {!spam && sender && !sender.confirmed && (
              <small>
                {sender.allowed
                  ? `You allowed ${sender.email}, but Gmail couldn’t confirm this mail is really from them.`
                  : 'Gmail couldn’t confirm who sent it, so this can’t be remembered.'}
              </small>
            )}
          </span>
          {!spam && (
            <button
              type="button"
              className="text-button"
              onClick={() => setOnce(true)}
            >
              {sender ? 'Allow once' : 'Show images'}
            </button>
          )}
          {!spam && sender?.confirmed && (
            <button
              type="button"
              className="text-button"
              title={`Always allow images and scripts in mail from ${sender.email}`}
              onClick={sender.onAllow}
            >
              Allow for this sender
            </button>
          )}
        </div>
      )}
      {left && (
        <div className="images-bar" role="alert">
          <ShieldAlert size={16} />
          <span>
            This mail tried to replace itself with another page, so its scripts
            were turned off.
          </span>
        </div>
      )}
      <iframe
        ref={frame}
        title="Message content"
        className="message-frame"
        data-plain={!html?.trim()}
        // Forms only so the mail's scripts get submit events; its policy still
        // blocks sending one anywhere.
        sandbox={doc.live ? 'allow-scripts allow-forms' : 'allow-scripts'}
        referrerPolicy="no-referrer"
        srcDoc={doc.html}
        data-ready={height !== undefined || loaded}
        onLoad={() => {
          setLoaded(true);
          check();
        }}
        // Until the mail reports its height, leave enough to read and scroll.
        // Scripts measure the window as they start, so give them a usual one.
        style={{
          height: height ?? (doc.live ? NOMINAL_HEIGHT : loaded ? 480 : 80),
        }}
      />
      {(doc.trimmed || showQuoted) && (
        <button
          type="button"
          className="quoted-toggle"
          aria-label={showQuoted ? 'Hide quoted text' : 'Show trimmed content'}
          title={showQuoted ? 'Hide quoted text' : 'Show trimmed content'}
          aria-expanded={showQuoted}
          onClick={() => setShowQuoted(!showQuoted)}
        >
          <MoreHorizontal size={18} />
        </button>
      )}
    </div>
  );
}
