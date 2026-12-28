import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, CheckCircle2, Info, CircleAlert, Trash2 } from "lucide-react";
import { subscribeAppDialog } from "./dialogService";
import "./AppDialog.css";

const ICONS = {
  danger: Trash2,
  warning: AlertTriangle,
  error: CircleAlert,
  success: CheckCircle2,
  confirmation: Info,
  information: Info,
  prompt: Info,
};

export default function AppDialog() {
  const [queue, setQueue] = useState([]);
  const queueRef = useRef([]);
  const promptRef = useRef(null);
  const dialogRef = useRef(null);
  const previouslyFocusedRef = useRef(null);

  const setQueueAndRef = (next) => {
    queueRef.current = next;
    setQueue(next);
  };

  useEffect(() => {
    const receive = (request) => setQueueAndRef([...queueRef.current, request]);
    const unsubscribe = subscribeAppDialog(receive);
    const cancelAll = () => {
      queueRef.current.forEach((request) => {
        if (!request.settled) {
          request.settled = true;
          request.resolve(request.type === "prompt" ? null : false);
        }
      });
      setQueueAndRef([]);
    };
    window.addEventListener("erp:session-expired", cancelAll);
    window.addEventListener("erp:tenant-changed", cancelAll);
    window.addEventListener("erp:logout", cancelAll);
    window.addEventListener("beforeunload", cancelAll);
    return () => {
      unsubscribe();
      cancelAll();
      window.removeEventListener("erp:session-expired", cancelAll);
      window.removeEventListener("erp:tenant-changed", cancelAll);
      window.removeEventListener("erp:logout", cancelAll);
      window.removeEventListener("beforeunload", cancelAll);
    };
  }, []);

  const current = queue[0] || null;

  useEffect(() => {
    if (!current) return undefined;
    previouslyFocusedRef.current = document.activeElement;
    window.setTimeout(() => {
      if (current.type === "prompt") promptRef.current?.focus();
      else dialogRef.current?.querySelector(".erp-app-dialog-cancel, .erp-app-dialog-confirm")?.focus();
    }, 0);
    return () => {
      if (previouslyFocusedRef.current instanceof HTMLElement) previouslyFocusedRef.current.focus();
    };
  }, [current?.id]);

  const settle = (value) => {
    if (!current || current.settled) return;
    current.settled = true;
    current.resolve(value);
    setQueueAndRef(queueRef.current.slice(1));
  };

  if (!current) return null;
  const Icon = ICONS[current.type] || Info;
  const canPrompt = current.type === "prompt";

  return createPortal(
    <div
      className="erp-app-dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) settle(canPrompt ? null : false);
      }}
    >
      <section
        ref={dialogRef}
        className="erp-app-dialog"
        role={current.type === "error" || current.type === "warning" ? "alertdialog" : "dialog"}
        aria-modal="true"
        aria-labelledby="erp-app-dialog-title"
        aria-describedby="erp-app-dialog-description"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            settle(canPrompt ? null : false);
            return;
          }
          if (event.key !== "Tab") return;
          const controls = Array.from(dialogRef.current?.querySelectorAll("button, input") || []).filter((node) => !node.disabled);
          if (!controls.length) return;
          const first = controls[0];
          const last = controls[controls.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }}
      >
        <div className={`erp-app-dialog-icon erp-app-dialog-icon--${current.type}`} aria-hidden="true">
          <Icon size={20} />
        </div>
        <div className="erp-app-dialog-copy">
          <h2 id="erp-app-dialog-title">{current.title}</h2>
          <p id="erp-app-dialog-description">{current.message}</p>
          {canPrompt && (
            <input
              ref={promptRef}
              className="erp-app-dialog-input"
              type={current.inputType || "text"}
              defaultValue={current.defaultValue}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  settle(event.currentTarget.value);
                }
              }}
            />
          )}
        </div>
        <div className="erp-app-dialog-actions">
          {current.cancelText && (
            <button
              type="button"
              className="erp-app-dialog-cancel"
              onClick={() => settle(canPrompt ? null : false)}
            >
              {current.cancelText}
            </button>
          )}
          <button
            type="button"
            className={`erp-app-dialog-confirm${current.type === "danger" ? " erp-app-dialog-confirm--danger" : ""}`}
            onClick={() => {
              if (canPrompt) settle(promptRef.current?.value ?? current.defaultValue);
              else settle(true);
            }}
          >
            {current.confirmText}
          </button>
        </div>
      </section>
    </div>,
    document.body
  );
}
