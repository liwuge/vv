import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import type { ResolveResult } from '@/lib/types'
import { splitLinkInputs } from '@/lib/sources'
import { errorMessage } from '@/lib/utils'
import { useLibraryStore } from './library'
import { useUiStore } from './ui'
import type { ImportLinkFailure } from './ui'

export type ImportPhase = 'idle' | 'running' | 'completed' | 'failed'

/**
 * Runs link imports in the background so the import dialog can be closed
 * immediately. The store keeps the latest run's progress and unresolved
 * failures; the page-level progress bar opens the dialog again on demand.
 */
export const useImportStore = defineStore('import', () => {
  const phase = ref<ImportPhase>('idle')
  const total = ref(0)
  const done = ref(0)
  const imported = ref(0)
  const duplicateCount = ref(0)
  const failures = ref<ImportLinkFailure[]>([])
  const input = ref('')
  const error = ref('')
  let runToken = 0

  const running = computed(() => phase.value === 'running')
  const percent = computed(() =>
    total.value > 0 ? Math.min(100, Math.round((done.value / total.value) * 100)) : 0,
  )
  const visible = computed(
    () =>
      phase.value === 'running' ||
      phase.value === 'failed' ||
      (phase.value === 'completed' && failures.value.length > 0),
  )

  async function run(token: number, links: string[], raw: string, preResolved?: ResolveResult): Promise<void> {
    const ui = useUiStore()
    if (links.length === 1) {
      const single = links[0]
      const library = useLibraryStore()
      const existingIds = new Set(library.items.map((entry) => entry.id))
      try {
        const item = await ui.importLink(single, preResolved)
        if (token !== runToken) return
        if (existingIds.has(item.id)) duplicateCount.value = 1
        else imported.value = 1
      } catch (cause) {
        if (token !== runToken) return
        failures.value = [{ link: single, message: errorMessage(cause) }]
        input.value = single
      }
      if (token !== runToken) return
      done.value = total.value
      phase.value = failures.value.length ? 'completed' : 'idle'
      return
    }

    try {
      const result = await ui.importLinks(raw, (completed, count) => {
        if (token !== runToken) return
        total.value = count
        done.value = completed
      })
      if (token !== runToken) return
      imported.value = result.imported.length
      duplicateCount.value = result.duplicateCount
      failures.value = result.failures
      done.value = total.value
      if (result.failures.length) {
        input.value = result.failures.map((failure) => failure.link).join('\n')
        phase.value = 'completed'
      } else {
        phase.value = 'idle'
      }
    } catch (cause) {
      if (token !== runToken) return
      error.value = errorMessage(cause)
      phase.value = 'failed'
    }
  }

  /**
   * Start importing raw textarea content. Closes the dialog synchronously so
   * the user immediately returns to the library while resolution continues.
   */
  function start(raw: string, preResolved?: ResolveResult): Promise<void> {
    if (running.value) return Promise.resolve()
    const links = splitLinkInputs(raw)
    if (links.length === 0) return Promise.resolve()
    runToken += 1
    const token = runToken
    phase.value = 'running'
    total.value = links.length
    done.value = 0
    imported.value = 0
    duplicateCount.value = 0
    failures.value = []
    input.value = raw
    error.value = ''
    useUiStore().closeImport()
    return run(token, links, raw, preResolved)
  }

  function dismiss(): void {
    if (running.value) return
    runToken += 1
    phase.value = 'idle'
    total.value = 0
    done.value = 0
    imported.value = 0
    duplicateCount.value = 0
    failures.value = []
    input.value = ''
    error.value = ''
  }

  return {
    phase,
    total,
    done,
    imported,
    duplicateCount,
    failures,
    input,
    error,
    running,
    percent,
    visible,
    start,
    dismiss,
  }
})
