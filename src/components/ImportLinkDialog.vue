<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { CircleAlert, Film, Link2, LoaderCircle, Plus, Sparkles } from '@lucide/vue'
import type { ResolveResult, SourceId } from '@/lib/types'
import { SOURCE_META, detectSource, splitLinkInputs } from '@/lib/sources'
import { formatDuration } from '@/lib/utils'
import { useUiStore } from '@/stores/ui'
import { useSettingsStore } from '@/stores/settings'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiTextarea from '@/components/ui/UiTextarea.vue'
import SourceIcon from '@/components/ui/SourceIcon.vue'
import { errorMessage } from '@/lib/utils'

const ui = useUiStore()
const settings = useSettingsStore()

const link = ref('')
const preview = ref<ResolveResult | null>(null)
const formError = ref('')
const submitting = ref(false)
const batchFailures = ref<Array<{ link: string; message: string }>>([])
const importProgress = ref<{ done: number; total: number } | null>(null)

const links = computed(() => splitLinkInputs(link.value))
const inputRows = computed(() => Math.min(6, Math.max(3, links.value.length + 1)))
const inputPlaceholder = [
  '每行一个链接，可一次导入多条',
  'https://x.com/…',
  'https://www.instagram.com/reel/…',
  'https://www.youtube.com/watch?v=…',
].join('\n')
const detectedSource = computed<SourceId>(() => detectSource(links.value[0] || ''))
const detectedMeta = computed(() => SOURCE_META[detectedSource.value])
const canSubmit = computed(() => links.value.length > 0 && !submitting.value)

watch(
  () => ui.importOpen,
  (open) => {
    if (!open) return
    link.value = ui.importPrefill
    preview.value = null
    formError.value = ''
    batchFailures.value = []
    importProgress.value = null
    submitting.value = false
  },
  { immediate: true },
)

watch(link, () => {
  formError.value = ''
  batchFailures.value = []
  if (preview.value && (links.value.length !== 1 || links.value[0] !== preview.value.sourceUrl)) {
    preview.value = null
  }
})

async function previewNow() {
  if (links.value.length === 0) {
    formError.value = '请先粘贴一个链接'
    return
  }
  if (links.value.length > 1) {
    formError.value = '解析预览一次只能查看一条链接，多条链接可以直接导入'
    return
  }
  const single = links.value[0]
  if (/^magnet:/i.test(single) && !single.includes('btih:')) {
    formError.value = '磁力链接缺少 btih 哈希'
    return
  }
  formError.value = ''
  const result = await ui.resolvePreview(single)
  if (result) { preview.value = result }
}

async function submit() {
  if (!canSubmit.value) return
  const targets = links.value
  if (targets.length === 1) {
    const single = targets[0]
    if (/^magnet:/i.test(single) && !preview.value && !single.includes('btih:')) {
      formError.value = '磁力链接缺少 btih 哈希'
      return
    }
    submitting.value = true
    formError.value = ''
    try {
      await ui.importLink(single, preview.value || undefined)
    } catch (error) {
      formError.value = errorMessage(error)
    } finally {
      submitting.value = false
    }
    return
  }

  submitting.value = true
  formError.value = ''
  batchFailures.value = []
  importProgress.value = { done: 0, total: targets.length }
  try {
    const result = await ui.importLinks(targets.join('\n'), (done, total) => {
      importProgress.value = { done, total }
    })
    if (result.failures.length) {
      // Keep only the failed lines so a retry cannot import the successful
      // ones a second time. Wait for the link watcher before restoring errors.
      link.value = result.failures.map((failure) => failure.link).join('\n')
      await nextTick()
      batchFailures.value = result.failures
    } else {
      ui.closeImport()
    }
  } catch (error) {
    formError.value = errorMessage(error)
  } finally {
    submitting.value = false
    importProgress.value = null
  }
}

function onLinkKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || (!event.metaKey && !event.ctrlKey)) return
  event.preventDefault()
  if (ui.resolving || submitting.value) return
  void submit()
}
</script>

