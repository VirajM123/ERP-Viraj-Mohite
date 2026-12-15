import { useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle } from "lucide-react";
import "./FormExitGuard.css";

export function useFormExitGuard() {
  const [dirty, setDirty] = useState(false);
  const [pendingAction, setPendingAction] = useState(null);

  const markDirty = useCallback(() => setDirty(true), []);
  const resetDirty = useCallback(() => {
    setDirty(false);
    setPendingAction(null);
  }, []);
  const requestCancel = useCallback((onDiscard, { saving = false } = {}) => {
    if (saving || typeof onDiscard !== "function") return;
    if (!dirty) {
      onDiscard();
      return;
    }
    setPendingAction(() => onDiscard);
  }, [dirty]);

  const dialog = pendingAction && createPortal(
    <div className="erp-discard-dialog-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) setPendingAction(null);
    }}>
      <section
        className="erp-discard-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="erp-discard-dialog-title"
        aria-describedby="erp-discard-dialog-description"
        onKeyDown={(event) => {
          if (event.key === "Escape") setPendingAction(null);
        }}
      >
        <div className="erp-discard-dialog-icon" aria-hidden="true"><AlertTriangle size={20} /></div>
        <div className="erp-discard-dialog-copy">
          <h2 id="erp-discard-dialog-title">Unsaved changes</h2>
          <p id="erp-discard-dialog-description">You have unsaved changes. Are you sure you want to discard them?</p>
        </div>
        <div className="erp-discard-dialog-actions">
          <button type="button" className="erp-discard-keep" autoFocus onClick={() => setPendingAction(null)}>
            Keep Editing
          </button>
          <button type="button" className="erp-discard-confirm" onClick={() => {
            const action = pendingAction;
            setPendingAction(null);
            setDirty(false);
            action();
          }}>
            Discard Changes
          </button>
        </div>
      </section>
    </div>,
    document.body
  );

  return { dirty, markDirty, resetDirty, requestCancel, dialog };
}
