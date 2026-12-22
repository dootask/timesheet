import { useEffect, useState } from 'react'
import { Bell, CheckCircle2, Loader2, Send } from 'lucide-react'
import { AppSelect } from '#/components/common'
import { api } from '#/lib/api'
import { showToast } from '#/lib/dootask'
import { useLocale } from '#/lib/i18n'
import type { ReminderConfig } from '#/lib/types'

export function ReminderSettingsPanel() {
  const { t } = useLocale()
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [botReady, setBotReady] = useState(false)
  const [config, setConfig] = useState<ReminderConfig>({
    enabled: false,
    dayOfWeek: 5,
    time: '17:00',
    minHours: 32,
    lastSentWeek: null,
    lastSentAt: null,
  })

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    api
      .getReminderSettings()
      .then((res) => {
        if (!cancelled) {
          setConfig(res.config)
          setBotReady(res.botReady)
        }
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
  }, [])

  async function handleSave() {
    setSaving(true)
    try {
      const res = await api.saveReminderSettings({
        enabled: config.enabled,
        dayOfWeek: config.dayOfWeek,
        time: config.time,
        minHours: config.minHours,
      })
      setConfig(res.config)
      setBotReady(res.botReady)
      await showToast('success', t('saved'))
    } catch (err) {
      await showToast('error', err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  async function handleTest() {
    setTesting(true)
    try {
      const res = await api.sendTestReminder()
      setBotReady(res.botReady)
      if (res.sent) {
        await showToast('success', t('testReminderSent'))
      } else {
        await showToast('info', t('testReminderStandalone'))
      }
    } catch (err) {
      await showToast('error', err instanceof Error ? err.message : '发送失败')
    } finally {
      setTesting(false)
    }
  }

  const weekdayOptions = [1, 2, 3, 4, 5, 6, 7].map((d) => ({
    value: String(d),
    label: t(`weekday${d}`),
  }))

  if (loading) {
    return <div className="ts-card h-56 animate-pulse" />
  }

  return (
    <div className="ts-card space-y-5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex items-center gap-2 text-base font-semibold text-foreground">
            <Bell className="h-4 w-4 text-primary-text" />
            <span>{t('reminderTitle')}</span>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-text-2">
            {t('reminderDesc')}
          </p>
        </div>

        <span
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
            botReady
              ? 'bg-primary-soft text-primary-text'
              : 'bg-fill text-text-2'
          }`}
        >
          <CheckCircle2 className="h-3.5 w-3.5" />
          <span>{botReady ? t('botReady') : t('botPending')}</span>
        </span>
      </div>

      {/* 开关 */}
      <div className="flex items-center justify-between rounded-xl bg-fill p-3.5">
        <span className="text-sm font-medium text-foreground">
          {t('reminderEnable')}
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={config.enabled}
          onClick={() => setConfig((prev) => ({ ...prev, enabled: !prev.enabled }))}
          className="ts-switch"
        />
      </div>

      {/* 周期与时间 */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div>
          <label className="mb-1.5 block text-xs font-medium text-text-2">
            {t('reminderDayLabel')}
          </label>
          <AppSelect
            value={String(config.dayOfWeek)}
            onValueChange={(v) =>
              setConfig((prev) => ({ ...prev, dayOfWeek: Number(v) || 5 }))
            }
            options={weekdayOptions}
          />
        </div>

        <div className="min-w-0">
          <label className="mb-1.5 block text-xs font-medium text-text-2">
            {t('reminderTimeLabel')}
          </label>
          <input
            type="time"
            value={config.time}
            onChange={(e) =>
              setConfig((prev) => ({ ...prev, time: e.target.value || '17:00' }))
            }
            className="ts-input"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-medium text-text-2">
            {t('reminderMinHoursLabel')}
          </label>
          <input
            type="number"
            min="0"
            max="168"
            step="1"
            value={config.minHours}
            onChange={(e) =>
              setConfig((prev) => ({
                ...prev,
                minHours: Number.parseFloat(e.target.value) || 0,
              }))
            }
            className="ts-input"
          />
          <p className="mt-1 text-[11px] text-text-3">
            {t('reminderMinHoursHint')}
          </p>
        </div>
      </div>

      {config.lastSentAt ? (
        <div className="text-xs text-text-3">
          {t('lastSentLabel', { time: config.lastSentAt.slice(0, 16).replace('T', ' ') })}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
        <button
          type="button"
          disabled={testing}
          onClick={() => void handleTest()}
          className="ts-btn-secondary"
        >
          {testing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Send className="h-3.5 w-3.5" />
          )}
          <span>{testing ? t('sendingTest') : t('sendTestReminder')}</span>
        </button>

        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSave()}
          className="ts-btn-primary min-w-[84px]"
        >
          {saving ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            t('save')
          )}
        </button>
      </div>
    </div>
  )
}
