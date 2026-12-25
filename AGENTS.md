# timesheet — DooTask 工时与资源负荷插件

TanStack Start（Vite + Nitro SSR）+ React 19 + Tailwind v4 + shadcn/ui + SQLite（`better-sqlite3` WAL）单进程全栈插件，协议 v2，挂载路径 `/apps/timesheet`。

## 常用命令（均在 `src/` 下执行）

- `npx tsc --noEmit` — 类型检查（`pnpm build` 不做类型检查，改完务必自查）
- `pnpm test` — Vitest 单元测试
- `pnpm build` — 构建客户端与 Nitro SSR 产物（构建后核对 `.output/public/assets/styles-*.css` 与服务端引用哈希一致）
- `pnpm generate-routes` — 增删 `src/src/routes/` 路由文件后重新生成 `routeTree.gen.ts`
- 本地镜像：`bash <dootask-skills>/skills/create-plugin/scripts/build_image.sh . <版本>`

## 目录结构

- `config.yml`、`logo.svg`、`README*.md` — 顶层商店元数据
- `<版本>/`（如 `0.3.0/`）— A 型真实版本目录（`config.yml`、`docker-compose.yml`、`nginx.conf`、`openapi.yaml`、`ai-kb/`、`CHANGELOG*.md`），发版前须先提交
- `src/` — 全栈工程（业务代码在 `src/src/`，别名 `#/`）

## 关键约定与避坑

- **basePath 四处一致**：`vite.config.ts` 的 `base: '/apps/timesheet/'`、路由 `basepath`、`nginx.conf`（`/apps/timesheet/assets/` 剥前缀在前，`/apps/timesheet/` 不剥在后）、`config.yml` 的 `menu_items.url`。
- **鉴权与主程序调用**：仅认 `Authorization: Bearer <dta_...>`；服务端 `DooTaskClient.get/post` 路径必须带 `/api/` 前缀，而 `config.yml` 的 `permissions` 不带 `api/`。
- **SQLite 与迁移**：连接挂在 `globalThis[Symbol.for('timesheet.db.singleton')]`；表结构变更一律幂等迁移（`CREATE TABLE IF NOT EXISTS` + `PRAGMA table_info` 补列），不丢旧版本数据卷。
- **样式与构建**：`src/src/styles.css` 首行保留 `@import 'tailwindcss' source('./');`，自定义组件类放在 `@layer components`；保留 `src/.gitignore` 与 `src/.dockerignore`；`src/Dockerfile` 含原生模块 `better-sqlite3`，保持 `FROM node:20 AS builder`（勿加 `--platform=$BUILDPLATFORM`）。
- **定时调度与通知**：漏填提醒走 Nitro `scheduledTasks`，后台私信复用持久化在 `sys_settings` 的「工时助手」`bot_token`，深链消费后用 `history.replaceState` 清理 query。
