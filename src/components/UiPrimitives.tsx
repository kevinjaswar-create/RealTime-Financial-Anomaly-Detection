import React from 'react';
import type { AlertStatus, RiskLevel } from '../lib/types.ts';

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 pb-5 border-b border-[#E2E8F0]">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">{title}</h1>
        {description && (
          <p className="mt-1 text-sm text-[#475569] max-w-2xl leading-relaxed">{description}</p>
        )}
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0 flex-wrap">{actions}</div>}
    </div>
  );
}

export function Panel({
  title,
  subtitle,
  action,
  children,
  className = '',
}: {
  title?: string;
  subtitle?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`bg-white border border-[#E2E8F0] rounded-lg p-5 ${className}`}>
      {(title || action) && (
        <div className="flex items-start justify-between gap-4 mb-4">
          <div>
            {title && <h2 className="text-sm font-semibold text-[#0F172A]">{title}</h2>}
            {subtitle && <p className="mt-0.5 text-xs text-[#64748B]">{subtitle}</p>}
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function MetricBlock({
  label,
  value,
  meta,
  tone = 'default',
}: {
  label: string;
  value: string | number;
  meta?: string;
  tone?: 'default' | 'cobalt' | 'green' | 'amber' | 'crimson';
}) {
  const valueTone =
    tone === 'cobalt'
      ? 'text-[#1D4ED8]'
      : tone === 'green'
        ? 'text-[#15803D]'
        : tone === 'amber'
          ? 'text-[#B45309]'
          : tone === 'crimson'
            ? 'text-[#B91C1C]'
            : 'text-[#0F172A]';

  return (
    <div className="bg-white border border-[#E2E8F0] rounded-lg p-4">
      <div className="text-xs font-medium text-[#64748B]">{label}</div>
      <div className={`mt-1.5 text-2xl font-semibold font-mono tabular-nums tracking-tight ${valueTone}`}>
        {value}
      </div>
      {meta && <div className="mt-1 text-xs text-[#64748B] truncate">{meta}</div>}
    </div>
  );
}

export function RiskLabel({ level }: { level: RiskLevel }) {
  const color =
    level === 'Critical'
      ? 'text-[#B91C1C] font-semibold'
      : level === 'High'
        ? 'text-[#C2410C] font-semibold'
        : level === 'Medium'
          ? 'text-[#B45309] font-medium'
          : 'text-[#15803D] font-medium';
  return <span className={`text-xs whitespace-nowrap ${color}`}>{level}</span>;
}

export function AlertStatusLabel({ status }: { status: AlertStatus }) {
  const color =
    status === 'Confirmed Fraud'
      ? 'text-[#B91C1C] font-semibold'
      : status === 'Investigating'
        ? 'text-[#1D4ED8] font-medium'
        : status === 'False Positive' || status === 'Dismissed'
          ? 'text-[#64748B]'
          : 'text-[#B45309] font-medium';
  return <span className={`text-xs whitespace-nowrap ${color}`}>{status}</span>;
}

export function EmptyState({
  title,
  description,
  actionLabel,
  onAction,
}: {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="border border-dashed border-[#CBD5E1] rounded-lg p-8 text-center bg-[#F8FAFC]">
      <h3 className="text-sm font-semibold text-[#0F172A]">{title}</h3>
      <p className="mt-1.5 text-sm text-[#475569] max-w-md mx-auto leading-relaxed">{description}</p>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="mt-4 px-4 py-2 text-xs font-medium text-white bg-[#2563EB] rounded-md hover:bg-[#1D4ED8] whitespace-nowrap"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}

export function NoticeStrip({
  tone = 'info',
  children,
}: {
  tone?: 'info' | 'warning' | 'danger' | 'success';
  children: React.ReactNode;
}) {
  const styles =
    tone === 'warning'
      ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
      : tone === 'danger'
        ? 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
        : tone === 'success'
          ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#166534]'
          : 'bg-[#EFF6FF] border-[#BFDBFE] text-[#1E3A8A]';

  return (
    <div className={`border rounded-md px-4 py-2.5 text-xs leading-relaxed ${styles}`}>
      {children}
    </div>
  );
}

export function PrimaryButton({
  children,
  onClick,
  disabled,
  type = 'button',
  variant = 'primary',
}: {
  children: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  type?: 'button' | 'submit';
  variant?: 'primary' | 'secondary' | 'danger';
}) {
  const styles =
    variant === 'secondary'
      ? 'bg-white text-[#0F172A] border border-[#CBD5E1] hover:bg-[#F1F5F9]'
      : variant === 'danger'
        ? 'bg-[#DC2626] text-white border border-[#DC2626] hover:bg-[#B91C1C]'
        : 'bg-[#2563EB] text-white border border-[#2563EB] hover:bg-[#1D4ED8]';

  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`px-4 py-2 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${styles}`}
    >
      {children}
    </button>
  );
}

export function TableSkeleton({ rows = 5, cols = 6 }: { rows?: number; cols?: number }) {
  return (
    <div className="space-y-2 animate-pulse">
      {Array.from({ length: rows }).map((_, r) => (
        <div key={r} className="grid gap-3 py-2.5 border-b border-[#F1F5F9]" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {Array.from({ length: cols }).map((__, c) => (
            <div key={c} className="h-3.5 bg-[#E2E8F0] rounded" />
          ))}
        </div>
      ))}
    </div>
  );
}

export function formatCurrency(value: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 2,
  }).format(value);
}

export function formatTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function formatDateTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
