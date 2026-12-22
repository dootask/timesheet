import { useState } from 'react'
import { ArrowLeft, Check, ChevronDown, X } from 'lucide-react'
import { Dialog, Popover, Select } from 'radix-ui'
import { openUserCardSafe } from '#/lib/dootask'
import { overlayCollisionPadding } from '#/lib/host-layout'
import { useLocale } from '#/lib/i18n'
import type { TimesheetStatus, WorkloadStatus } from '#/lib/types'

export function UserAvatarBadge({
  userid,
  name,
  avatar,
  size = 'md',
}: {
  userid: number
  name: string
  avatar?: string
  size?: 'sm' | 'md'
}) {
  const dim = size === 'sm' ? 'h-6 w-6 text-[11px]' : 'h-8 w-8 text-xs'
  const initial = (name || '?').trim().slice(0, 1).toUpperCase()

  return (
    <button
      type="button"
      onClick={() => void openUserCardSafe(userid)}
      className="inline-flex min-w-0 items-center gap-2 rounded-lg py-0.5 pr-1.5 text-left transition-colors ts-hover-fill"
      title={name}
    >
      {avatar ? (
        <img
          src={avatar}
          alt={name}
          className={`${dim} shrink-0 rounded-full object-cover bg-fill`}
        />
      ) : (
        <span
          className={`${dim} inline-flex shrink-0 items-center justify-center rounded-full bg-primary-soft font-semibold text-primary-text`}
        >
          {initial}
        </span>
      )}
      <span className="truncate text-sm font-medium text-foreground">
        {name || `#${userid}`}
      </span>
    </button>
  )
}

/** 截断标题：点击可弹出气泡查看完整文案 */
export function TruncatedTitle({
  text,
  className = '',
}: {
  text: string
  className?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={`block max-w-full truncate text-left ${className}`}
          title={text}
        >
          {text}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={overlayCollisionPadding()}
          className="z-50 max-w-[280px] rounded-xl bg-overlay px-3 py-2 text-xs leading-relaxed text-foreground shadow-[var(--overlay-shadow)]"
        >
          {text}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

export interface SelectOption {
  value: string
  label: string
}

/** Radix Select 封装：严禁空串值，自动避让胶囊与安全区 */
export function AppSelect({
  value,
  onValueChange,
  options,
  placeholder,
  disabled,
  className = '',
}: {
  value: string
  onValueChange: (val: string) => void
  options: Array<SelectOption>
  placeholder?: string
  disabled?: boolean
  className?: string
}) {
  const selectedLabel = options.find((o) => o.value === value)?.label
  return (
    <Select.Root
      value={value}
      onValueChange={onValueChange}
      disabled={disabled}
    >
      <Select.Trigger
        title={selectedLabel || placeholder}
        className={`ts-input flex w-full min-w-0 items-center justify-between gap-2 overflow-hidden whitespace-nowrap text-left disabled:opacity-50 ${className}`}
      >
        <span className="min-w-0 flex-1 truncate whitespace-nowrap">
          <Select.Value placeholder={placeholder} />
        </span>
        <Select.Icon className="shrink-0 text-text-3">
          <ChevronDown className="h-4 w-4" />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content
          position="popper"
          sideOffset={6}
          collisionPadding={overlayCollisionPadding()}
          className="z-50 max-h-[260px] min-w-[var(--radix-select-trigger-width)] max-w-[320px] overflow-hidden rounded-xl bg-overlay p-1 text-foreground shadow-[var(--overlay-shadow)]"
        >
          <Select.Viewport className="max-h-[250px] overflow-y-auto">
            {options.map((opt) => (
              <Select.Item
                key={opt.value}
                value={opt.value}
                className="relative flex cursor-pointer select-none items-center rounded-lg py-2 pl-8 pr-3 text-sm outline-none data-[highlighted]:bg-fill-hover data-[state=checked]:font-medium data-[state=checked]:text-primary-text"
              >
                <Select.ItemIndicator className="absolute left-2.5 inline-flex items-center">
                  <Check className="h-3.5 w-3.5 text-primary-text" />
                </Select.ItemIndicator>
                <Select.ItemText>{opt.label}</Select.ItemText>
              </Select.Item>
            ))}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  )
}

/** 居中弹窗：严格避让胶囊与安全区，关闭按钮在标题左侧 */
export function AppDialog({
  open,
  onOpenChange,
  title,
  children,
  footer,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  children: React.ReactNode
  footer?: React.ReactNode
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-mask data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <Dialog.Content
          onInteractOutside={(e) => {
            if (document.hidden) e.preventDefault()
          }}
          style={{
            top: 'calc(var(--overlay-top) + (100dvh - var(--overlay-top) - var(--safe-bottom)) / 2)',
            maxHeight:
              'calc(100dvh - 2rem - var(--overlay-top) - var(--safe-bottom))',
          }}
          className="fixed left-1/2 z-50 flex w-[calc(100vw-2rem)] max-w-[480px] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl bg-block text-foreground shadow-[var(--overlay-shadow)] outline-none"
        >
          <div className="flex shrink-0 items-center gap-2 border-b border-separator px-4 py-3">
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Close"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-fill text-text-2 transition-colors ts-hover-fill"
              >
                <ArrowLeft className="h-4 w-4 md:hidden" />
                <X className="hidden h-4 w-4 md:block" />
              </button>
            </Dialog.Close>
            <Dialog.Title className="min-w-0 flex-1 truncate text-base font-semibold">
              {title}
            </Dialog.Title>
          </div>
          <div className="flex-1 overflow-y-auto px-4 py-4">{children}</div>
          {footer ? (
            <div className="flex shrink-0 items-center justify-end gap-2 border-t border-separator px-4 py-3">
              {footer}
            </div>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function TimesheetStatusBadge({ status }: { status: TimesheetStatus }) {
  const { t } = useLocale()
  const styles: Record<TimesheetStatus, string> = {
    draft: 'bg-fill text-text-2',
    submitted: 'bg-info-soft text-info-text',
    approved: 'bg-primary-soft text-primary-text',
    rejected: 'bg-danger-soft text-danger-text',
  }
  const labels: Record<TimesheetStatus, string> = {
    draft: t('statusDraft'),
    submitted: t('statusSubmitted'),
    approved: t('statusApproved'),
    rejected: t('statusRejected'),
  }
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${styles[status]}`}
    >
      {labels[status]}
    </span>
  )
}

export function WorkloadStatusBadge({ status }: { status: WorkloadStatus }) {
  const { t } = useLocale()
  const styles: Record<WorkloadStatus, string> = {
    low: 'bg-fill text-text-2',
    normal: 'bg-primary-soft text-primary-text',
    saturated: 'bg-warning-soft text-warning-text',
    overloaded: 'bg-danger-soft text-danger-text',
  }
  const labels: Record<WorkloadStatus, string> = {
    low: t('workloadLow'),
    normal: t('workloadNormal'),
    saturated: t('workloadSaturated'),
    overloaded: t('workloadOverloaded'),
  }
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${styles[status]}`}
    >
      {labels[status]}
    </span>
  )
}

/** 校验失败平滑滚到第一条报错项，仅桌面端自动 focus */
export function focusFirstError(element: HTMLElement | null): void {
  if (!element) return
  element.scrollIntoView({ behavior: 'smooth', block: 'center' })
  if (typeof window !== 'undefined' && window.innerWidth >= 768) {
    element.focus({ preventScroll: true })
  }
}
