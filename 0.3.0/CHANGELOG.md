# Changelog

## 0.3.0
- Added automatic department-owner approval routing via DooTask organization tree (`/api/users/info/departments` and `/api/contacts/departments`): member submissions automatically route to their direct department owner (or parent department owner if the submitter is a department owner), falling back smoothly to global admins.
- Extended Approvals Center RBAC: department owners automatically unlock the Approvals tab for their direct reports with per-approver menu badge counts and strict 403 enforcement on unauthorized reviews; global admins can toggle between All and Direct Reports.
- Added Work Calendar & Statutory Holiday calibration (`work_calendar_overrides` table, `/api/calendar` CRUD, and one-click 2026 preset import): automatically calibrates weekly capacity, workload utilization denominators, and proportional missing-timesheet reminder thresholds (skipping full-week holidays).

## 0.2.0
- Added Smart Task Import (`GET /api/timesheet/suggested-tasks` & `POST /api/timesheet/import-tasks`).
- Added Project Budgets & Cost/Billable Rate Accounting with deduplicated Bot alerts.

## 0.1.0
- Initial release of Timesheet & Workload plugin for DooTask.
