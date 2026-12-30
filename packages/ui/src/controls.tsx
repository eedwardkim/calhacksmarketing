import { type ComponentProps, type ReactNode, useId } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'plain';

export function Button({ variant = 'secondary', type = 'button', className, ...rest }: ComponentProps<'button'> & { variant?: ButtonVariant }) {
  return <button type={type} className={join('wg-button', className)} data-variant={variant} {...rest} />;
}

/** A link that looks like a button, for navigation and downloads. */
export function LinkButton({ variant = 'secondary', className, ...rest }: ComponentProps<'a'> & { variant?: ButtonVariant }) {
  return <a className={join('wg-button', className)} data-variant={variant} {...rest} />;
}

interface FieldProps {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  wide?: boolean;
}

function Field({ id, label, hint, error, wide, children }: FieldProps & { id: string; children: ReactNode }) {
  return (
    <div className={join('wg-field', wide && 'wg-wide')}>
      <label htmlFor={id}>{label}</label>
      {children}
      {hint ? <span id={`${id}-hint`} className="wg-hint">{hint}</span> : null}
      {error ? <span id={`${id}-error`} className="wg-error">{error}</span> : null}
    </div>
  );
}

function described(id: string, { hint, error }: FieldProps) {
  return {
    id,
    'aria-describedby': join(hint ? `${id}-hint` : undefined, error ? `${id}-error` : undefined) || undefined,
    'aria-invalid': error ? true : undefined,
  } as const;
}

export function TextField({ label, hint, error, wide, mono = false, ...rest }: FieldProps & ComponentProps<'input'> & { mono?: boolean }) {
  const id = useId();
  const field = { label, hint, error, wide };
  return (
    <Field id={id} {...field}>
      <input className="wg-input" data-mono={mono || undefined} autoComplete="off" {...rest} {...described(id, field)} />
    </Field>
  );
}

export function TextAreaField({ label, hint, error, wide, ...rest }: FieldProps & ComponentProps<'textarea'>) {
  const id = useId();
  const field = { label, hint, error, wide };
  return (
    <Field id={id} {...field}>
      <textarea className="wg-input" {...rest} {...described(id, field)} />
    </Field>
  );
}

export interface SelectOption {
  value: string;
  label: string;
}

export function SelectField({ label, hint, error, wide, options, ...rest }: FieldProps & ComponentProps<'select'> & { options: readonly SelectOption[] }) {
  const id = useId();
  const field = { label, hint, error, wide };
  return (
    <Field id={id} {...field}>
      <select className="wg-select" {...rest} {...described(id, field)}>
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </Field>
  );
}

interface CheckProps extends Omit<ComponentProps<'input'>, 'type'> {
  type?: 'checkbox' | 'radio';
  /** Some of the boxes this one stands for are checked. */
  indeterminate?: boolean;
  /** Keeps the label for assistive technology only. */
  hideLabel?: boolean;
  children: ReactNode;
}

export function Check({ type = 'checkbox', indeterminate = false, hideLabel = false, children, ...rest }: CheckProps) {
  return (
    <label className="wg-check">
      <input
        type={type}
        ref={(node) => {
          if (node) node.indeterminate = indeterminate;
        }}
        {...rest}
      />
      <span className={hideLabel ? 'wg-sr' : undefined}>{children}</span>
    </label>
  );
}

export function join(...names: (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(' ');
}
