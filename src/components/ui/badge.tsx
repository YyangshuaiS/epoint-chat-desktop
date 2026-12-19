import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border border-transparent px-1.5 type-widget-badge whitespace-nowrap transition-colors duration-150 ease-[cubic-bezier(0.2,0,0,1)] has-data-[icon=inline-end]:pr-1 has-data-[icon=inline-start]:pl-1 [&>svg]:pointer-events-none [&>svg]:size-2.5',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground',
        secondary: 'bg-secondary text-secondary-foreground',
        destructive: 'bg-signal-p0-soft text-signal-p0 border-signal-p0-border',
        outline: 'border-border bg-card text-foreground',
        p0: 'bg-signal-p0-soft text-signal-p0 border-signal-p0-border',
        p1: 'bg-signal-p1-soft text-signal-p1 border-signal-p1-border',
        p2: 'bg-signal-p2-soft text-signal-p2 border-signal-p2-border',
        done: 'bg-signal-done-soft text-signal-done border-signal-done-border',
        neutral: 'bg-secondary text-muted-foreground border-transparent'
      }
    },
    defaultVariants: {
      variant: 'default'
    }
  }
);

function Badge({
  className,
  variant = 'default',
  asChild = false,
  ...props
}: React.ComponentProps<'span'> &
  VariantProps<typeof badgeVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : 'span';

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
}

export { Badge, badgeVariants };
