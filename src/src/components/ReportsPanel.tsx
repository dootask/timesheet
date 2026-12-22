import { useEffect, useState } from 'react'
import { Download, Loader2 } from 'lucide-react'
import { UserAvatarBadge } from '#/components/common'
import { api } from '#/lib/api'
import { getLast30DaysRange } from '#/lib/dates'
import { downloadDooTaskFile, showToast } from '#/lib/dootask'
import { useLocale } from '#/lib/i18n'
import type { ProjectReportItem } from '#/lib/types'

type RangeType = 'week' | 'month' | '30d' | 'custom'

export function ReportsPanel() {
  const { t } = useLocale()
  const [range, setRange] = useState<RangeType>('30d')
  const [customStart, setCustomStart] = useState(() => getLast30DaysRange().start)
  const [customEnd, setCustomEnd] = useState(() => getLast30DaysRange().end)
  const [loading, setLoading] = useState(true)
  const [exporting, setExporting] = useState(false)
  const [report, setReport] = useState<{
    startDate: string
    endDate: string
    scope: 'team' | 'self'
    totalHours: number
    totalManDays: number
    billableHours: number
    billablePct: number
    projects: Array<ProjectReportItem>
  } | null>(null)

  useEffect(() => {
    if (range === 'custom' && (!customStart || !customEnd || customStart > customEnd)) {
      return
    }
    let cancelled = false
    setLoading(true)
    api
      .getProjectsReport({
        range,
        start: range === 'custom' ? customStart : undefined,
        end: range === 'custom' ? customEnd : undefined,
      })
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
  }, [range, customStart, customEnd])

  async function handleExport() {
    setExporting(true)
    try {
      const signed = await api.signDownload({
        type: 'projects',
        range,
        start: range === 'custom' ? customStart : undefined,
        end: range === 'custom' ? customEnd : undefined,
      })
      await downloadDooTaskFile(signed.downloadUrl, signed.filename)
    } catch (err) {
      await showToast('error', err instanceof Error ? err.message : '导出失败')
    } finally {
      setExporting(false)
    }
  }

  const maxProjectHours =
    report && report.projects.length > 0
      ? Math.max(...report.projects.map((p) => p.totalHours), 1)
      : 1

  const rangeTabs: Array<{ key: RangeType; label: string }> = [
    { key: 'week', label: t('rangeWeek') },
    { key: 'month', label: t('rangeMonth') },
    { key: '30d', label: t('range30d') },
    { key: 'custom', label: t('rangeCustom') },
  ]

  return (
    <div className="space-y-3">
      {/* 区间筛选与导出 */}
      <div className="ts-card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {rangeTabs.map((rt) => (
              <button
                key={rt.key}
                type="button"
                onClick={() => setRange(rt.key)}
                className={`h-8 rounded-full px-3 text-xs font-medium transition-colors ${
                  range === rt.key
                    ? 'bg-primary-soft text-primary-text'
                    : 'bg-fill text-text-2 ts-hover-fill'
                }`}
              >
                {rt.label}
              </button>
            ))}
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

        {range === 'custom' ? (
          <div className="grid grid-cols-2 gap-2.5 sm:max-w-md">
            <div className="min-w-0">
              <label className="mb-1 block text-xs text-text-3">
                {t('startDate')}
              </label>
              <input
                type="date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                className="ts-input"
              />
            </div>
            <div className="min-w-0">
              <label className="mb-1 block text-xs text-text-3">
                {t('endDate')}
              </label>
              <input
                type="date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                className="ts-input"
              />
            </div>
          </div>
        ) : null}
      </div>

      {/* 汇总 KPI */}
      {report ? (
        <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
          <div className="rounded-2xl bg-block p-3.5">
            <div className="text-xs text-text-3">{t('summaryTotalHours')}</div>
            <div className="mt-1 text-xl font-bold tabular-nums text-foreground">
              {report.totalHours}h
            </div>
          </div>
          <div className="rounded-2xl bg-block p-3.5">
            <div className="text-xs text-text-3">{t('totalManDays')}</div>
            <div className="mt-1 text-xl font-bold tabular-nums text-primary-text">
              {report.totalManDays}
              <span className="ml-1 text-xs font-normal text-text-3">
                {t('manDaysUnit')}
              </span>
            </div>
          </div>
          <div className="rounded-2xl bg-block p-3.5">
            <div className="text-xs text-text-3">{t('billableRatio')}</div>
            <div className="mt-1 text-xl font-bold tabular-nums text-foreground">
              {report.billablePct}%
            </div>
          </div>
          <div className="rounded-2xl bg-block p-3.5">
            <div className="text-xs text-text-3">{t('projectCount')}</div>
            <div className="mt-1 text-xl font-bold tabular-nums text-foreground">
              {report.projects.length}
            </div>
          </div>
        </div>
      ) : null}

      {/* 项目柱状分布与成员明细 */}
      {loading && !report ? (
        <div className="space-y-2.5">
          {[1, 2].map((n) => (
            <div key={n} className="ts-card h-28 animate-pulse" />
          ))}
        </div>
      ) : null}

      {report && report.projects.length === 0 ? (
        <div className="ts-card py-12 text-center text-sm text-text-3">
          {t('emptyReports')}
        </div>
      ) : null}

      <div className="space-y-2.5">
        {report?.projects.map((p) => {
          const widthPct = Math.max(4, Math.round((p.totalHours / maxProjectHours) * 100))
          return (
            <div key={`${p.projectId}-${p.projectName}`} className="ts-card space-y-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-foreground">
                    {p.projectName}
                  </div>
                  <div className="mt-0.5 text-xs text-text-3">
                    {t('membersParticipated', { n: p.memberCount })} ·{' '}
                    {t('billable')} {p.billablePct}%
                  </div>
                </div>
                <div className="text-right tabular-nums">
                  <span className="text-base font-bold text-foreground">
                    {p.totalHours}h
                  </span>
                  <span className="ml-2 rounded-md bg-primary-soft px-2 py-0.5 text-xs font-medium text-primary-text">
                    {p.manDays} {t('manDaysUnit')}
                  </span>
                </div>
              </div>

              {/* 条形可视化 */}
              <div className="h-3 w-full overflow-hidden rounded-full bg-fill">
                <div
                  className="flex h-full overflow-hidden rounded-full"
                  style={{ width: `${widthPct}%` }}
                >
                  <div
                    className="h-full bg-brand"
                    style={{ width: `${p.billablePct}%` }}
                  />
                  <div
                    className="h-full bg-info/60"
                    style={{ width: `${100 - p.billablePct}%` }}
                  />
                </div>
              </div>

              {/* 参与成员明细 */}
              <div className="flex flex-wrap gap-2">
                {p.members.map((m) => (
                  <div
                    key={m.userid}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-fill px-2 py-1"
                  >
                    <UserAvatarBadge
                      userid={m.userid}
                      name={m.userName}
                      avatar={m.userAvatar}
                      size="sm"
                    />
                    <span className="text-xs font-semibold tabular-nums text-text-2">
                      {m.hours}h
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
