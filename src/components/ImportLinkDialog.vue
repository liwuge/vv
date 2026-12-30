<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { CircleAlert, Film, Link2, LoaderCircle, Plus, Sparkles } from '@lucide/vue'
import type { ResolveResult, SourceId } from '@/lib/types'
import { SOURCE_META, detectSource, splitLinkInputs } from '@/lib/sources'
import { formatBytes, formatDuration } from '@/lib/utils'
import { useUiStore } from '@/stores/ui'
import { useSettingsStore } from '@/stores/settings'
import { useImportStore } from '@/stores/import'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiTextarea from '@/components/ui/UiTextarea.vue'
import SourceIcon from '@/components/ui/SourceIcon.vue'
import { errorMessage } from '@/lib/utils'

const ui = useUiStore()
const settings = useSettingsStore()
const importJob = useImportStore()

const link = ref('')
const preview = ref<ResolveResult | null>(null)
const formError = ref('')
const batchFailures = ref<Array<{ link: string; message: string }>>([])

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
const running = computed(() => importJob.running)
const canSubmit = computed(() => links.value.length > 0 && !running.value)
const previewingMagnet = computed(() => /^magnet:/i.test(links.value[0] || ''))

async function showImportFailures(): Promise<void> {
  preview.value = null
  formError.value = ''
  link.value = importJob.failures.map((failure) => failure.link).join('\n')
  await nextTick()
  batchFailures.value = importJob.failures
}

async function showImportError(): Promise<void> {
  preview.value = null
  batchFailures.value = []
  link.value = importJob.input
  await nextTick()
  formError.value = importJob.error || '导入失败，请重试'
}

async function loadDialogState(): Promise<void> {
  preview.value = null
  formError.value = ''
  batchFailures.value = []
  if (importJob.phase === 'running') {
    link.value = importJob.input
    return
  }
  if (importJob.phase === 'completed' && importJob.failures.length) {
    await showImportFailures()
    return
  }
  if (importJob.phase === 'failed') {
    await showImportError()
    return
  }
  link.value = ui.importPrefill
}

watch(
  () => ui.importOpen,
  (open) => {
    if (!open) return
    void loadDialogState()
  },
  { immediate: true },
)

watch(
  () => importJob.phase,
  (phase) => {
    if (phase === 'completed' && importJob.failures.length) {
      void showImportFailures()
      return
    }
    if (phase === 'failed') {
      void showImportError()
      return
    }
    if (phase === 'idle' && ui.importOpen) ui.closeImport()
  },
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

function submit(): void {
  if (!canSubmit.value) return
  const targets = links.value
  if (targets.length === 1) {
    const single = targets[0]
    if (/^magnet:/i.test(single) && !preview.value && !single.includes('btih:')) {
      formError.value = '磁力链接缺少 btih 哈希'
      return
    }
  }

  formError.value = ''
  batchFailures.value = []
  // Start closes the dialog immediately; resolution continues in the
  // background store and progress is shown on the library page.
  void importJob.start(link.value, targets.length === 1 ? preview.value || undefined : undefined)
}

function onLinkKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || (!event.metaKey && !event.ctrlKey)) return
  event.preventDefault()
  if (ui.resolving || running.value) return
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
      <div
        v-if="running"
        class="flex flex-col gap-3 rounded-[6px] border border-primary/25 bg-primary/[0.06] px-3.5 py-4"
        data-vv-import-running
        role="status"
      >
        <div class="flex items-center gap-2 text-[13px] font-medium text-foreground">
          <LoaderCircle class="size-4 animate-spin text-primary" />
          正在导入 {{ importJob.done }} / {{ importJob.total }}…
          <span class="ml-auto font-mono text-[11.5px] text-muted-foreground">{{ importJob.percent }}%</span>
        </div>
        <div class="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            class="h-full rounded-full bg-primary transition-[width] duration-200"
            :style="{ width: `${importJob.percent}%` }"
          />
        </div>
        <p class="text-[11.5px] leading-[17px] text-muted-foreground">
          导入会在后台继续进行，关闭这个窗口不会中断。可以在页面的导入进度条上再次打开这里。
        </p>
      </div>

      <template v-if="!running">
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
              <span v-if="!preview.playbackUrl && !preview.downloadUrl && preview.source === 'magnet'" class="text-violet-600 dark:text-violet-400">BitTorrent 下载</span>
            </div>
            <p v-if="preview.performers?.length || preview.tags?.length" class="mt-1.5 truncate text-[11px] text-muted-foreground">
              {{ preview.performers?.join(' / ') }}{{ preview.performers?.length && preview.tags?.length ? '  ·  ' : '' }}{{ preview.tags?.map((tag) => `#${tag}`).join(' ') }}
            </p>
          </div>
        </div>
        <div
          v-if="preview.magnetContent"
          class="space-y-1.5 border-t border-border/70 bg-background/30 px-3 py-2.5"
          data-vv-magnet-files
        >
          <div class="flex items-center justify-between gap-2 text-[11.5px] text-muted-foreground">
            <span class="font-medium text-foreground">磁力内容</span>
            <span class="tabular-nums">
              {{ preview.magnetContent.files.length }} 个文件 · {{ formatBytes(preview.magnetContent.totalBytes) }}
            </span>
          </div>
          <ul
            v-if="preview.magnetContent.files.length"
            class="max-h-36 space-y-1 overflow-y-auto pr-1"
          >
            <li
              v-for="(file, index) in preview.magnetContent.files"
              :key="`${file.path}-${index}`"
              class="flex items-start justify-between gap-3 text-[11.5px]"
            >
              <span class="min-w-0 break-all font-mono">{{ file.path || '未命名文件' }}</span>
              <span class="shrink-0 tabular-nums text-muted-foreground">{{ formatBytes(file.size) }}</span>
            </li>
          </ul>
          <p v-else class="text-[11.5px] text-muted-foreground">没有发现可下载的文件</p>
        </div>
        <div v-if="preview.warnings?.length" class="border-t border-amber-500/20 bg-amber-500/6 px-3 py-2 text-[11.5px] leading-[17px] text-amber-800 dark:text-amber-300">
          {{ preview.warnings.join(' ') }}
        </div>
      </div>
      </template>
    </div>

    <template #footer>
      <template v-if="running">
        <UiButton variant="outline" @click="ui.closeImport()">关闭</UiButton>
      </template>
      <template v-else>
        <UiButton variant="outline" @click="ui.closeImport()">取消</UiButton>
        <UiButton variant="outline" :disabled="links.length !== 1 || ui.resolving" @click="previewNow()">
          <LoaderCircle v-if="ui.resolving" class="size-3.5 animate-spin" />
          <Sparkles v-else class="size-3.5" />
          {{ ui.resolving ? (previewingMagnet ? '读取磁力内容…' : '解析中…') : '解析预览' }}
        </UiButton>
        <UiButton :disabled="!canSubmit || ui.resolving" @click="submit()">
          <Plus class="size-3.5" />
          {{ links.length > 1 ? `导入 ${links.length} 条` : '导入资料库' }}
        </UiButton>
      </template>
    </template>
  </BaseDialog>
</template>
