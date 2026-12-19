import { useMemo } from 'react';
import {
  AlertCircle,
  Check,
  Clock,
  ExternalLink,
  Inbox,
  Pin,
  User,
  Users
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { relTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { TodoItem } from '@/stores/workbenchStore';
import { formatDdl } from '../oaUi';

export function isActionableTodo(item: TodoItem): boolean {
  return (
    item.investStatus === 'concluded' ||
    item.investStatus === 'pending_send' ||
    Boolean(item.suspectedResolvedAt)
  );
}

function isPinnedOrActiveTodo(item: TodoItem): boolean {
  return (
    Boolean(item.pinned) ||
    item.investStatus === 'investigating' ||
    item.investStatus === 'awaiting_reply'
  );
}

function sortWorkbenchTodos(a: TodoItem, b: TodoItem): number {
  const ap = a.pinned ? 1 : 0;
  const bp = b.pinned ? 1 : 0;
  if (ap !== bp) return bp - ap;
  const ad = Number(a.dueAt || 0);
  const bd = Number(b.dueAt || 0);
  if (ad > 0 && bd > 0 && ad !== bd) return ad - bd;
  if ((ad > 0) !== (bd > 0)) return ad > 0 ? -1 : 1;
  return Number(b.lastActivityAt || 0) - Number(a.lastActivityAt || 0);
}

interface StatusBadgeSpec {
  variant: 'p0' | 'p1' | 'p2' | 'done' | 'neutral';
  label: string;
}

const CATEGORY_LABELS: Record<string, string> = {
  bug: '故障',
  question: '咨询',
  requirement: '需求',
  ops: '运维',
  other: '待办'
};

function cleanDisplayText(text: string): string {
  return String(text || '')
    .replace(/\r?\n+/g, ' ')
    .replace(/^[=\-*~_·—#]{2,}\s*/, '')
    .replace(/\s*[=\-*~_·—#]{2,}$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeCompareKey(text: string): string {
  return cleanDisplayText(text)
    .replace(/[…\.。！!？?,，:：;；\s]/g, '')
    .toLowerCase();
}

function resolveCardCopy(item: TodoItem): { title: string; summary: string } {
  const rawTitle = cleanDisplayText(item.title);
  const rawSummary = cleanDisplayText(item.summary);
  const convFallback = item.conversationTitle ? `${item.conversationTitle} · 待处理消息` : '待处理消息';
  const title = rawTitle || (rawSummary ? rawSummary.slice(0, 28) : convFallback);
  if (!rawSummary) return { title, summary: '' };

  const titleKey = normalizeCompareKey(title);
  const summaryKey = normalizeCompareKey(rawSummary);
  if (!summaryKey || summaryKey === titleKey) {
    return { title, summary: '' };
  }

  // 若摘要以标题原文开头（如未精炼消息的截断标题 + 完整正文），裁掉重复前缀以展示更多正文
  const plainTitlePrefix = title.replace(/…+$/, '').trim();
  if (plainTitlePrefix.length >= 6 && rawSummary.startsWith(plainTitlePrefix)) {
    const rest = rawSummary
      .slice(plainTitlePrefix.length)
      .replace(/^[=\-*~_·—#:：;；,，。.\s]+/, '')
      .trim();
    if (rest.length >= 4) {
      return { title, summary: rest };
    }
    return { title, summary: '' };
  }

  return { title, summary: rawSummary };
}

function resolveTodoStatusBadge(item: TodoItem): StatusBadgeSpec {
  if (item.investStatus === 'concluded') {
    return { variant: 'done', label: '结论就绪' };
  }
  if (item.investStatus === 'pending_send') {
    return { variant: 'p1', label: '待发追问' };
  }
  if (item.suspectedResolvedAt) {
    return { variant: 'p1', label: '疑似解决' };
  }
  if (item.investStatus === 'investigating') {
    const round = Number(item.round || 0);
    return { variant: 'p2', label: round > 0 ? `排查中 R${round}` : '排查中' };
  }
  if (item.investStatus === 'awaiting_reply') {
    return { variant: 'p2', label: '等回复' };
  }
  if (item.investStatus === 'stopped') {
    return { variant: 'neutral', label: '已停止' };
  }
  const priority = String(item.priority || '').toLowerCase();
  if (priority === 'high' || priority === 'p0') {
    return { variant: 'p0', label: '高优先' };
  }
  if (priority === 'medium' || priority === 'p1') {
    return { variant: 'p1', label: '中优先' };
  }
  if (item.analysisStatus === 'degraded' && (!item.category || item.category === 'other')) {
    return { variant: 'neutral', label: '待精炼' };
  }
  const catKey = String(item.category || '').toLowerCase();
  return { variant: 'neutral', label: CATEGORY_LABELS[catKey] || item.category || '待办' };
}

interface TierSection {
  key: 'actionable' | 'active' | 'other';
  label: string;
  dotClass: string;
  labelClass: string;
  items: TodoItem[];
}

interface WorkbenchTodoFeedProps {
  items: TodoItem[];
  now: number;
  busyKey: string;
  scanning: boolean;
  onScan: () => void;
  onOpenTodo: (todoId: string) => void;
  onCompleteTodo: (todoId: string) => void;
  onDismissTodo: (todoId: string) => void;
}

export function WorkbenchTodoFeed({
  items,
  now,
  busyKey,
  scanning,
  onScan,
  onOpenTodo,
  onCompleteTodo,
  onDismissTodo
}: WorkbenchTodoFeedProps) {
  const sections = useMemo<TierSection[]>(() => {
    const actionable: TodoItem[] = [];
    const active: TodoItem[] = [];
    const other: TodoItem[] = [];

    for (const item of items) {
      if (isActionableTodo(item)) {
        actionable.push(item);
      } else if (isPinnedOrActiveTodo(item)) {
        active.push(item);
      } else {
        other.push(item);
      }
    }

    actionable.sort(sortWorkbenchTodos);
    active.sort(sortWorkbenchTodos);
    other.sort(sortWorkbenchTodos);

    return [
      {
        key: 'actionable',
        label: '待我拍板',
        dotClass: 'bg-signal-p1',
        labelClass: 'text-signal-p1',
        items: actionable
      },
      {
        key: 'active',
        label: '置顶与排查中',
        dotClass: 'bg-signal-p2',
        labelClass: 'text-signal-p2',
        items: active
      },
      {
        key: 'other',
        label: '其他待办',
        dotClass: 'bg-muted-foreground',
        labelClass: 'text-widget-ink-secondary',
        items: other
      }
    ];
  }, [items]);

  if (!items.length) {
    return (
      <div className="flex flex-col items-center gap-2 px-4 py-12 text-center">
        <Inbox className="size-6 text-muted-foreground/60" strokeWidth={1.75} />
        <div className="type-widget-card-title text-foreground">当前暂无活跃消息事项</div>
        <div className="type-widget-meta text-muted-foreground">
          点击扫描从近期聊天记录中提取待办事项
        </div>
        <Button variant="outline" size="xs" onClick={onScan} disabled={scanning} className="mt-1">
          立即扫描消息
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3.5">
      {sections.map((section) => {
        if (!section.items.length) return null;
        return (
          <section key={section.key} className="flex flex-col gap-2">
            <div className="flex items-center gap-1.5 px-0.5">
              <span className={cn('size-1.5 shrink-0 rounded-full', section.dotClass)} />
              <span className={cn('type-widget-section', section.labelClass)}>{section.label}</span>
              <span className="type-widget-mono text-muted-foreground">{section.items.length}</span>
            </div>

            {section.items.map((item) => {
              const badge = resolveTodoStatusBadge(item);
              const copy = resolveCardCopy(item);
              const projectLabel = item.projectName || item.project || item.projectId || '';
              const ddl = item.dueAt && item.dueAt > 0 ? formatDdl(item.dueAt, now) : null;
              const activityTime = relTime(item.lastActivityAt);
              const isCardBusy = busyKey === `todo:${item.id}`;
              const isPrivate = Number(item.conversationType) === 1;
              const isConcluded = item.investStatus === 'concluded';
              const isTier1 = section.key === 'actionable';
              const msgCount = Number(item.sourceCount ?? item.messageCount ?? 0);

              return (
                <Card
                  key={item.id}
                  className={cn(
                    'p-2.5',
                    isTier1
                      ? isConcluded
                        ? 'border-signal-done-border hover:border-signal-done/60'
                        : 'border-signal-p1-border hover:border-signal-p1/60'
                      : 'border-border hover:border-widget-border-strong',
                    isCardBusy && 'pointer-events-none opacity-60'
                  )}
                >
                  {/* Row 1: Status & Time Header */}
                  <div className="flex flex-wrap items-center gap-1">
                    {item.pinned ? (
                      <Pin className="size-3 shrink-0 text-signal-p1" strokeWidth={1.75} />
                    ) : null}
                    <Badge variant={badge.variant} className="tabular-nums">
                      {badge.label}
                    </Badge>
                    {projectLabel ? (
                      <Badge variant="neutral" className="max-w-[120px] truncate rounded-sm">
                        {projectLabel}
                      </Badge>
                    ) : null}
                    {ddl ? (
                      <Badge
                        variant={ddl.overdue ? 'p0' : ddl.urgent ? 'p1' : 'neutral'}
                        className="ml-auto shrink-0 type-widget-mono"
                      >
                        {ddl.overdue ? (
                          <AlertCircle data-icon="inline-start" strokeWidth={1.75} />
                        ) : (
                          <Clock data-icon="inline-start" strokeWidth={1.75} />
                        )}
                        {ddl.text}
                      </Badge>
                    ) : activityTime ? (
                      <span className="ml-auto shrink-0 type-widget-mono text-muted-foreground">
                        {activityTime}
                      </span>
                    ) : null}
                  </div>

                  {/* Row 2: Title & AI Summary */}
                  <div className="flex flex-col gap-1">
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <div className="type-widget-card-title line-clamp-2 text-foreground">
                          {copy.title}
                        </div>
                      </TooltipTrigger>
                      <TooltipContent side="top" align="start">
                        {copy.title}
                      </TooltipContent>
                    </Tooltip>

                    {copy.summary ? (
                      <div className="type-widget-body line-clamp-2 text-widget-ink-secondary">
                        {copy.summary}
                      </div>
                    ) : null}
                  </div>

                  {/* Row 3: Chat Source Row */}
                  <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                    {isPrivate ? (
                      <User className="size-3 shrink-0" strokeWidth={1.75} />
                    ) : (
                      <Users className="size-3 shrink-0" strokeWidth={1.75} />
                    )}
                    <span className="type-widget-meta truncate">
                      {item.conversationTitle || '未命名会话'}
                    </span>
                    {msgCount > 1 ? (
                      <span className="shrink-0 type-widget-mono text-muted-foreground/80">
                        · {msgCount}条
                      </span>
                    ) : null}
                    {ddl && activityTime ? (
                      <span className="ml-auto shrink-0 type-widget-mono text-muted-foreground">
                        {activityTime}
                      </span>
                    ) : null}
                  </div>

                  {/* Row 4: Inline Action Bar */}
                  <Separator className="bg-border/70" />
                  <div className="flex items-center justify-between gap-1.5">
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={isCardBusy}
                      onClick={() => onOpenTodo(item.id)}
                    >
                      <ExternalLink data-icon="inline-start" strokeWidth={1.75} />
                      打开工单
                    </Button>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        variant="ghost"
                        size="xs"
                        disabled={isCardBusy}
                        onClick={() => onCompleteTodo(item.id)}
                        className="text-signal-done hover:bg-signal-done-soft hover:text-signal-done"
                      >
                        <Check data-icon="inline-start" strokeWidth={1.75} />
                        完成
                      </Button>
                      <Button
                        variant="ghost"
                        size="xs"
                        disabled={isCardBusy}
                        onClick={() => onDismissTodo(item.id)}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        忽略
                      </Button>
                    </div>
                  </div>
                </Card>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
