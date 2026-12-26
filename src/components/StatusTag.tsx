interface StatusTagProps {
  label: string;
  tone: 'neutral' | 'success' | 'warning' | 'danger' | 'accent';
}

const TONE_MAP: Record<StatusTagProps['tone'], string> = {
  neutral: 'text-[#A1A1AA]',
  success: 'text-[#4ADE80]',
  warning: 'text-[#FBBF24]',
  danger: 'text-[#F87171]',
  accent: 'text-[#60A5FA]',
};

export function StatusTag({ label, tone }: StatusTagProps) {
  return (
    <span className={`text-[12px] font-medium whitespace-nowrap ${TONE_MAP[tone]}`}>
      {label}
    </span>
  );
}

export function paymentStatusTone(status: string): StatusTagProps['tone'] {
  if (status === 'APPROVED') return 'success';
  if (status === 'PENDING_VERIFICATION') return 'warning';
  return 'danger';
}

export function orderStatusTone(status: string): StatusTagProps['tone'] {
  if (status === 'COMPLETED') return 'success';
  if (status === 'QUEUED') return 'accent';
  if (status === 'MANUAL_PROCESSING' || status === 'PENDING_PAYMENT' || status === 'HELD_REVIEW') {
    return 'warning';
  }
  return 'danger';
}

export function formatLabel(raw: string): string {
  return raw
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}
