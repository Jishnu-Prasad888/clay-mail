import { X } from 'lucide-react';

/** A label, with the color it has in Gmail as a dot. */
export function LabelChip({
  name,
  color,
  onRemove,
}: {
  name: string;
  color?: string;
  onRemove?: () => void;
}) {
  return (
    <span className="label-chip">
      {color && <span className="label-dot" style={{ background: color }} />}
      <span className="label-chip__name">{name}</span>
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove label ${name}`}
          onClick={onRemove}
        >
          <X size={11} />
        </button>
      )}
    </span>
  );
}
