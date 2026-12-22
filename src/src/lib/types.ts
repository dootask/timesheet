export type TimesheetStatus = 'draft' | 'submitted' | 'approved' | 'rejected'

export interface AuthUser {
  userid: number
  nickname: string
  email?: string
  avatar?: string
  isAdmin: boolean
}

export interface UserLite {
  userid: number
  nickname: string
  email?: string
  avatar?: string
}

export interface DooTaskProjectLite {
  id: number
  name: string
  desc?: string
  personal?: number
}

export interface DooTaskTaskLite {
  id: number
  projectId: number
  name: string
  projectName?: string
  completeAt?: string | null
}

export interface RunningTimer {
  userid: number
  projectId: number
  projectName: string
  taskId: number
  taskName: string
  note: string
  billable: boolean
  startedAt: string
  updatedAt: string
}

export interface TimeEntry {
  id: string
  timesheetId: string
  userid: number
  projectId: number
  projectName: string
  taskId: number
  taskName: string
  workDate: string
  hours: number
  billable: boolean
  note: string
  createdAt: string
  updatedAt: string
}

export interface TimesheetRecord {
  id: string
  userid: number
  userName: string
  userAvatar: string
  weekStart: string
  status: TimesheetStatus
  submittedAt: string | null
  reviewedBy: number | null
  reviewerName: string | null
  reviewedAt: string | null
  rejectReason: string
  createdAt: string
  updatedAt: string
}

export interface TimesheetRow {
  rowKey: string
  projectId: number
  projectName: string
  taskId: number
  taskName: string
  billable: boolean
  days: Record<string, { id?: string; hours: number; note: string; billable: boolean }>
  totalHours: number
}

export interface WeeklyTimesheetResponse {
  timesheet: TimesheetRecord
  weekStart: string
  weekEnd: string
  weekDays: Array<string>
  entries: Array<TimeEntry>
  rows: Array<TimesheetRow>
  dailyTotals: Record<string, number>
  totalHours: number
  billableHours: number
  weeklyCapacity: number
  locked: boolean
}

export interface ApprovalItem {
  timesheet: TimesheetRecord
  totalHours: number
  billableHours: number
  weeklyCapacity: number
  dailyTotals: Record<string, number>
  projectBreakdown: Array<{
    projectId: number
    projectName: string
    hours: number
    billableHours: number
  }>
  entries: Array<TimeEntry>
}

export type WorkloadStatus = 'low' | 'normal' | 'saturated' | 'overloaded'

export interface MemberWorkload {
  userid: number
  userName: string
  userAvatar: string
  weekStart: string
  status: TimesheetStatus
  totalHours: number
  billableHours: number
  capacity: number
  utilizationPct: number
  workloadStatus: WorkloadStatus
  projects: Array<{
    projectId: number
    projectName: string
    hours: number
  }>
}

export interface ProjectReportItem {
  projectId: number
  projectName: string
  totalHours: number
  manDays: number
  billableHours: number
  nonBillableHours: number
  billablePct: number
  memberCount: number
  members: Array<{
    userid: number
    userName: string
    userAvatar: string
    hours: number
    billableHours: number
  }>
}

export interface ReminderConfig {
  enabled: boolean
  /** 1=周一 ... 5=周五 ... 7=周日 */
  dayOfWeek: number
  /** HH:mm */
  time: string
  /** 低于该工时也视为漏填/不足 */
  minHours: number
  lastSentWeek: string | null
  lastSentAt: string | null
}
