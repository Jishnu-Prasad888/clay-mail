import { useState } from 'react';
import { Bot } from 'lucide-react';
import type { Account } from '../domain';
import { avatarColor } from '../lib/format';

/** A signed-in account's picture, or its initial. */
export function Avatar({
  account,
  size = 32,
  color,
}: {
  account?: Account;
  size?: number;
  /** The account's color, so several accounts tell apart at a glance. */
  color?: string;
}) {
  const [failed, setFailed] = useState(false);
  if (account?.avatarUrl && !failed) {
    return (
      <img
        className="avatar avatar--image"
        src={account.avatarUrl}
        alt=""
        width={size}
        height={size}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
      />
    );
  }
  const letter = ((account ? account.displayName || account.email : '') || '?')
    .slice(0, 1)
    .toUpperCase();
  return (
    <span
      className="avatar"
      style={{
        width: size,
        height: size,
        fontSize: size * 0.45,
        background: color,
      }}
      aria-hidden="true"
    >
      {letter}
    </span>
  );
}

/** A correspondent's initial on a stable color. */
export function SenderAvatar({
  name,
  email,
  size = 40,
}: {
  name: string;
  email: string;
  size?: number;
}) {
  return (
    <span
      className="avatar"
      style={{
        width: size,
        height: size,
        fontSize: size * 0.42,
        background: avatarColor(email || name),
      }}
      aria-hidden="true"
    >
      {(name || email || '?').trim().slice(0, 1).toUpperCase()}
    </span>
  );
}

export function AgentAvatar({ size = 40 }: { size?: number }) {
  return (
    <span
      className="avatar avatar--agent"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <Bot size={size * 0.55} />
    </span>
  );
}
