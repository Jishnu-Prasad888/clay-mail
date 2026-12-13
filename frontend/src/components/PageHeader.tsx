import type { ReactNode } from 'react';
import { Plus } from 'lucide-react';

/** The panel above a page: what it shows, and what to do there. */
export function PageHeader({
  title,
  detail,
  children,
}: {
  title: string;
  detail?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div className="page-header__text">
        <h1>{title}</h1>
        {detail && <p>{detail}</p>}
      </div>
      {children}
    </header>
  );
}

export function ComposeButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      className="filled-button compose-button"
      title="Compose (c)"
      onClick={onClick}
    >
      <Plus size={15} /> Compose
    </button>
  );
}
