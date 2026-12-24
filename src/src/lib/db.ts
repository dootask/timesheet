import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { addDaysYmd, getWeekStart } from '#/lib/dates'

const DB_SYMBOL = Symbol.for('timesheet.db.singleton')

function resolveDbPath(): string {
  if (process.env.TIMESHEET_DB_PATH) {
    return process.env.TIMESHEET_DB_PATH
  }
  const prodDir = '/app/data'
  if (process.env.NODE_ENV === 'production' || fs.existsSync(prodDir)) {
    return path.join(prodDir, 'timesheet.db')
  }
  return path.join(process.cwd(), 'data', 'timesheet.db')
}

function initSchema(db: Database.Database): void {
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')

  db.exec(`
    CREATE TABLE IF NOT EXISTS timesheets (
      id TEXT PRIMARY KEY,
      userid INTEGER NOT NULL,
      user_name TEXT NOT NULL DEFAULT '',
      user_avatar TEXT NOT NULL DEFAULT '',
      week_start TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      submitted_at TEXT,
      reviewed_by INTEGER,
      reviewer_name TEXT,
      reviewed_at TEXT,
      reject_reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(userid, week_start)
    );

    CREATE INDEX IF NOT EXISTS idx_timesheets_week_status
      ON timesheets(week_start, status);

    CREATE INDEX IF NOT EXISTS idx_timesheets_status_updated
      ON timesheets(status, updated_at DESC);

    CREATE TABLE IF NOT EXISTS time_entries (
      id TEXT PRIMARY KEY,
      timesheet_id TEXT NOT NULL REFERENCES timesheets(id) ON DELETE CASCADE,
      userid INTEGER NOT NULL,
      project_id INTEGER NOT NULL DEFAULT 0,
      project_name TEXT NOT NULL DEFAULT '',
      task_id INTEGER NOT NULL DEFAULT 0,
      task_name TEXT NOT NULL DEFAULT '',
      work_date TEXT NOT NULL,
      hours REAL NOT NULL DEFAULT 0,
      billable INTEGER NOT NULL DEFAULT 1,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_entries_timesheet_date
      ON time_entries(timesheet_id, work_date);

    CREATE INDEX IF NOT EXISTS idx_entries_date_project
      ON time_entries(work_date, project_id);

    CREATE INDEX IF NOT EXISTS idx_entries_user_date
      ON time_entries(userid, work_date);

    CREATE TABLE IF NOT EXISTS running_timers (
      userid INTEGER PRIMARY KEY,
      project_id INTEGER NOT NULL DEFAULT 0,
      project_name TEXT NOT NULL DEFAULT '',
      task_id INTEGER NOT NULL DEFAULT 0,
      task_name TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      billable INTEGER NOT NULL DEFAULT 1,
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sys_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_budgets (
      project_id TEXT PRIMARY KEY,
      project_name TEXT NOT NULL,
      budget_hours REAL NOT NULL,
      cost_rate REAL NOT NULL DEFAULT 0,
      billable_rate REAL NOT NULL DEFAULT 0,
      alert_threshold_pct INTEGER NOT NULL DEFAULT 80,
      owner_user_id INTEGER,
      alert_warn_sent_at TEXT,
      alert_exceed_sent_at TEXT,
      updated_by INTEGER,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS work_calendar_overrides (
      date TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      hours REAL NOT NULL DEFAULT 0,
      created_by INTEGER,
      updated_at TEXT NOT NULL
    );
  `)

  // v0.3.0 幂等迁移：为存量 timesheets 表补齐 approver_user_id 与 department_name 列
  const tsCols = db
    .prepare('PRAGMA table_info(timesheets)')
    .all() as Array<{ name: string }>
  const colNames = new Set(tsCols.map((c) => c.name))
  if (!colNames.has('approver_user_id')) {
    db.exec('ALTER TABLE timesheets ADD COLUMN approver_user_id INTEGER')
  }
  if (!colNames.has('department_name')) {
    db.exec("ALTER TABLE timesheets ADD COLUMN department_name TEXT NOT NULL DEFAULT ''")
  }
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_timesheets_approver_status ON timesheets(approver_user_id, status)',
  )
}

