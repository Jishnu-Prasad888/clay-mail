import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ImageOff, MoreHorizontal } from 'lucide-react';
import {
  buildEmailDoc,
  NOMINAL_HEIGHT,
  type FrameMessage,
} from '../lib/emailDoc';

type MessageBodyProps = {
  html?: string;
  text?: string;
  allowImages: boolean;
  /** Let the mail run its own scripts inside the sandboxed frame. */
  allowScripts?: boolean;
  dark: boolean;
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
  dark,
  onLink,
}: MessageBodyProps) {
  const [imagesShown, setImagesShown] = useState(false);
  const showImages = allowImages || imagesShown;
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
        scripts: allowScripts,
      }),
    [html, text, showImages, showQuoted, dark, allowScripts],
  );
  // Layout effects, not effects: the frame reports its height as soon as it has
  // parsed, which can be before passive effects run, and it won't repeat it.
  const token = useRef(doc.token);
  useLayoutEffect(() => {
    token.current = doc.token;
  });
  const link = useRef(onLink);
  useLayoutEffect(() => {
    link.current = onLink;
  });

  // The app's frame script reports link clicks and the mail's height. Links open in the default browser (mailto opens the composer).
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
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  return (
    <div className="message-body" data-plain={!html?.trim()}>
      {doc.blockedImages && (
        <div className="images-bar">
          <ImageOff size={16} />
          <span>Images from the web are hidden to protect your privacy.</span>
          <button
            type="button"
            className="text-button"
            onClick={() => setImagesShown(true)}
          >
            Show images
          </button>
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
        onLoad={() => setLoaded(true)}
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
