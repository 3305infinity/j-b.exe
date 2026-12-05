"use client";

import * as React from "react";
import { Info, X } from "lucide-react";

interface Toast {
  id: number;
  title: string;
  description?: string;
}

const ToastContext = React.createContext<{
  toast: (title: string, description?: string) => void;
} | null>(null);

/** Minimal toast surface — used to explain demo-only actions honestly. */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = React.useState<Toast[]>([]);
  const nextId = React.useRef(0);

  const dismiss = React.useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toast = React.useCallback(
    (title: string, description?: string) => {
      const id = nextId.current++;
      setToasts((prev) => [...prev.slice(-2), { id, title, description }]);
      setTimeout(() => dismiss(id), 4500);
    },
    [dismiss],
  );

  const value = React.useMemo(() => ({ toast }), [toast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed bottom-5 left-1/2 z-[100] flex w-[min(420px,calc(100vw-2rem))] -translate-x-1/2 flex-col gap-2"
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            className="pointer-events-auto flex animate-pop items-start gap-3 rounded-xl border border-line-strong bg-surface-2 p-3.5 shadow-[0_24px_60px_-18px_rgb(0_0_0/0.55)]"
          >
            <Info className="mt-0.5 size-4 shrink-0 text-brand-sky" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-foreground">{t.title}</p>
              {t.description && (
                <p className="mt-0.5 text-[13px] leading-snug text-muted">
                  {t.description}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => dismiss(t.id)}
              aria-label="Dismiss notification"
              className="rounded-md p-1 text-muted-2 transition-colors hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = React.useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within <ToastProvider>");
  return ctx;
}
