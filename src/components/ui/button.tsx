import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import { cn } from '@/lib/utils';

const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-md border border-transparent bg-clip-padding font-medium whitespace-nowrap transition-colors duration-150 ease-[cubic-bezier(0.2,0,0,1)] outline-none select-none cursor-pointer disabled:pointer-events-none disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary-active',
        outline:
          'border-border bg-card text-foreground hover:bg-accent hover:border-widget-border-strong',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-accent hover:text-foreground',
        ghost: 'text-widget-ink-secondary hover:bg-accent hover:text-foreground',
        destructive:
          'border-signal-p0-border bg-signal-p0-soft text-signal-p0 hover:bg-signal-p0-soft/80',
        link: 'text-signal-p2 underline-offset-4 hover:underline'
      },
      size: {
        default:
          'h-7 gap-1.5 px-2.5 text-xs has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 [&_svg:not([class*="size-"])]:size-3.5',
        xs: 'h-[26px] gap-1 rounded-md px-2 text-[11px] has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*="size-"])]:size-3',
        sm: 'h-7 gap-1 px-2 text-[11.5px] has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*="size-"])]:size-3',
        lg: 'h-8 gap-1.5 px-3 text-xs has-data-[icon=inline-end]:pr-2.5 has-data-[icon=inline-start]:pl-2.5 [&_svg:not([class*="size-"])]:size-4',
        icon: 'size-7 rounded-md [&_svg:not([class*="size-"])]:size-3.5',
        'icon-xs': 'size-7 rounded-md [&_svg:not([class*="size-"])]:size-3.5',
        'icon-sm': 'size-6 rounded-md [&_svg:not([class*="size-"])]:size-3',
        'icon-lg': 'size-8 rounded-md [&_svg:not([class*="size-"])]:size-4'
      }
    },
    defaultVariants: {
      variant: 'default',
      size: 'default'
    }
  }
);

function Button({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  type = 'button',
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : 'button';

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      type={asChild ? undefined : type}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