/**
 * 首次启动幂等预置示例数据：
 * - 覆盖 2 个示例项目（DooTask 插件平台研发、客户成功与定制交付）
 * - 包含当前周草稿、上周已提交待审批周报、以及历史 2 周已通过数据
 */
function seedIfEmpty(db: Database.Database): void {
  if (process.env.TIMESHEET_SKIP_SEED === 'true') return
  const row = db
    .prepare('SELECT COUNT(*) AS cnt FROM timesheets')
    .get() as { cnt: number }
  if (row.cnt > 0) return

  const nowIso = new Date().toISOString()
  const thisWeek = getWeekStart(new Date())
  const lastWeek = addDaysYmd(thisWeek, -7)
  const twoWeeksAgo = addDaysYmd(thisWeek, -14)
  const threeWeeksAgo = addDaysYmd(thisWeek, -21)

  const insertSheet = db.prepare(`
    INSERT INTO timesheets (
      id, userid, user_name, user_avatar, week_start, status,
      submitted_at, reviewed_by, reviewer_name, reviewed_at, reject_reason,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)

  const insertEntry = db.prepare(`
    INSERT INTO time_entries (
      id, timesheet_id, userid, project_id, project_name,
      task_id, task_name, work_date, hours, billable, note,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)

  const tx = db.transaction(() => {
    const P1 = { id: 1001, name: 'DooTask 插件平台研发' }
    const P2 = { id: 1002, name: '客户成功与定制交付' }

    const users = [
      { id: 1, name: '演示管理员' },
      { id: 102, name: '林晨' },
      { id: 103, name: '周敏' },
      { id: 104, name: '陈宇' },
    ]

    let entrySeq = 1
    const addWeekEntries = (
      tsId: string,
      userid: number,
      weekStart: string,
      items: Array<{
        project: { id: number; name: string }
        taskId: number
        taskName: string
        billable: boolean
        dayHours: Array<[number, number, string]>
      }>,
    ) => {
      for (const item of items) {
        for (const [dayOffset, hours, note] of item.dayHours) {
          insertEntry.run(
            `te_seed_${entrySeq++}`,
            tsId,
            userid,
            item.project.id,
            item.project.name,
            item.taskId,
            item.taskName,
            addDaysYmd(weekStart, dayOffset),
            hours,
            item.billable ? 1 : 0,
            note,
            nowIso,
            nowIso,
          )
        }
      }
    }

    // 1. 当前周：演示管理员草稿 + 3 位团队成员不同负荷状态（便于开箱即看负荷看板）
    insertSheet.run(
      `ts_1_${thisWeek}`,
      1,
      users[0].name,
      '',
      thisWeek,
      'draft',
      null,
      null,
      null,
      null,
      '',
      nowIso,
      nowIso,
    )
    addWeekEntries(`ts_1_${thisWeek}`, 1, thisWeek, [
      {
        project: P1,
        taskId: 5001,
        taskName: '工时模块架构与接口设计',
        billable: true,
        dayHours: [
          [0, 6, '完成数据模型与 API 路由规范'],
          [1, 5.5, '联调计时器与周网格保存'],
          [2, 4, '优化移动端卡片录入体验'],
        ],
      },
      {
        project: P2,
        taskId: 5011,
        taskName: '重点客户部署方案评审',
        billable: true,
        dayHours: [
          [0, 2, '同步私有化部署需求'],
          [1, 2.5, '输出交付里程碑排期'],
        ],
      },
    ])

    // 林晨（当前周超载 > 100%，44h）
    insertSheet.run(
      `ts_102_${thisWeek}`,
      102,
      users[1].name,
      '',
      thisWeek,
      'draft',
      null,
      null,
      null,
      null,
      '',
      nowIso,
      nowIso,
    )
    addWeekEntries(`ts_102_${thisWeek}`, 102, thisWeek, [
      {
        project: P1,
        taskId: 5002,
        taskName: '核心前端交互与深浅色适配',
        billable: true,
        dayHours: [
          [0, 9, '实现沉浸式顶栏与安全区适配'],
          [1, 9, '开发周工时网格与快捷键'],
          [2, 8.5, '窄屏响应式卡片重构'],
          [3, 9.5, '深浅色主题 token 校准'],
          [4, 8, '联调与回归测试'],
        ],
      },
    ])

    // 周敏（当前周饱和 92.5%，37h）
    insertSheet.run(
      `ts_103_${thisWeek}`,
      103,
      users[2].name,
      '',
      thisWeek,
      'submitted',
      nowIso,
      null,
      null,
      null,
      '',
      nowIso,
      nowIso,
    )
    addWeekEntries(`ts_103_${thisWeek}`, 103, thisWeek, [
      {
        project: P2,
        taskId: 5012,
        taskName: '企业客户工时报表定制',
        billable: true,
        dayHours: [
          [0, 7.5, '梳理客户人天核算口径'],
          [1, 8, '配置跨项目统计报表'],
          [2, 7.5, '客户验收演示与反馈整理'],
          [3, 7, '调整 CSV 导出字段'],
          [4, 7, '编写交付手册'],
        ],
      },
    ])

    // 陈宇（当前周偏低 < 60%，20h）
    insertSheet.run(
      `ts_104_${thisWeek}`,
      104,
      users[3].name,
      '',
      thisWeek,
      'draft',
      null,
      null,
      null,
      null,
      '',
      nowIso,
      nowIso,
    )
    addWeekEntries(`ts_104_${thisWeek}`, 104, thisWeek, [
      {
        project: P1,
        taskId: 5003,
        taskName: '自动化测试与 CI 流水线',
        billable: false,
        dayHours: [
          [0, 6, '编写核心业务单测'],
          [1, 6, '补充边界条件校验'],
          [2, 8, '构建镜像验证流程'],
        ],
      },
    ])

    // 2. 上周：林晨 & 陈宇已提交待审批（供审批中心立即体验）
    insertSheet.run(
      `ts_102_${lastWeek}`,
      102,
      users[1].name,
      '',
      lastWeek,
      'submitted',
      nowIso,
      null,
      null,
      null,
      '',
      nowIso,
      nowIso,
    )
    addWeekEntries(`ts_102_${lastWeek}`, 102, lastWeek, [
      {
        project: P1,
        taskId: 5002,
        taskName: '核心前端交互与深浅色适配',
        billable: true,
        dayHours: [
          [0, 8, '组件库封装'],
          [1, 8, '计时器交互实现'],
          [2, 8, '周视图原型验证'],
          [3, 8, '审批抽屉实现'],
          [4, 8, '自测与细节打磨'],
        ],
      },
    ])

    insertSheet.run(
      `ts_104_${lastWeek}`,
      104,
      users[3].name,
      '',
      lastWeek,
      'submitted',
      nowIso,
      null,
      null,
      null,
      '',
      nowIso,
      nowIso,
    )
    addWeekEntries(`ts_104_${lastWeek}`, 104, lastWeek, [
      {
        project: P2,
        taskId: 5013,
        taskName: '数据迁移与历史工时校验',
        billable: true,
        dayHours: [
          [0, 6, '核对历史项目清单'],
          [1, 8, '编写迁移核验脚本'],
          [2, 6, '抽样校验工时汇总'],
          [3, 8, '修复边界时区偏差'],
          [4, 6, '整理迁移报告'],
        ],
      },
    ])

    // 3. 历史 2 周（两周前、三周前）：已通过数据，丰富跨项目报表
    for (const [histWeek, hoursBase] of [
      [twoWeeksAgo, 8],
      [threeWeeksAgo, 7.5],
    ] as const) {
      insertSheet.run(
        `ts_102_${histWeek}`,
        102,
        users[1].name,
        '',
        histWeek,
        'approved',
        nowIso,
        1,
        users[0].name,
        nowIso,
        '',
        nowIso,
        nowIso,
      )
      addWeekEntries(`ts_102_${histWeek}`, 102, histWeek, [
        {
          project: P1,
          taskId: 5004,
          taskName: '插件脚手架与基础设施建设',
          billable: true,
          dayHours: [
            [0, hoursBase, '搭建工程基础框架'],
            [1, hoursBase, '完善鉴权与数据库封装'],
            [2, hoursBase, '对接主程序项目任务接口'],
            [3, hoursBase, '接入机器人通知通道'],
            [4, hoursBase, '性能与日志排查'],
          ],
        },
      ])

      insertSheet.run(
        `ts_103_${histWeek}`,
        103,
        users[2].name,
        '',
        histWeek,
        'approved',
        nowIso,
        1,
        users[0].name,
        nowIso,
        '',
        nowIso,
        nowIso,
      )
      addWeekEntries(`ts_103_${histWeek}`, 103, histWeek, [
        {
          project: P2,
          taskId: 5014,
          taskName: '客户调研与方案设计',
          billable: true,
          dayHours: [
            [0, 6, '访谈研发与项目经理'],
            [1, 8, '输出工时审批原型'],
            [2, 8, '评审资源负荷指标'],
            [3, 8, '细化异常工时提醒策略'],
            [4, 6, '内部评审定稿'],
          ],
        },
      ])
    }
  })

  tx()
}

function seedBudgetsIfEmpty(db: Database.Database): void {
  if (process.env.TIMESHEET_SKIP_SEED === 'true') return
  const row = db
    .prepare('SELECT COUNT(*) AS cnt FROM project_budgets')
    .get() as { cnt: number }
  if (row.cnt > 0) return

  // 仅当数据库中存在对应预置项目工时（或刚初始化示例数据）时，幂等注入 2 条预算记录
  const hoursFor = (pid: number): number => {
    const r = db
      .prepare(
        'SELECT COALESCE(SUM(hours), 0) AS total FROM time_entries WHERE project_id = ? AND hours > 0',
      )
      .get(pid) as { total: number }
    return Number(r?.total || 0)
  }

  const h1 = hoursFor(1001)
  const h2 = hoursFor(1002)
  if (h1 <= 0 && h2 <= 0) return

  // 让项目 1001 处于约 85% 预警态，项目 1002 处于约 58% 正常态
  const budget1 = h1 > 0 ? Math.max(80, Math.round(h1 / 0.85 / 8) * 8) : 200
  const budget2 = h2 > 0 ? Math.max(80, Math.round(h2 / 0.58 / 8) * 8) : 240
  const nowIso = new Date().toISOString()

  const stmt = db.prepare(`
    INSERT OR IGNORE INTO project_budgets (
      project_id, project_name, budget_hours, cost_rate, billable_rate,
      alert_threshold_pct, owner_user_id, alert_warn_sent_at, alert_exceed_sent_at,
      updated_by, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, 1, ?)
  `)

  const tx = db.transaction(() => {
    stmt.run('1001', 'DooTask 插件平台研发', budget1, 220, 420, 80, 1, nowIso)
    stmt.run('1002', '客户成功与定制交付', budget2, 200, 460, 80, 1, nowIso)
  })
  tx()
}

export function getDb(): Database.Database {
  const g = globalThis as unknown as Record<symbol, Database.Database | undefined>
  if (g[DB_SYMBOL]) {
    return g[DB_SYMBOL]!
  }

  const dbPath = resolveDbPath()
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  }

  const db = new Database(dbPath)
  initSchema(db)
  seedIfEmpty(db)
  seedBudgetsIfEmpty(db)

  g[DB_SYMBOL] = db
  return db
}

/** 仅用于单元测试重置内存库 */
export function resetDbForTesting(
  customDb?: Database.Database,
): Database.Database {
  const g = globalThis as unknown as Record<symbol, Database.Database | undefined>
  if (g[DB_SYMBOL]) {
    try {
      g[DB_SYMBOL]!.close()
    } catch {
      // ignore
    }
  }
  const db = customDb ?? new Database(':memory:')
  initSchema(db)
  g[DB_SYMBOL] = db
  return db
}
