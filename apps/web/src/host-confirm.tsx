export function HostConfirm({
  message,
  confirmLabel,
  stale,
  disabled,
  busy,
  onConfirm,
  onCancel,
}: Readonly<{
  message: string;
  confirmLabel: string;
  stale: boolean;
  disabled: boolean;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}>) {
  return (
    <div className="host-confirm">
      <p>{message}</p>
      {stale && (
        <output>
          Börsläget har ändrats. Avbryt och öppna bekräftelsen igen.
        </output>
      )}
      <div className="lobby-actions">
        <button
          type="button"
          disabled={disabled || busy || stale}
          onClick={onConfirm}
        >
          {confirmLabel}
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          Avbryt
        </button>
      </div>
    </div>
  );
}
