import { useEffect, useId, useRef } from 'react';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Xác nhận',
  cancelLabel = 'Hủy',
  destructive = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.returnValue = '';
      if (typeof dialog.showModal === 'function') {
        dialog.showModal();
      } else {
        dialog.setAttribute('open', '');
      }
    } else if (!open && dialog.open) {
      if (typeof dialog.close === 'function') {
        dialog.close();
      } else {
        dialog.removeAttribute('open');
      }
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      const val = dialog.returnValue;
      dialog.returnValue = '';
      if (val === 'confirm') {
        onConfirm();
      } else {
        onCancel();
      }
    };

    dialog.addEventListener('close', handleClose);
    return () => dialog.removeEventListener('close', handleClose);
  }, [onConfirm, onCancel]);

  return (
    <dialog
      ref={dialogRef}
      className="confirm-dialog"
      aria-labelledby={titleId}
      aria-describedby={descId}
    >
      <h1 id={titleId} style={{ margin: '0 0 12px', fontSize: '1.25rem' }}>
        {title}
      </h1>
      <p id={descId} style={{ margin: 0, color: 'var(--neu-text)' }}>
        {description}
      </p>
      <div className="dialog-actions">
        <button
          type="button"
          className="button button--sm"
          autoFocus
          onClick={() => {
            const dlg = dialogRef.current;
            if (dlg && typeof dlg.close === 'function' && dlg.open) {
              dlg.close('cancel');
            } else {
              onCancel();
            }
          }}
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          className={destructive ? 'button button--sm button--danger' : 'button button--sm button--primary'}
          onClick={() => {
            const dlg = dialogRef.current;
            if (dlg && typeof dlg.close === 'function' && dlg.open) {
              dlg.close('confirm');
            } else {
              onConfirm();
            }
          }}
        >
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
