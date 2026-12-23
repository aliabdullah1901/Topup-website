import { useState } from 'react';
import { ChevronDown, ChevronUp, Clock, Info, PauseCircle } from 'lucide-react';
import type { ManualNoticeItem, ManualNoticeLevel } from '../types/portal';

interface ManualNoticesBannerProps {
  items: ManualNoticeItem[];
  packNameById?: Map<string, string>;
  compact?: boolean;
  className?: string;
}

const LEVEL_STYLES: Record<
  ManualNoticeLevel,
  {
    wrapper: string;
    icon: typeof Info;
    iconClass: string;
    label: string;
    labelClass: string;
  }
> = {
  PAUSED: {
    wrapper: 'bg-[#261414] border-[#EF4444]/40 text-[#FEE2E2]',
    icon: PauseCircle,
    iconClass: 'text-[#F87171]',
    label: 'Paused',
    labelClass: 'text-[#FCA5A5]',
  },
  DELAY: {
    wrapper: 'bg-[#211A0E] border-[#F59E0B]/40 text-[#FEF3C7]',
    icon: Clock,
    iconClass: 'text-[#FBBF24]',
    label: 'Delay',
    labelClass: 'text-[#FCD34D]',
  },
  INFO: {
    wrapper: 'bg-[#101A2C] border-[#2563EB]/40 text-[#DBEAFE]',
    icon: Info,
    iconClass: 'text-[#60A5FA]',
    label: 'Notice',
    labelClass: 'text-[#93C5FD]',
  },
};

export function ManualNoticesBanner({
  items,
  packNameById,
  compact = false,
  className = '',
}: ManualNoticesBannerProps) {
  const [expanded, setExpanded] = useState(false);

  const activeItems = items.filter((i) => i.active);
  if (activeItems.length === 0) return null;

  const sorted = [...activeItems].sort((a, b) => {
    const order: Record<ManualNoticeLevel, number> = { PAUSED: 0, DELAY: 1, INFO: 2 };
    return order[a.level] - order[b.level];
  });

  const visibleItems = expanded || sorted.length <= 2 ? sorted : sorted.slice(0, 1);
  const hiddenCount = sorted.length - visibleItems.length;

  return (
    <div
      className={`space-y-2 w-full min-w-0 overflow-x-hidden ${className}`}
      role="status"
      aria-live="polite"
    >
      {visibleItems.map((item) => {
        const meta = LEVEL_STYLES[item.level];
        const Icon = meta.icon;
        const taggedPackNames =
          item.packIds && item.packIds.length > 0 && packNameById
            ? item.packIds
                .map((id) => packNameById.get(id))
                .filter((name): name is string => Boolean(name))
            : [];

        return (
          <div
            key={item.id}
            className={`w-full min-w-0 rounded-[6px] border ${
              compact ? 'px-3 py-2' : 'px-3.5 py-2.5'
            } ${meta.wrapper}`}
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <Icon className={`w-4 h-4 shrink-0 mt-0.5 ${meta.iconClass}`} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span
                    className={`text-[11px] font-semibold uppercase tracking-wider ${meta.labelClass}`}
                  >
                    {meta.label}
                  </span>
                  <span className="text-[13px] font-semibold break-words">
                    {item.title}
                  </span>
                </div>
                <p className="text-[12px] leading-relaxed opacity-90 mt-0.5 whitespace-pre-wrap break-words">
                  {item.message}
                </p>
                {item.packIds && item.packIds.length > 0 && (
                  <p className="text-[11px] opacity-75 mt-1 break-words">
                    Applies to:{' '}
                    {taggedPackNames.length > 0
                      ? taggedPackNames.slice(0, 4).join(', ') +
                        (taggedPackNames.length > 4 ? ` +${taggedPackNames.length - 4} more` : '')
                      : `${item.packIds.length} selected ${item.packIds.length === 1 ? 'pack' : 'packs'}`}
                  </p>
                )}
              </div>
            </div>
          </div>
        );
      })}

      {sorted.length > 2 && (
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="text-[11px] font-medium text-[#A1A1AA] hover:text-[#FAFAFA] inline-flex items-center gap-1 px-1"
        >
          {expanded ? (
            <>
              <ChevronUp className="w-3.5 h-3.5" />
              Show fewer notices
            </>
          ) : (
            <>
              <ChevronDown className="w-3.5 h-3.5" />
              Show {hiddenCount} more {hiddenCount === 1 ? 'notice' : 'notices'}
            </>
          )}
        </button>
      )}
    </div>
  );
}
