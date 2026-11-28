import type { SelectHTMLAttributes } from 'react';
export function Select({
  className = '',
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className="uiSelectWrap">
      <select className={`uiSelect ${className}`} {...props}>
        {children}
      </select>
    </span>
  );
}
