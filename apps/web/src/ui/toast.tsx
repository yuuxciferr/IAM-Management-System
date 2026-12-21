import { createContext, type ReactNode, use, useCallback, useState } from 'react';

interface Toast {
  kind: 'ok' | 'error';
  text: string;
}

const ToastContext = createContext<(toast: Toast) => void>(() => {});
export const useToast = () => use(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<(Toast & { id: number })[]>([]);
  const show = useCallback((toast: Toast) => {
    const id = Date.now() + Math.random();
    setToasts((current) => [...current.slice(-2), { ...toast, id }]);
    setTimeout(
      () => setToasts((current) => current.filter((t) => t.id !== id)),
      toast.kind === 'error' ? 9000 : 4000,
    );
  }, []);
  return (
    <ToastContext value={show}>
      {children}
      <div
        className="fixed inset-x-4 bottom-4 z-50 grid justify-items-end gap-2"
        role="status"
        aria-live="polite"
      >
        {toasts.map((toast) => (
          <p
            key={toast.id}
            className={`max-w-md rounded-md border px-4 py-2.5 text-sm shadow-lg ${
              toast.kind === 'error'
                ? 'border-danger/40 bg-danger-wash text-danger'
                : 'border-line bg-surface text-ink'
            }`}
          >
            {toast.text}
          </p>
        ))}
      </div>
    </ToastContext>
  );
}