<template>
  <BaseDialog
    :open="ui.importOpen"
    title="导入链接"
    description="粘贴来源页、视频直链或磁力链接，每行一个，可一次导入多条。"
    size="lg"
    :icon="Link2"
    @update:open="(value) => !value && ui.closeImport()"
  >
    <div class="space-y-4">
      <div>
        <div class="mb-1.5 flex items-center justify-between gap-2">
          <label for="vv-import-link" class="text-[12px] font-medium text-foreground">链接地址</label>
          <span
            v-if="links.length > 1"
            class="inline-flex items-center gap-1 rounded-[4px] bg-secondary px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground"
            :title="`将逐条导入 ${links.length} 条链接`"
          >
            <Link2 class="size-3" />
            {{ links.length }} 条链接
          </span>
          <span
            v-else
            class="inline-flex items-center gap-1 rounded-[4px] bg-secondary px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground"
            :title="`将按 ${detectedMeta.label} 来源导入`"
          >
            <SourceIcon :source="detectedSource" class="size-3" />
            识别为 {{ detectedMeta.label }}
          </span>
        </div>
        <UiTextarea
          id="vv-import-link"
          v-model="link"
          :rows="inputRows"
          :disabled="submitting"
          :invalid="Boolean(formError)"
          class="font-mono text-[12px] leading-5"
          :placeholder="inputPlaceholder"
          spellcheck="false"
          autocomplete="off"
          :title="settings.settings.autoResolveOnImport
            ? '每行一个链接，可一次导入多条。导入时会自动解析标题、封面与媒体地址；单条链接可先解析预览。'
            : '每行一个链接，可一次导入多条。导入时自动解析已关闭：将先保存链接与占位信息，之后可在详情页手动解析。'"
          @keydown="onLinkKeydown"
        />
      </div>

      <div
        v-if="formError || batchFailures.length"
        class="flex items-start gap-2 rounded-[5px] border border-destructive/25 bg-destructive/6 px-3 py-2.5 text-[12px] leading-[18px] text-destructive"
        role="alert"
      >
        <CircleAlert class="mt-0.5 size-3.5 shrink-0" />
        <div class="min-w-0 space-y-1">
          <p v-if="formError">{{ formError }}</p>
          <template v-if="batchFailures.length">
            <p>{{ batchFailures.length }} 条链接未导入，已保留在输入框中，请修改后重试：</p>
            <ul class="space-y-1">
              <li
                v-for="(failure, index) in batchFailures"
                :key="`${failure.link}-${index}`"
                class="line-clamp-2 break-all"
              >
                {{ failure.link }} — {{ failure.message }}
              </li>
            </ul>
          </template>
        </div>
      </div>

      <div v-if="preview" class="overflow-hidden rounded-[6px] border border-border bg-muted/30">
        <div class="flex items-center justify-between border-b border-border/70 px-3 py-2">
          <span class="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-foreground">
            <Sparkles class="size-3.5 text-primary" />
            解析预览
          </span>
          <span class="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
            <SourceIcon :source="preview.source" class="size-3" />
            {{ SOURCE_META[preview.source].label }}
          </span>
        </div>
        <div class="flex gap-3 p-3">
          <div class="relative hidden h-[64px] w-[112px] shrink-0 overflow-hidden rounded-[4px] bg-muted sm:block">
            <img v-if="preview.coverUrl" :src="preview.coverUrl" alt="" class="size-full object-cover" />
            <div v-else class="flex size-full items-center justify-center text-muted-foreground">
              <Film class="size-5" />
            </div>
          </div>
          <div class="min-w-0 flex-1">
            <p class="line-clamp-2 text-[13px] font-semibold leading-[19px] text-foreground">{{ preview.title }}</p>
            <div class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-muted-foreground">
              <span v-if="preview.author">{{ preview.author }}</span>
              <span v-if="preview.year">{{ preview.year }}</span>
              <span v-if="preview.durationSec">{{ formatDuration(preview.durationSec) }}</span>
              <span v-if="preview.playbackUrl" class="text-emerald-700 dark:text-emerald-400">含播放地址</span>
              <span v-if="preview.downloadUrl" class="text-sky-700 dark:text-sky-400">含下载地址</span>
              <span v-if="!preview.playbackUrl && !preview.downloadUrl && preview.source === 'magnet'" class="text-violet-600 dark:text-violet-400">磁力任务</span>
            </div>
            <p v-if="preview.performers?.length || preview.tags?.length" class="mt-1.5 truncate text-[11px] text-muted-foreground">
              {{ preview.performers?.join(' / ') }}{{ preview.performers?.length && preview.tags?.length ? '  ·  ' : '' }}{{ preview.tags?.map((tag) => `#${tag}`).join(' ') }}
            </p>
          </div>
        </div>
        <div v-if="preview.warnings?.length" class="border-t border-amber-500/20 bg-amber-500/6 px-3 py-2 text-[11.5px] leading-[17px] text-amber-800 dark:text-amber-300">
          {{ preview.warnings.join(' ') }}
        </div>
      </div>

    </div>

    <template #footer>
      <UiButton variant="outline" :disabled="submitting" @click="ui.closeImport()">取消</UiButton>
      <UiButton variant="outline" :disabled="links.length !== 1 || ui.resolving || submitting" @click="previewNow()">
        <LoaderCircle v-if="ui.resolving" class="size-3.5 animate-spin" />
        <Sparkles v-else class="size-3.5" />
        {{ ui.resolving ? '解析中…' : '解析预览' }}
      </UiButton>
      <UiButton :disabled="!canSubmit || ui.resolving" @click="submit()">
        <LoaderCircle v-if="submitting" class="size-3.5 animate-spin" />
        <Plus v-else class="size-3.5" />
        {{
          submitting
            ? importProgress
              ? `正在导入 ${importProgress.done}/${importProgress.total}…`
              : '正在导入…'
            : links.length > 1
              ? `导入 ${links.length} 条`
              : '导入资料库'
        }}
      </UiButton>
    </template>
  </BaseDialog>
</template>
