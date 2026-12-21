import { Check, Copy, X } from 'lucide-react';
import {
  type ButtonHTMLAttributes,
  type FormEvent,
  type InputHTMLAttributes,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { Link } from 'react-router';
import type { RequestError } from '../api.ts';

type Tone = 'primary' | 'plain' | 'danger';
const TONES: Record<Tone, string> = {
  primary: 'border-accent bg-accent text-on-accent hover:bg-accent-strong hover:border-accent-strong',
  plain: 'border-line bg-surface text-ink hover:bg-sunken',
  danger: 'border-danger/50 bg-surface text-danger hover:bg-danger-wash',
};

export function Button({
  tone = 'plain',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone }) {
  return (
    <button
      type="button"
      {...props}
      className={`inline-flex min-h-9 items-center justify-center gap-2 rounded-md border px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-55 ${TONES[tone]} ${className}`}
    />
  );
}

export function PageHeader({
  title,
  intro,
  actions,
  back,
}: {
  title: ReactNode;
  intro?: ReactNode;
  actions?: ReactNode;
  back?: { to: string; label: string };
}) {
  return (
    <header className="mb-6 flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        {back && (
          <Link to={back.to} className="text-sm text-accent hover:underline">
            {back.label}
          </Link>
        )}
        <h1 className="text-2xl font-semibold tracking-tight text-balance">{title}</h1>
        {intro && <p className="mt-1 max-w-[65ch] text-soft">{intro}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  );
}

