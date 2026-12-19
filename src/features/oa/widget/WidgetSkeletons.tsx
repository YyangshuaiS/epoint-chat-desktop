import { Card } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';

/** 结构化待办卡片骨架屏（严格匹配 380px 浮窗卡片比例）。 */
export function WidgetFeedSkeleton({ count = 3 }: { count?: number }) {
  return (
    <div className="flex flex-col gap-2" aria-busy="true" aria-label="正在加载待办列表">
      {Array.from({ length: count }).map((_, idx) => (
        <Card key={idx} className="p-2.5">
          <div className="flex items-center gap-1.5">
            <Skeleton className="h-5 w-10 rounded-full" />
            <Skeleton className="h-5 w-16 rounded-sm" />
            <Skeleton className="ml-auto h-5 w-14 rounded-full" />
          </div>
          <div className="flex flex-col gap-1.5">
            <Skeleton className="h-3.5 w-11/12" />
            <Skeleton className="h-3.5 w-3/4" />
          </div>
          <Skeleton className="h-3 w-1/2" />
          <Separator className="bg-border/70" />
          <div className="flex items-center justify-between gap-2">
            <Skeleton className="h-[26px] w-20 rounded-md" />
            <div className="flex items-center gap-1">
              <Skeleton className="h-[26px] w-12 rounded-md" />
              <Skeleton className="h-[26px] w-10 rounded-md" />
            </div>
          </div>
        </Card>
      ))}
    </div>
  );
}
