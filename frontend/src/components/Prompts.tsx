import { Dialog } from './ui/Dialog';

export function ConfirmDialog({
  title,
  message,
  confirm,
  cancel = 'Cancel',
  danger = false,
  onConfirm,
  onCancel,
}: {
  title?: string;
  message: string;
  confirm: string;
  cancel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Dialog
      label={title ?? message}
      title={title}
      className="prompt-dialog"
      onClose={onCancel}
      actions={
        <>
          <button
            type="button"
            className="text-button"
            data-autofocus={danger || undefined}
            onClick={onCancel}
          >
            {cancel}
          </button>
          <button
            type="button"
            className="text-button text-button--strong"
            data-danger={danger}
            data-autofocus={!danger || undefined}
            onClick={onConfirm}
          >
            {confirm}
          </button>
        </>
      }
    >
      <p>{message}</p>
    </Dialog>
  );
}
