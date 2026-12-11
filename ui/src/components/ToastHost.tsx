import { X } from "lucide-react";
import type { ToastItem } from "../types/lead";

interface ToastHostProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

export function ToastHost({ toasts, onDismiss }: ToastHostProps) {
  if (toasts.length === 0) return null;

  return (
    <div className="toast-stack" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast-item toast-item--${toast.tone}`}>
          <div>
            <div style={{ fontWeight: 600 }}>{toast.title}</div>
            {toast.detail && (
              <div style={{ fontSize: "0.8rem", color: "var(--ink-secondary)", marginBlockStart: "0.15rem" }}>
                {toast.detail}
              </div>
            )}
          </div>
          <button
            type="button"
            className="btn btn--sm btn--icon btn--ghost"
            onClick={() => onDismiss(toast.id)}
            aria-label="Dismiss notification"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}
