import { useState } from 'react';
import {
  ArrowLeft,
  AtSign,
  BellOff,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  Layers,
  Link2,
  Mail,
  MessageSquareText,
  Paperclip,
  RefreshCw,
  Users
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import {
  type OaMailGroupData,
  fmtOaShortTime,
  mailTypeLabel
} from '../oaUi';

interface OaMailGroupDetailProps {
  data: OaMailGroupData | null;
  loading: boolean;
  fetchingDetail: boolean;
  busy: boolean;
  onBack: () => void;
  onFetchDetail: (messageGuid: string) => void;
  onOpenUrl: (url: string, title: string) => void;
  onCompleteSingle: (messageGuid: string) => void;
  onIgnoreSingle: (messageGuid: string) => void;
  onGroupAction: (templateKey: string, messageGuid: string, action: 'done' | 'mute_template') => void;
}

function priorityBadgeVariant(priority?: string | null): 'p0' | 'p1' | 'p2' | 'neutral' {
  if (priority === 'P0') return 'p0';
  if (priority === 'P1') return 'p1';
  if (priority === 'P2') return 'p2';
  return 'neutral';
}

/**
 * OA 聚合事项与邮件深度解析二级详情页。
 *
 * - 展示重复监控邮件的聚合统计与每一封具体历史邮件标题列表（带精确时间与独立打开链接）
 * - 展示深度解析出的主送(To) / 抄送(CC) / 邮件标签 / AI 正文总结 / 完整正文 / 反馈时间线（高亮 @提及）
 */
export function OaMailGroupDetail({
  data,
  loading,
  fetchingDetail,
  busy,
  onBack,
  onFetchDetail,
  onOpenUrl,
  onCompleteSingle,
  onIgnoreSingle,
  onGroupAction
}: OaMailGroupDetailProps) {
  const [bodyOpen, setBodyOpen] = useState(false);

  if (loading && !data) {
    return (
      <div className="flex flex-col gap-2.5">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="xs" onClick={onBack}>
            <ArrowLeft data-icon="inline-start" strokeWidth={1.75} />
            返回列表
          </Button>
        </div>
        <Card className="flex flex-col gap-2 p-3">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-3 w-1/2" />
          <Skeleton className="h-12 w-full" />
        </Card>
        <Card className="flex flex-col gap-2 p-3">
          <Skeleton className="h-3.5 w-28" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </Card>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex flex-col items-center gap-2 py-10 text-center">
        <div className="type-widget-meta text-muted-foreground">未加载到该事项的明细数据</div>
        <Button variant="outline" size="xs" onClick={onBack}>
          <ArrowLeft data-icon="inline-start" strokeWidth={1.75} />
          返回列表
        </Button>
      </div>
    );
  }

  const { primary, mailDetail, isGrouped, totalCount, firstSendTime, lastSendTime, items } = data;
  const displayTitle = data.groupTitle || primary.title;
  const typeTag = mailTypeLabel(mailDetail?.mailType || primary.mailType);
  const userRole = mailDetail?.userRole || primary.userRole || 'unknown';
  const mentionedMe = Boolean(mailDetail?.mentionedMe || primary.mentionedMe);
  const canDeepFetch = Boolean(primary.linkUrl && primary.linkUrl.toLowerCase().includes('mailreceivedetail'));

  return (
    <div className="flex flex-col gap-2.5">
      {/* 二级页顶部返回条 */}
      <div className="flex items-center justify-between gap-1.5">
        <Button variant="ghost" size="xs" onClick={onBack} className="-ml-1 text-widget-ink-secondary">
          <ArrowLeft data-icon="inline-start" strokeWidth={1.75} />
          返回列表
        </Button>
        {canDeepFetch ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline"
                size="xs"
                disabled={fetchingDetail || busy}
                onClick={() => onFetchDetail(primary.messageGuid)}
              >
                <RefreshCw
                  data-icon="inline-start"
                  className={cn(fetchingDetail && 'animate-spin')}
                  strokeWidth={1.75}
                />
                {mailDetail?.fetchedAt ? '重读正文' : '深度解析'}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              在后台静音读取邮件完整正文、主送/抄送与反馈列表并重新总结
            </TooltipContent>
          </Tooltip>
        ) : null}
      </div>

      {/* 主摘要与元信息卡片 */}
      <Card className="flex flex-col gap-2 p-2.5">
        <div className="flex flex-wrap items-center gap-1">
          <Badge variant={priorityBadgeVariant(primary.priority)}>
            {primary.priority || 'P2'}
          </Badge>
          {typeTag ? (
            <Badge variant="neutral" className="rounded-sm">
              {typeTag}
            </Badge>
          ) : null}
          {userRole === 'to' ? (
            <Badge variant="p2" className="rounded-sm">
              主送
            </Badge>
          ) : userRole === 'cc' ? (
            <Badge variant="neutral" className="rounded-sm">
              抄送
            </Badge>
          ) : null}
          {mentionedMe ? (
            <Badge variant="p0" className="gap-0.5">
              <AtSign data-icon="inline-start" strokeWidth={1.75} />
              @我
            </Badge>
          ) : null}
          {isGrouped ? (
            <Badge variant="p2" className="ml-auto type-widget-mono">
              <Layers data-icon="inline-start" strokeWidth={1.75} />
              累计 {totalCount} 封
            </Badge>
          ) : null}
        </div>

        <div className="type-widget-card-title text-foreground">{displayTitle}</div>

        {isGrouped ? (
          <div className="flex flex-wrap items-center gap-1.5 type-widget-mono text-muted-foreground">
            <span>首次 {fmtOaShortTime(firstSendTime)}</span>
            <span className="text-muted-foreground/50">→</span>
            <span>最近 {fmtOaShortTime(lastSendTime)}</span>
          </div>
        ) : (
          <div className="flex items-center gap-1.5 type-widget-meta text-muted-foreground">
            <span className="truncate">{primary.fromUser || '未知发件人'}</span>
            <span className="text-muted-foreground/50">·</span>
            <span className="type-widget-mono">{fmtOaShortTime(primary.sendTime)}</span>
          </div>
        )}

        {/* AI 提炼摘要 */}
        {primary.actionSummary || primary.reason ? (
          <div className="flex flex-col gap-1 rounded-lg border border-border bg-secondary/45 px-2.5 py-2">
            {primary.actionSummary ? (
              <div className="type-widget-body text-foreground">{primary.actionSummary}</div>
            ) : null}
            {primary.reason && primary.reason !== primary.actionSummary ? (
              <div className="type-widget-meta text-muted-foreground">
                判定依据：{primary.reason}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* 邮件标签 / 主送 / 抄送 */}
        {mailDetail ? (
          (() => {
            const labels = Array.isArray(mailDetail.labels) ? mailDetail.labels : [];
            const toUsers = Array.isArray(mailDetail.toUsers) ? mailDetail.toUsers : [];
            const ccUsers = Array.isArray(mailDetail.ccUsers) ? mailDetail.ccUsers : [];
            const attachments = Array.isArray(mailDetail.attachments) ? mailDetail.attachments : [];
            return (
              <div className="flex flex-col gap-1.5 pt-0.5">
                {labels.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1">
                    {labels.map((lb) => (
                      <Badge key={lb} variant="neutral" className="rounded-sm">
                        {lb}
                      </Badge>
                    ))}
                  </div>
                ) : null}
                {toUsers.length > 0 ? (
                  <div className="flex items-start gap-1.5 type-widget-meta text-muted-foreground">
                    <Users className="mt-0.5 size-3 shrink-0" strokeWidth={1.75} />
                    <span className="min-w-0 flex-1">
                      <span className="font-medium text-widget-ink-secondary">主送：</span>
                      {toUsers.slice(0, 8).map((u) => u.name || u.id).join('、')}
                      {toUsers.length > 8 ? ` 等 ${toUsers.length} 人` : ''}
                    </span>
                  </div>
                ) : null}
                {ccUsers.length > 0 ? (
                  <div className="flex items-start gap-1.5 type-widget-meta text-muted-foreground">
                    <Mail className="mt-0.5 size-3 shrink-0" strokeWidth={1.75} />
                    <span className="min-w-0 flex-1">
                      <span className="font-medium text-widget-ink-secondary">抄送：</span>
                      {ccUsers.slice(0, 6).map((u) => u.name || u.id).join('、')}
                      {ccUsers.length > 6 ? ` 等 ${ccUsers.length} 人` : ''}
                    </span>
                  </div>
                ) : null}
                {attachments.length > 0 ? (
                  <div className="flex items-start gap-1.5 type-widget-meta text-muted-foreground">
                    <Paperclip className="mt-0.5 size-3 shrink-0" strokeWidth={1.75} />
                    <span className="min-w-0 flex-1 truncate">
                      附件（{attachments.length}）：{attachments.join('、')}
                    </span>
                  </div>
                ) : null}
              </div>
            );
          })()
        ) : null}

        {/* 可折叠完整正文 */}
        {mailDetail?.fullBody ? (
          <Collapsible open={bodyOpen} onOpenChange={setBodyOpen}>
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="flex w-full items-center justify-between rounded-md border border-border/70 bg-secondary/35 px-2 py-1 type-widget-meta text-widget-ink-secondary hover:bg-accent cursor-pointer"
              >
                <span className="flex items-center gap-1">
                  <FileText className="size-3" strokeWidth={1.75} />
                  完整邮件正文（{mailDetail.fullBody.length} 字）
                </span>
                {bodyOpen ? (
                  <ChevronDown className="size-3" strokeWidth={1.75} />
                ) : (
                  <ChevronRight className="size-3" strokeWidth={1.75} />
                )}
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-1.5">
              <div className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-border/70 bg-background p-2 type-widget-body text-widget-ink-secondary">
                {mailDetail.fullBody}
              </div>
            </CollapsibleContent>
          </Collapsible>
        ) : null}

        {/* 整组 / 单条快捷操作 */}
        <Separator className="bg-border/70" />
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <Button
            variant="outline"
            size="xs"
            disabled={!primary.linkUrl || busy}
            onClick={() => onOpenUrl(primary.linkUrl, primary.title)}
          >
            <Link2 data-icon="inline-start" strokeWidth={1.75} />
            打开最新原邮件
          </Button>
          <div className="flex items-center gap-1">
            {isGrouped ? (
              <>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={() => onGroupAction(data.templateKey, primary.messageGuid, 'done')}
                  className="text-signal-done hover:bg-signal-done-soft hover:text-signal-done"
                >
                  <Check data-icon="inline-start" strokeWidth={1.75} />
                  整组完成
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={() => onGroupAction(data.templateKey, primary.messageGuid, 'mute_template')}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <BellOff data-icon="inline-start" strokeWidth={1.75} />
                  静音此类
                </Button>
              </>
            ) : (
              <>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={() => onCompleteSingle(primary.messageGuid)}
                  className="text-signal-done hover:bg-signal-done-soft hover:text-signal-done"
                >
                  <Check data-icon="inline-start" strokeWidth={1.75} />
                  完成
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={busy}
                  onClick={() => onIgnoreSingle(primary.messageGuid)}
                  className="text-muted-foreground hover:text-foreground"
                >
                  忽略
                </Button>
              </>
            )}
          </div>
        </div>
      </Card>

      {/* 邮件反馈时间线（若存在） */}
      {mailDetail && mailDetail.feedbacks.length > 0 ? (
        <section className="flex flex-col gap-1.5">
          <div className="flex items-center gap-1.5 px-0.5">
            <MessageSquareText className="size-3 text-signal-p2" strokeWidth={1.75} />
            <span className="type-widget-section text-foreground">最新邮件反馈</span>
            <span className="type-widget-mono text-muted-foreground">
              {mailDetail.feedbacks.length}
            </span>
          </div>
          <div className="flex flex-col gap-1.5">
            {mailDetail.feedbacks.slice(0, 6).map((fb, idx) => (
              <Card key={fb.id || `${fb.time}-${idx}`} className="flex flex-col gap-1 p-2">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="type-widget-meta font-medium text-foreground truncate">
                    {fb.authorName || '未知'}
                  </span>
                  <span className="shrink-0 type-widget-mono text-muted-foreground">
                    {fb.time}
                  </span>
                </div>
                {fb.mentions.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1">
                    {fb.mentions.map((m) => (
                      <Badge key={`${m.id}-${m.name}`} variant="p2" className="h-[18px] px-1.5">
                        @{m.name || m.id}
                      </Badge>
                    ))}
                  </div>
                ) : null}
                <div className="type-widget-body line-clamp-3 text-widget-ink-secondary">
                  {fb.content}
                </div>
              </Card>
            ))}
          </div>
        </section>
      ) : null}

      {/* 下一级：同源聚合的具体历史邮件标题列表 */}
      <section className="flex flex-col gap-1.5">
        <div className="flex items-center gap-1.5 px-0.5">
          <Layers className="size-3 text-signal-p1" strokeWidth={1.75} />
          <span className="type-widget-section text-foreground">
            {isGrouped ? '近期提醒邮件明细' : '关联邮件记录'}
          </span>
          <span className="type-widget-mono text-muted-foreground">{items.length}</span>
        </div>

        <div className="flex flex-col gap-1.5">
          {items.map((item, idx) => (
            <Card
              key={item.messageGuid}
              className={cn(
                'flex flex-col gap-1 p-2 transition-colors',
                idx === 0 ? 'border-widget-border-strong' : 'border-border'
              )}
            >
              <div className="flex items-start justify-between gap-1.5">
                <div className="min-w-0 flex-1 type-widget-meta font-medium text-foreground">
                  {item.title}
                </div>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={!item.linkUrl}
                  onClick={() => onOpenUrl(item.linkUrl, item.title)}
                  className="h-5 shrink-0 px-1.5 text-signal-p2 hover:bg-signal-p2-soft hover:text-signal-p2"
                >
                  <Link2 data-icon="inline-start" strokeWidth={1.75} />
                  打开
                </Button>
              </div>
              <div className="flex items-center gap-1.5 type-widget-mono text-muted-foreground">
                <span className="truncate font-sans">{item.fromUser || '系统'}</span>
                <span className="text-muted-foreground/50">·</span>
                <span className="shrink-0">{fmtOaShortTime(item.sendTime)}</span>
                <Badge
                  variant={item.isRead ? 'neutral' : 'p1'}
                  className="ml-auto h-[18px] px-1.5 font-sans"
                >
                  {item.isRead ? '已读' : '未读'}
                </Badge>
              </div>
            </Card>
          ))}
        </div>
      </section>
    </div>
  );
}
