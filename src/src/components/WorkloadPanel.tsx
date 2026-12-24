import { useEffect, useState } from 'react'
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
} from 'lucide-react'
import {
  TimesheetStatusBadge,
  UserAvatarBadge,
  WorkloadStatusBadge,
} from '#/components/common'
import { api } from '#/lib/api'
import { addDaysYmd, getWeekStart, todayYmd } from '#/lib/dates'
import { downloadDooTaskFile, showToast } from '#/lib/dootask'
import { useLocale } from '#/lib/i18n'
import type { MemberWorkload, WorkloadStatus } from '#/lib/types'

function barColor(status: WorkloadStatus): string {
  switch (status) {
    case 'overloaded':
      return 'bg-danger'
    case 'saturated':
      return 'bg-warning'
    case 'normal':
      return 'bg-brand'
    case 'low':
      return 'bg-text-3'
  }
}

export function WorkloadPanel({
  weekStart,
  onWeekChange,
}: {
  weekStart: string
  onWeekChange: (w: string) => void
}) {
  const { t } = useLocale()
  const [loading, setLoading] = useState(true)
  const [exporting, setExporting] = useState(false)
  const [report, setReport] = useState<{
    weekStart: string
    weekEnd: string
    capacity: number
    baseCapacity: number
    holidayCount: number
    makeupWorkdayCount: number
    scope: 'team' | 'self'
    members: Array<MemberWorkload>
    summary: {
      memberCount: number
      totalHours: number
      avgUtilizationPct: number
      overloadedCount: number
      saturatedCount: number
      lowCount: number
    }
  } | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    api
      .getWorkloadReport(weekStart)
      .then((res) => {
        if (!cancelled) setReport(res)
      })
      .catch((err) => {
        if (!cancelled) {
          void showToast('error', err instanceof Error ? err.message : '加载失败')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [weekStart])

  async function handleExport() {
    setExporting(true)
    try {
      const signed = await api.signDownload({
        type: 'workload',
        week: weekStart,
      })
      await downloadDooTaskFile(signed.downloadUrl, signed.filename)
    } catch (err) {
      await showToast('error', err instanceof Error ? err.message : '导出失败')
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="space-y-3">
      {/* 顶部周切换与导出 */}
      <div className="ts-card flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center rounded-xl bg-fill p-0.5">
            <button
              type="button"
              onClick={() => onWeekChange(addDaysYmd(weekStart, -7))}
              aria-label={t('prevWeek')}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-text-2 ts-hover-fill"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => onWeekChange(getWeekStart(todayYmd()))}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-foreground ts-hover-fill"
            >
              <Calendar className="h-3.5 w-3.5 text-primary-text" />
              <span>
                {report ? `${report.weekStart} ~ ${report.weekEnd}` : weekStart}
              </span>
            </button>
            <button
              type="button"
              onClick={() => onWeekChange(addDaysYmd(weekStart, 7))}
              aria-label={t('nextWeek')}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-text-2 ts-hover-fill"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          {report && (report.holidayCount > 0 || report.makeupWorkdayCount > 0) ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-warning-soft px-2.5 py-1 text-xs font-medium text-warning-text">
              {t('capacityLabel')} {report.capacity}h
              {report.holidayCount > 0
                ? ` · ${t('capacityHolidayNote', { n: report.holidayCount })}`
                : ''}
              {report.makeupWorkdayCount > 0
                ? ` · ${t('capacityMakeupNote', { n: report.makeupWorkdayCount })}`
                : ''}
            </span>
          ) : null}
        </div>

        <button
          type="button"
          disabled={exporting}
          onClick={() => void handleExport()}
          className="ts-btn-secondary"
        >
          {exporting ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Download className="h-3.5 w-3.5" />
          )}
          <span>{t('exportCsv')}</span>
        </button>
      </div>

      {/* 汇总 KPI 卡片 */}
      {report ? (
        <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
          <div className="rounded-2xl bg-block p-3.5">
            <div className="text-xs text-text-3">{t('summaryMembers')}</div>
            <div className="mt-1 text-xl font-bold tabular-nums text-foreground">
              {report.summary.memberCount}
            </div>
          </div>
          <div className="rounded-2xl bg-block p-3.5">
            <div className="text-xs text-text-3">{t('summaryTotalHours')}</div>
            <div className="mt-1 text-xl font-bold tabular-nums text-foreground">
              {report.summary.totalHours}h
            </div>
          </div>
          <div className="rounded-2xl bg-block p-3.5">
            <div className="text-xs text-text-3">{t('summaryAvgUtil')}</div>
            <div className="mt-1 text-xl font-bold tabular-nums text-primary-text">
              {report.summary.avgUtilizationPct}%
            </div>
          </div>
          <div className="rounded-2xl bg-block p-3.5">
            <div className="text-xs text-text-3">{t('summaryOverloaded')}</div>
            <div
              className={`mt-1 text-xl font-bold tabular-nums ${
                report.summary.overloadedCount > 0
                  ? 'text-danger-text'
                  : 'text-foreground'
              }`}
            >
              {report.summary.overloadedCount}
            </div>
          </div>
        </div>
      ) : null}

      {/* 成员负荷列表 */}
      {loading && !report ? (
        <div className="space-y-2.5">
          {[1, 2, 3].map((n) => (
            <div key={n} className="ts-card h-24 animate-pulse" />
          ))}
        </div>
      ) : null}

      {report && report.members.length === 0 ? (
        <div className="ts-card py-12 text-center text-sm text-text-3">
          {t('emptyWorkload')}
        </div>
      ) : null}

      <div className="space-y-2.5">
        {report?.members.map((m) => (
          <div key={m.userid} className="ts-card space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <UserAvatarBadge
                  userid={m.userid}
                  name={m.userName}
                  avatar={m.userAvatar}
                />
                <WorkloadStatusBadge status={m.workloadStatus} />
                <TimesheetStatusBadge status={m.status} />
              </div>
              <div className="text-sm font-semibold tabular-nums text-foreground">
                {m.totalHours}h
                <span className="mx-1 font-normal text-text-3">/</span>
                <span className="font-normal text-text-2">{m.capacity}h</span>
                <span className="ml-2 text-primary-text">
                  {m.utilizationPct}%
                </span>
              </div>
            </div>

            {/* 负荷进度条 */}
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-fill">
              <div
                className={`h-full rounded-full transition-all ${barColor(m.workloadStatus)}`}
                style={{ width: `${Math.min(100, Math.max(0, m.utilizationPct))}%` }}
              />
            </div>

            {/* 项目工时分布 */}
            {m.projects.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {m.projects.map((p) => (
                  <span
                    key={`${p.projectId}-${p.projectName}`}
                    className="inline-flex items-center gap-1 rounded-lg bg-fill px-2 py-0.5 text-xs text-text-2"
                  >
                    <span className="max-w-[160px] truncate">{p.projectName}</span>
                    <span className="font-medium tabular-nums text-foreground">
                      {p.hours}h
                    </span>
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  )
}
