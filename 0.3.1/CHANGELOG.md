# Changelog

## 0.3.1
- Upgraded report exports from CSV to native server-side Excel workbooks (`.xlsx` via SheetJS) with automatic column widths (`!cols`) and two worksheets: `工时明细` (Timesheet Details) and `项目与成员汇总` (Project & Member Summary).
- Preserved backward compatibility for `?format=csv` / `{ format: "csv" }` via 60-second one-time signed download links.
- Updated export buttons across My Timesheet, Workload, and Project Reports to "Export Excel".
- Aligned the borderless transparent immersive top header (28×28 brand icon box, 15px title, 28px segmented pill tabs, and vertically centered 18px count badges) with the unified 8-plugin standard.

## 0.3.0
- Added automatic department-owner approval routing via DooTask organization tree (`/api/users/info/departments` and `/api/contacts/departments`).
- Extended Approvals Center RBAC for department owners with per-approver menu badge counts.
- Added Work Calendar & Statutory Holiday calibration (`work_calendar_overrides` table, `/api/calendar` CRUD, and 2026 preset import).

## 0.2.0
- Added Smart Task Import and Project Budgets with deduplicated Bot alerts.

## 0.1.0
- Initial release of Timesheet & Workload plugin for DooTask.