export function Panel({
  title,
  actions,
  children,
  className = '',
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`min-w-0 rounded-lg border border-line bg-surface ${className}`}>
      {title && (
        <div className="flex min-h-13 flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2">
          <h2 className="font-semibold">{title}</h2>
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function Badge({
  tone = 'neutral',
  children,
}: {
  tone?: 'neutral' | 'accent' | 'warn' | 'danger';
  children: ReactNode;
}) {
  const tones = {
    neutral: 'bg-sunken text-soft ring-line',
    accent: 'bg-accent-wash text-accent ring-accent/25',
    warn: 'bg-warn-wash text-warn ring-warn/25',
    danger: 'bg-danger-wash text-danger ring-danger/25',
  };
  return (
    <span
      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset ${tones[tone]}`}
    >
      {children}
    </span>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="px-4 py-6 text-sm text-soft">{children}</p>;
}

export function Loading() {
  return (
    <p className="px-4 py-6 text-sm text-soft" aria-busy="true">
      Loading
    </p>
  );
}

export function Failed({ error, retry }: { error: RequestError; retry?: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-6 text-sm">
      <p className="text-danger">{error.message}</p>
      {retry && <Button onClick={retry}>Try again</Button>}
    </div>
  );
}

/** Renders the loading and error states of a query, and its data once there is some. */
export function Loaded<T>({
  of,
  children,
}: {
  of: { data?: T; error: RequestError | null; refetch: () => unknown };
  children: (data: T) => ReactNode;
}) {
  if (of.data !== undefined) return children(of.data);
  if (of.error) return <Failed error={of.error} retry={() => of.refetch()} />;
  return <Loading />;
}

export function Table({ head, children }: { head: ReactNode[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-line text-soft">
            {head.map((cell, i) => (
              <th key={i} scope="col" className="px-4 py-2.5 font-medium whitespace-nowrap">
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line [&_td]:px-4 [&_td]:py-2.5">{children}</tbody>
      </table>
    </div>
  );
}

const CONTROL =
  'min-h-9 w-full rounded-md border border-line bg-surface px-3 py-1.5 text-sm text-ink placeholder:text-soft/70 aria-invalid:border-danger';

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`${CONTROL} ${props.className ?? ''}`} />;
}

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`${CONTROL} ${props.className ?? ''}`} />;
}

export function Field({
  label,
  hint,
  error,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string; error?: string }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium">
        {label}
      </label>
      <Input id={id} aria-invalid={error ? true : undefined} aria-describedby={`${id}-note`} {...props} />
      {(error || hint) && (
        <p id={`${id}-note`} className={`mt-1 text-xs ${error ? 'text-danger' : 'text-soft'}`}>
          {error ?? hint}
        </p>
      )}
    </div>
  );
}

export function SelectField({
  label,
  children,
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement> & { label: string }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium">
        {label}
      </label>
      <Select id={id} {...props}>
        {children}
      </Select>
    </div>
  );
}

export function Dialog({
  title,
  children,
  onClose,
  wide,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-label={title}
      className={`m-auto w-[calc(100%-2rem)] rounded-lg border border-line bg-surface text-ink shadow-2xl ${wide ? 'max-w-2xl' : 'max-w-lg'}`}
    >
      <div className="flex items-center justify-between border-b border-line px-5 py-3">
        <h2 className="text-lg font-semibold">{title}</h2>
        <button
          type="button"
          onClick={() => ref.current?.close()}
          className="-mr-2 rounded p-2 text-soft hover:text-ink"
          aria-label="Close"
        >
          <X size={18} />
        </button>
      </div>
      <div className="px-5 py-4">{children}</div>
    </dialog>
  );
}

/** Collects named inputs as strings. Checkboxes and lists are handled by the caller. */
export function Form({
  onSubmit,
  submit,
  pending,
  onCancel,
  children,
}: {
  onSubmit: (values: Record<string, string>) => void;
  submit: string;
  pending: boolean;
  onCancel?: () => void;
  children: ReactNode;
}) {
  const handle = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const entries = [...new FormData(event.currentTarget)].map(([k, v]) => [k, String(v)]);
    onSubmit(Object.fromEntries(entries));
  };
  return (
    <form onSubmit={handle} noValidate className="grid gap-4">
      {children}
      <div className="flex justify-end gap-2 pt-1">
        {onCancel && <Button onClick={onCancel}>Cancel</Button>}
        <Button type="submit" tone="primary" disabled={pending}>
          {submit}
        </Button>
      </div>
    </form>
  );
}

export function Confirm({
  title,
  children,
  action,
  pending,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  action: string;
  pending: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog title={title} onClose={onClose}>
      <div className="grid gap-5">
        <div className="text-sm text-soft">{children}</div>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button tone="danger" onClick={onConfirm} disabled={pending}>
            {action}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** A value that is shown exactly once, such as a password or a client secret. */
export function OneTimeSecret({
  title,
  note,
  value,
  onClose,
}: {
  title: string;
  note: string;
  value: string;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <Dialog title={title} onClose={onClose}>
      <p className="text-sm text-soft">{note}</p>
      <div className="my-4 flex items-center gap-2 rounded-md border border-line bg-sunken p-2 pl-3">
        <code className="min-w-0 flex-1 font-mono text-sm break-all" data-testid="secret">
          {value}
        </code>
        <Button
          onClick={() => navigator.clipboard.writeText(value).then(() => setCopied(true))}
          aria-label={copied ? 'Copied' : 'Copy'}
        >
          {copied ? <Check size={16} /> : <Copy size={16} />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <div className="flex justify-end">
        <Button tone="primary" onClick={onClose}>
          Done
        </Button>
      </div>
    </Dialog>
  );
}

const DATE = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const RELATIVE = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

export function Time({ value }: { value: string | number }) {
  const date = new Date(value);
  const minutes = Math.round((date.getTime() - Date.now()) / 60_000);
  const text =
    minutes > -60
      ? RELATIVE.format(Math.min(0, minutes), 'minute')
      : minutes > -1440
        ? RELATIVE.format(Math.round(minutes / 60), 'hour')
        : DATE.format(date);
  return (
    <time dateTime={date.toISOString()} title={DATE.format(date)} className="whitespace-nowrap">
      {text}
    </time>
  );
}

/** Text filter that waits for a pause in typing. */
export function Search({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
}) {
  const [text, setText] = useState(value);
  useEffect(() => {
    if (text === value) return;
    const timer = setTimeout(() => onChange(text), 250);
    return () => clearTimeout(timer);
  }, [text, value, onChange]);
  return (
    <Input
      type="search"
      aria-label={label}
      placeholder={label}
      value={text}
      onChange={(e) => setText(e.target.value)}
      className="max-w-72"
    />
  );
}
