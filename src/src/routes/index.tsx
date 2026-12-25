import { useCallback, useEffect, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import {
  BarChart3,
  Bell,
  CheckSquare,
  Clock,
  Users,
} from 'lucide-react'
import { ApprovalsPanel } from '#/components/ApprovalsPanel'
import { ReminderSettingsPanel } from '#/components/ReminderSettingsPanel'
import { ReportsPanel } from '#/components/ReportsPanel'
import { TimerBar } from '#/components/TimerBar'
import { WeeklyTimesheet } from '#/components/WeeklyTimesheet'
import { WorkloadPanel } from '#/components/WorkloadPanel'
import { api } from '#/lib/api'
import type { MeResponse } from '#/lib/api'
import { getWeekStart, isValidYmd, todayYmd } from '#/lib/dates'
import { showToast, useDooTask } from '#/lib/dootask'
import { useLocale } from '#/lib/i18n'
import type {
  DooTaskProjectLite,
  RunningTimer,
  WeeklyTimesheetResponse,
} from '#/lib/types'

export const Route = createFileRoute('/')({
  component: TimesheetWorkspace,
})

type TabKey = 'timesheet' | 'approvals' | 'workload' | 'reports' | 'settings'

function TimesheetWorkspace() {
  const { t } = useLocale()
  const { status: hostStatus } = useDooTask()

  const [me, setMe] = useState<MeResponse | null>(null)
  const [activeTab, setActiveTab] = useState<TabKey>('timesheet')
  const [weekStart, setWeekStart] = useState<string>(() => getWeekStart(todayYmd()))
  const [pendingCount, setPendingCount] = useState<number>(0)

  const [projects, setProjects] = useState<Array<DooTaskProjectLite>>([])
  const [timer, setTimer] = useState<RunningTimer | null>(null)
  const [sheetData, setSheetData] = useState<WeeklyTimesheetResponse | null>(null)
  const [sheetLoading, setSheetLoading] = useState(true)

  // 启动时消费一次 URL 深链参数（?tab=...&week=...），随后清理使返回顺畅
  useEffect(() => {
    if (typeof window === 'undefined') return
    const url = new URL(window.location.href)
    const tabParam = url.searchParams.get('tab')
    const weekParam = url.searchParams.get('week')
    let changed = false

    if (tabParam === 'projects') {
      setActiveTab('reports')
      url.searchParams.delete('tab')
      changed = true
    } else if (
      tabParam &&
      ['timesheet', 'approvals', 'workload', 'reports', 'settings'].includes(
        tabParam,
      )
    ) {
      setActiveTab(tabParam as TabKey)
      url.searchParams.delete('tab')
      changed = true
    }
    if (weekParam && isValidYmd(weekParam)) {
      setWeekStart(getWeekStart(weekParam))
      url.searchParams.delete('week')
      changed = true
    }
    if (changed) {
      window.history.replaceState({}, '', url.pathname + url.search + url.hash)
    }
  }, [])

  const loadSheet = useCallback(async (targetWeek: string) => {
    setSheetLoading(true)
    try {
      const res = await api.getTimesheet(targetWeek)
      setSheetData(res)
    } catch (err) {
      await showToast('error', err instanceof Error ? err.message : '加载工时失败')
    } finally {
      setSheetLoading(false)
    }
  }, [])

  // 宿主握手就绪（或独立模式）后拉取用户信息、项目列表与运行中的计时器
  useEffect(() => {
    if (hostStatus === 'loading') return
    let cancelled = false

    Promise.all([
      api.getMe(),
      api.listProjects().catch(() => ({ items: [] })),
      api.getTimer().catch(() => ({ timer: null })),
    ])
      .then(([meRes, projRes, timerRes]) => {
        if (cancelled) return
        setMe(meRes)
        setPendingCount(meRes.pendingApprovalsCount)
        setProjects(projRes.items)
        setTimer(timerRes.timer)
      })
      .catch((err) => {
        if (!cancelled) {
          void showToast('error', err instanceof Error ? err.message : '初始化失败')
        }
      })

    return () => {
      cancelled = true
    }
  }, [hostStatus])

  useEffect(() => {
    if (hostStatus === 'loading') return
    void loadSheet(weekStart)
  }, [hostStatus, weekStart, loadSheet])

  const isAdmin = Boolean(me?.user.isAdmin)
  const isApprover = Boolean(me?.isApprover || isAdmin)

  const tabs: Array<{
    key: TabKey
    label: string
    icon: typeof Clock
    badge?: number
    visible: boolean
  }> = [
    { key: 'timesheet', label: t('tabTimesheet'), icon: Clock, visible: true },
    {
      key: 'approvals',
      label: t('tabApprovals'),
      icon: CheckSquare,
      badge: pendingCount,
      visible: isApprover,
    },
    { key: 'workload', label: t('tabWorkload'), icon: Users, visible: true },
    { key: 'reports', label: t('tabReports'), icon: BarChart3, visible: true },
    {
      key: 'settings',
      label: t('tabSettings'),
      icon: Bell,
      visible: isAdmin,
    },
  ]

  const visibleTabs = tabs.filter((tb) => tb.visible)

  // 无权限停留在受限 tab 时切回我的工时
  useEffect(() => {
    if (!me) return
    if (activeTab === 'approvals' && !isApprover) {
      setActiveTab('timesheet')
    } else if (activeTab === 'settings' && !isAdmin) {
      setActiveTab('timesheet')
    }
  }, [me, isAdmin, isApprover, activeTab])

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-transparent">
      {/* 沉浸式顶栏：通透无底色无底边框，与 DooTask 胶囊同一中线，不画用户头像、不放语言切换按钮 */}
      <header className="ts-app-header border-0 bg-transparent">
        <div className="flex min-w-0 items-center gap-2">
          <div className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Clock className="h-4 w-4" />
          </div>
          <h1 className="truncate text-[15px] font-semibold tracking-tight text-foreground">
            {t('appTitle')}
          </h1>
        </div>

        {/* 宽屏分段胶囊轨 */}
        <nav
          aria-label="Primary"
          className="ml-3 hidden items-center gap-0.5 rounded-xl bg-fill p-0.5 md:inline-flex"
        >
          {visibleTabs.map((tb) => {
            const Icon = tb.icon
            const active = activeTab === tb.key
            return (
              <button
                key={tb.key}
                type="button"
                onClick={() => setActiveTab(tb.key)}
                className={`inline-flex h-[28px] items-center justify-center gap-1.5 whitespace-nowrap rounded-[10px] px-3 text-[13px] font-medium transition-all duration-150 ${
                  active
                    ? 'bg-segment font-semibold text-foreground shadow-[var(--segment-shadow)]'
                    : 'text-text-2 ts-hover-fill'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{tb.label}</span>
                {tb.badge && tb.badge > 0 ? (
                  <span className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-danger px-1 text-[11px] font-semibold leading-none tabular-nums text-white">
                    {tb.badge}
                  </span>
                ) : null}
              </button>
            )
          })}
        </nav>
      </header>

      {/* 窄屏横向可滑分段导航：透明区完整不裁切 */}
      <div className="shrink-0 overflow-x-auto border-0 bg-transparent px-4 pb-2 md:hidden">
        <div className="inline-flex min-w-full items-center gap-0.5 rounded-xl bg-fill p-0.5">
          {visibleTabs.map((tb) => {
            const Icon = tb.icon
            const active = activeTab === tb.key
            return (
              <button
                key={tb.key}
                type="button"
                onClick={() => setActiveTab(tb.key)}
                className={`inline-flex h-[28px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[10px] px-3 text-[13px] font-medium transition-all duration-150 ${
                  active
                    ? 'bg-segment font-semibold text-foreground shadow-[var(--segment-shadow)]'
                    : 'text-text-2'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{tb.label}</span>
                {tb.badge && tb.badge > 0 ? (
                  <span className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-danger px-1 text-[11px] font-semibold leading-none tabular-nums text-white">
                    {tb.badge}
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>
      </div>

      {/* 主滚动区域（底部避让 --safe-bottom） */}
      <main className="ts-safe-bottom flex-1 overflow-y-auto px-4 pt-1 md:px-6">
        <div className="mx-auto max-w-6xl space-y-3">
          {/* 顶部常驻一键计时器 */}
          <TimerBar
            projects={projects}
            timer={timer}
            onTimerChange={setTimer}
            onEntryLogged={() => void loadSheet(weekStart)}
          />

          {activeTab === 'timesheet' ? (
            <WeeklyTimesheet
              weekStart={weekStart}
              onWeekChange={setWeekStart}
              data={sheetData}
              loading={sheetLoading}
              projects={projects}
              onRefresh={() => void loadSheet(weekStart)}
            />
          ) : null}

          {activeTab === 'approvals' && isApprover ? (
            <ApprovalsPanel
              isAdmin={isAdmin}
              onPendingCountChange={setPendingCount}
            />
          ) : null}

          {activeTab === 'workload' ? (
            <WorkloadPanel weekStart={weekStart} onWeekChange={setWeekStart} />
          ) : null}

          {activeTab === 'reports' ? (
            <ReportsPanel isAdmin={isAdmin} projects={projects} />
          ) : null}

          {activeTab === 'settings' && isAdmin ? (
            <ReminderSettingsPanel />
          ) : null}
        </div>
      </main>
    </div>
  )
}
