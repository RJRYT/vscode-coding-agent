import type { ButtonHTMLAttributes, ReactNode } from 'react';
type Props = ButtonHTMLAttributes<HTMLButtonElement> & { label: string; children: ReactNode };
export function IconButton({
  label,
  children,
  className = '',
  title,
  type = 'button',
  ...props
}: Props) {
  return (
    <button
      type={type}
      className={`uiIconButton ${className}`}
      aria-label={label}
      title={title ?? label}
      {...props}
    >
      {children}
    </button>
  );
}
