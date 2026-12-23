<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { CircleAlert, Film, Link2, LoaderCircle, Plus, Sparkles } from '@lucide/vue'
import type { ResolveResult, SourceId } from '@/lib/types'
import { SOURCE_META, detectSource, normalizeLinkInput } from '@/lib/sources'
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

const detectedSource = computed<SourceId>(() => detectSource(link.value.trim()))
const detectedMeta = computed(() => SOURCE_META[detectedSource.value])
const canSubmit = computed(() => Boolean(link.value.trim()) && !submitting.value)

watch(
  () => ui.importOpen,
  (open) => {
    if (!open) return
    link.value = ui.importPrefill
    preview.value = null
    formError.value = ''
    submitting.value = false
  },
  { immediate: true },
)

watch(link, (value) => {
  formError.value = ''
  if (preview.value && normalizeLinkInput(value) !== preview.value.sourceUrl) {
    preview.value = null
  }
})

async function previewNow() {
  if (!link.value.trim()) {
    formError.value = '请先粘贴一个链接'
    return
  }
  if (/^magnet:/i.test(link.value.trim()) && !link.value.includes('btih:')) {
    formError.value = '磁力链接缺少 btih 哈希'
    return
  }
  formError.value = ''
  const result = await ui.resolvePreview(link.value)
  if (result) { preview.value = result }
}

async function submit() {
  if (!canSubmit.value) return
  if (/^magnet:/i.test(link.value.trim()) && !preview.value && !link.value.includes('btih:')) {
    formError.value = '磁力链接缺少 btih 哈希'
    return
  }
  submitting.value = true
  formError.value = ''
  try {
    await ui.importLink(link.value, preview.value || undefined)
  } catch (error) {
    formError.value = errorMessage(error)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <BaseDialog
    :open="ui.importOpen"
    title="导入链接"
    description="粘贴来源页、视频直链或磁力链接，保存为一个媒体项目。"
    size="lg"
    :icon="Link2"
    @update:open="(value) => !value && ui.closeImport()"
  >
    <div class="space-y-4">
      <div>
        <div class="mb-1.5 flex items-center justify-between gap-2">
          <label for="vv-import-link" class="text-[12px] font-medium text-foreground">链接地址</label>
          <span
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
          :rows="3"
          :invalid="Boolean(formError)"
          class="font-mono text-[12px] leading-5"
          placeholder="https://x.com/…   https://www.instagram.com/reel/…   https://www.youtube.com/watch?v=…   https://t.me/…"
          spellcheck="false"
          autocomplete="off"
          @keydown.enter.exact.prevent="submit"
        />
        <p class="mt-1.5 text-[11.5px] leading-[17px] text-muted-foreground">
          支持 X / Twitter、Instagram、Telegram、missav.ai、YouTube / TikTok / Bilibili 等 yt-dlp 站点、普通网页与视频直链，以及带 btih 哈希的磁力链接。一次导入一个链接。
        </p>
      </div>

      <div
        v-if="formError"
        class="flex items-start gap-2 rounded-[5px] border border-destructive/25 bg-destructive/6 px-3 py-2.5 text-[12px] leading-[18px] text-destructive"
        role="alert"
      >
        <CircleAlert class="mt-0.5 size-3.5 shrink-0" />
        <span>{{ formError }}</span>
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

      <p v-else class="flex items-start gap-2 rounded-[5px] border border-dashed border-border px-3 py-2.5 text-[11.5px] leading-[18px] text-muted-foreground">
        <Sparkles class="mt-0.5 size-3.5 shrink-0 text-muted-foreground/70" />
        <span>
          {{ settings.settings.autoResolveOnImport ? '导入时会尝试解析真实标题、封面与媒体地址；也可以先点“解析预览”。' : '已关闭导入时自动解析：将先保存链接与占位信息，之后可在详情页手动解析。' }}
        </span>
      </p>
    </div>

    <template #footer>
      <UiButton variant="outline" :disabled="submitting" @click="ui.closeImport()">取消</UiButton>
      <UiButton variant="outline" :disabled="!link.trim() || ui.resolving || submitting" @click="previewNow()">
        <LoaderCircle v-if="ui.resolving" class="size-3.5 animate-spin" />
        <Sparkles v-else class="size-3.5" />
        {{ ui.resolving ? '解析中…' : '解析预览' }}
      </UiButton>
      <UiButton :disabled="!canSubmit || ui.resolving" @click="submit()">
        <LoaderCircle v-if="submitting" class="size-3.5 animate-spin" />
        <Plus v-else class="size-3.5" />
        {{ submitting ? '正在导入…' : '导入资料库' }}
      </UiButton>
    </template>
  </BaseDialog>
</template>
