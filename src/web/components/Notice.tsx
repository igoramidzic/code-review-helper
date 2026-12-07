import { CheckCircleIcon, InfoIcon, WarningCircleIcon, WarningIcon } from '@phosphor-icons/react';
import type { ComponentProps, ReactNode } from 'react';
import { Alert } from '@/components/ui/alert';
import { cn } from '@/lib/utils';

type Tone = 'info' | 'ok' | 'warn' | 'error';

const TONES: Record<Tone, { icon: typeof InfoIcon; className: string }> = {
  info: { icon: InfoIcon, className: '' },
  ok: { icon: CheckCircleIcon, className: 'border-positive/40 bg-positive/5 *:[svg]:text-positive' },
  warn: { icon: WarningIcon, className: 'border-warning/40 bg-warning/5 *:[svg]:text-warning' },
  error: { icon: WarningCircleIcon, className: 'border-destructive/40 bg-destructive/5 *:[svg]:text-destructive' },
};

/** A boxed message with an icon; the tone says whether it is good news, a caution or a failure. */
export function Notice({ tone = 'info', className, children, ...props }: { tone?: Tone; className?: string; children: ReactNode } & Omit<ComponentProps<'div'>, 'children'>) {
  const { icon: Icon, className: toneClass } = TONES[tone];
  return (
    <Alert className={cn('mb-3 px-3 py-2.5 text-xs/relaxed break-words', toneClass, className)} role={tone === 'error' ? 'alert' : 'status'} {...props}>
      <Icon weight="bold" className="translate-y-0.5!" />
      <div className="col-start-2 [&_ul]:mt-1.5 [&_ul]:list-disc [&_ul]:pl-5">{children}</div>
    </Alert>
  );
}
