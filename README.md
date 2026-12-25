# Timesheet & Workload (DooTask Plugin)

Team time tracking, smart DooTask task import, organization-aware weekly approvals, statutory holiday capacity calibration, workload utilization dashboard, project budget redline alerts, and automated missing-timesheet reminders for DooTask.

## Features (v0.3.1)
- **Live Timer Bar**: Select DooTask projects and tasks (or manual task names), toggle billable status, and persist running timers server-side.
- **Weekly Timesheet Grid & Smart Task Import**: Natural Monday–Sunday week view with quick daily hour entry, notes, billable flags, one-click smart import from DooTask active/recent tasks, copy-previous-week structure, holiday/makeup day badges, and approval workflow (`draft` → `submitted` → `approved` / `rejected`).
- **Organization-Aware Approvals Center**: Automatically routes member submissions to their direct DooTask department owner (escalating to parent department owner if the submitter is a department owner, or falling back to global admins), unlocks the Approvals tab for department owners with strict RBAC and per-approver menu badge counts.
- **Statutory Holiday & Makeup Workday Calibration**: Configure holidays (0h) and makeup workdays (8h) or import the 2026 preset in Settings; automatically calibrates weekly capacity, workload utilization, and proportional reminder thresholds (skipping full-week holidays).
- **Workload, Project Reports & Excel (`.xlsx`) Exports**: Weekly member utilization dashboard and cross-project man-day / billable reports with project hour budgets, cost & billable rates, proactive deduplicated Bot alerts, and 60-second short-link native `.xlsx` workbook exports (with `工时明细` and `项目与成员汇总` sheets, plus `?format=csv` fallback).
