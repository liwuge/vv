<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight, CircleAlert, EyeOff, LoaderCircle, Pencil, Plus, X } from '@lucide/vue'
import type { MediaItem, SourceId } from '@/lib/types'
import { SOURCE_IDS } from '@/lib/types'
import { SOURCE_META, isDirectVideoUrl, isHlsUrl, isHttpUrl, normalizeLinkInput, parseMagnet } from '@/lib/sources'
import { formatDuration, parseDurationInput, splitList } from '@/lib/utils'
import { normalizeTagName, validateTagName } from '@/lib/tags'
import { useUiStore } from '@/stores/ui'
import { useLibraryStore } from '@/stores/library'
import { useToastStore } from '@/stores/toast'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiTextarea from '@/components/ui/UiTextarea.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import SourceIcon from '@/components/ui/SourceIcon.vue'

const ui = useUiStore()
const library = useLibraryStore()
const toast = useToastStore()

const sourceOptions = SOURCE_IDS.map((id) => ({ value: id, label: SOURCE_META[id].label }))

const form = reactive({
  title: '',
  source: 'web' as SourceId,
  sourceUrl: '',
  author: '',
  performersText: '',
  tags: [] as string[],
  durationText: '',
  yearText: '',
  description: '',
  coverUrl: '',
  playbackUrl: '',
  downloadUrl: '',
})

const formError = ref('')
const saving = ref(false)
const queueCoverFailed = ref(false)
const baselineJson = ref('')
const tagInput = ref('')
const tagError = ref('')
const tagComposing = ref(false)
let pointerStart: { x: number; y: number } | null = null

const queueActive = computed(() => ui.editorQueue.length > 0)
const queuePosition = computed(() => ui.editorQueueIndex + 1)
const queueTotal = computed(() => ui.editorQueue.length)
const queueItem = computed(() => ui.editorItem)
const previewCoverUrl = computed(() => form.coverUrl.trim() || queueItem.value?.images?.[0] || '')

/** Stable serialization of every editable field, used to detect unsaved changes. */
function snapshotForm(): string {
  return JSON.stringify([
    form.title,
    form.source,
    form.sourceUrl,
    form.author,
    form.performersText,
    form.tags,
    tagInput.value,
    form.durationText,
    form.yearText,
    form.description,
    form.coverUrl,
    form.playbackUrl,
    form.downloadUrl,
  ])
}
const formDirty = computed(() => snapshotForm() !== baselineJson.value)

function resetForm(item?: MediaItem): void {
  pointerStart = null
  form.title = item?.title || ''
  form.source = item?.source || 'web'
  form.sourceUrl = item?.sourceUrl || ''
  form.author = item?.author || ''
  form.performersText = item?.performers.join(', ') || ''
  form.tags = [...(item?.tags || [])]
  tagInput.value = ''
  tagError.value = ''
  tagComposing.value = false
  form.durationText = item?.durationSec ? formatDuration(item.durationSec) : ''
  form.yearText = item?.year ? String(item.year) : ''
  form.description = item?.description || ''
  form.coverUrl = item?.coverUrl || ''
  form.playbackUrl = item?.playbackUrl || ''
  form.downloadUrl = item?.downloadUrl || ''
  formError.value = ''
  saving.value = false
  queueCoverFailed.value = false
  baselineJson.value = snapshotForm()
}

watch(
  [() => ui.editorOpen, () => ui.editorId],
  ([open]) => {
    if (open) resetForm(ui.editorItem)
  },
  { immediate: true },
)

watch(
  () => form.coverUrl,
  () => {
    queueCoverFailed.value = false
  },
)

const parsedPerformers = computed(() => splitList(form.performersText))
watch(tagInput, () => {
  if (tagError.value) tagError.value = ''
})

/** 将通过输入框输入的标签加入当前项目；输入有误时保留文本并展示原因。 */
function commitTagInput(): boolean {
  const raw = tagInput.value.trim()
  if (!raw) {
    tagInput.value = ''
    tagError.value = ''
    return true
  }
  const candidate = normalizeTagName(raw)
  const invalid = validateTagName(candidate)
  if (invalid) {
    tagError.value = invalid
    return false
  }
  if (form.tags.some((tag) => tag.toLowerCase() === candidate.toLowerCase())) {
    tagError.value = `标签 #${candidate} 已存在`
    return false
  }
  form.tags.push(candidate)
  tagInput.value = ''
  tagError.value = ''
  return true
}

function onTagKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || event.isComposing || tagComposing.value || event.keyCode === 229) return
  // 阻止 Enter 提交整个编辑表单，只确认当前输入的标签。
  event.preventDefault()
  commitTagInput()
}

function removeTag(tag: string): void {
  form.tags = form.tags.filter((entry) => entry !== tag)
  tagError.value = ''
}

function validateHttp(value: string, label: string, allowRelative = false): string | null {
  const text = value.trim()
  if (!text) return null
  if (allowRelative && (text.startsWith('/') || text.startsWith('data:image/'))) return null
  try {
    const url = new URL(text)
    if (!['http:', 'https:'].includes(url.protocol)) return `${label}需要以 http:// 或 https:// 开头`
    return null
  } catch {
    return `${label}格式不正确`
  }
}

async function persist(): Promise<boolean> {
  const title = form.title.trim()
  if (!title) {
    formError.value = '请填写项目标题'
    return false
  }

  const rawSourceUrl = normalizeLinkInput(form.sourceUrl.trim())
  if (rawSourceUrl) {
    if (/^magnet:/i.test(rawSourceUrl)) {
      if (!parseMagnet(rawSourceUrl)) {
        formError.value = '磁力链接缺少合法的 btih 哈希'
        return false
      }
    } else if (!/^https?:\/\//i.test(rawSourceUrl)) {
      formError.value = '来源地址需要是 http(s) 链接或 magnet 磁力链接'
      return false
    }
  }

  const coverError = validateHttp(form.coverUrl, '封面地址', true)
  if (coverError) {
    formError.value = coverError
    return false
  }
  const playbackError = validateHttp(form.playbackUrl, '播放地址')
  if (playbackError) {
    formError.value = playbackError
    return false
  }
  const downloadError = validateHttp(form.downloadUrl, '下载地址')
  if (downloadError) {
    formError.value = downloadError
    return false
  }
  if (isHlsUrl(form.downloadUrl)) {
    formError.value = 'HLS 播放列表（.m3u8）不支持直接下载，请仅填写播放地址'
    return false
  }

  let durationSec: number | undefined
  if (form.durationText.trim()) {
    durationSec = parseDurationInput(form.durationText)
    if (!durationSec) {
      formError.value = '时长格式不正确，请输入 mm:ss 或 hh:mm:ss'
      return false
    }
  }

  let year: number | undefined
  if (form.yearText.trim()) {
    if (!/^\d{4}$/.test(form.yearText.trim())) {
      formError.value = '年份应为四位数字，例如 2026'
      return false
    }
    year = Number(form.yearText.trim())
    if (year < 1900 || year > 2100) {
      formError.value = '年份需在 1900 到 2100 之间'
      return false
    }
  }

  if (!commitTagInput()) return false

  saving.value = true
  try {
    const common = {
      title,
      source: form.source,
      sourceUrl: rawSourceUrl,
      author: form.author.trim() || undefined,
      performers: parsedPerformers.value,
      tags: [...form.tags],
      durationSec,
      year,
      description: form.description.trim() || undefined,
      coverUrl: form.coverUrl.trim() || undefined,
      playbackUrl: form.playbackUrl.trim() || undefined,
      downloadUrl: form.downloadUrl.trim() || undefined,
    }

    if (ui.editorId) {
      const updated = await ui.updateCatalogItem(ui.editorId, common)
      if (!updated) {
        formError.value = '项目已不存在或当前暂时无法更新，请重试'
        return false
      }
      toast.success(updated.hidden ? '已隐藏项目信息已更新' : '项目信息已更新')
    } else {
      // 若填写了视频直链但未填下载地址，自动作为下载地址，省去重复粘贴。
      if (
        !common.downloadUrl &&
        common.playbackUrl &&
        !isHlsUrl(common.playbackUrl) &&
        isDirectVideoUrl(common.playbackUrl) &&
        isHttpUrl(common.playbackUrl)
      ) {
        common.downloadUrl = common.playbackUrl
      }
      library.createItemFromDraft(common)
      toast.success('已创建新项目')
      if (!common.coverUrl) {
        toast.info('未填写封面地址，将使用来源配色的占位封面')
      }
    }
    baselineJson.value = snapshotForm()
    return true
  } catch (error) {
    formError.value = error instanceof Error ? error.message : '保存失败'
    return false
  } finally {
    saving.value = false
  }
}

async function save(): Promise<void> {
  const saved = await persist()
  if (!saved) return
  if (queueActive.value) return
  ui.closeEditor()
}

/** Close only after confirming that unsaved edits can be discarded. */
function requestCloseEditor(): void {
  if (saving.value) return
  if (formDirty.value && !window.confirm('有未保存的修改，确定放弃吗？')) return
  pointerStart = null
  ui.closeEditor()
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(target.closest('input, textarea, select, button, a, [contenteditable="true"]'))
}

/** Move one resource in the filtered carousel, saving pending edits first. */
async function navigate(delta: number): Promise<void> {
  if (saving.value) return
  const index = ui.editorQueueIndex
  const next = index + delta
  if (index < 0 || next < 0 || next >= ui.editorQueue.length) return
  if (formDirty.value) {
    const saved = await persist()
    if (!saved) return
    if (delta === 0) return
  }
  pointerStart = null
  ui.stepEditor(delta)
}

function onPointerDown(event: PointerEvent): void {
  pointerStart = null
  if (!queueActive.value || saving.value) return
  if (event.pointerType === 'mouse' && event.button !== 0) return
  if (isEditableTarget(event.target)) return
  pointerStart = { x: event.clientX, y: event.clientY }
}

function onPointerUp(event: PointerEvent): void {
  if (!pointerStart) return
  const dx = event.clientX - pointerStart.x
  const dy = event.clientY - pointerStart.y
  pointerStart = null
  if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy)) {
    void navigate(dx < 0 ? 1 : -1)
  }
}

function onPointerCancel(): void {
  pointerStart = null
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (!ui.editorOpen || !queueActive.value || saving.value) return
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
  if (isEditableTarget(event.target)) return
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    void navigate(-1)
  } else if (event.key === 'ArrowRight') {
    event.preventDefault()
    void navigate(1)
  }
}

onMounted(() => {
  window.addEventListener('keydown', onWindowKeydown)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('pointercancel', onPointerCancel)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWindowKeydown)
  window.removeEventListener('pointerup', onPointerUp)
  window.removeEventListener('pointercancel', onPointerCancel)
})
</script>

<template>
  <BaseDialog
    :open="ui.editorOpen"
    :title="queueActive ? '编辑资源' : ui.editorId ? '编辑项目' : '新建项目'"
    :description="queueActive ? '左右滑动或使用键盘左右方向键切换当前筛选结果中的项目，修改后保存。' : ui.editorId ? '修改资料库中的元数据与媒体地址，保存后立即生效。' : '手动录入项目信息，也可以只保存来源链接稍后整理。'"
    size="lg"
    :padded="!queueActive"
    :body-class="queueActive ? 'lg:overflow-hidden' : ''"
    :content-class="queueActive ? 'h-[min(88vh,900px)] w-[90vw] max-w-none' : ''"
    :icon="ui.editorId ? Pencil : Plus"
    @update:open="(value) => !value && requestCloseEditor()"
  >
    <form
      id="vv-editor-form"
      :class="queueActive ? 'min-h-0 lg:grid lg:h-full lg:grid-cols-[minmax(300px,0.9fr)_minmax(0,1.1fr)]' : ''"
      novalidate
      @submit.prevent="save"
      @pointerdown="onPointerDown"
    >
      <aside
        v-if="queueActive && queueItem"
        data-vv-resource-preview
        aria-label="当前资源预览"
        class="flex min-h-0 flex-col border-b border-border bg-muted/25 lg:border-r lg:border-b-0"
      >
        <div class="flex shrink-0 items-center justify-between gap-2 px-4 py-3 sm:px-5">
          <span class="text-[11px] font-semibold tracking-[0.07em] text-muted-foreground uppercase">资源预览</span>
          <div class="flex min-w-0 items-center gap-2 text-[12px] text-muted-foreground">
            <span data-vv-editor-position>资源 {{ queuePosition }} / {{ queueTotal }}</span>
            <span v-if="formDirty" data-vv-editor-dirty class="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">未保存</span>
          </div>
        </div>

        <div class="flex min-h-[220px] min-w-0 flex-1 items-center justify-center px-4 sm:px-5 lg:min-h-0 lg:pb-5">
          <div
            class="relative flex h-[min(42vh,460px)] w-full items-center justify-center overflow-hidden rounded-[6px] border border-border bg-black lg:h-full"
            :class="SOURCE_META[queueItem.source].placeholderGradient"
          >
            <img
              v-if="previewCoverUrl && !queueCoverFailed"
              data-vv-editor-preview-image
              :src="previewCoverUrl"
              alt="当前资源的封面预览"
              class="relative size-full object-contain"
              draggable="false"
              @error="queueCoverFailed = true"
            />
            <div v-else class="relative flex flex-col items-center gap-2 text-white/80">
              <SourceIcon :source="queueItem.source" class="size-9" />
              <span class="text-[11px] font-medium">{{ previewCoverUrl ? '封面加载失败' : '暂未设置封面' }}</span>
            </div>
          </div>
        </div>

        <div class="shrink-0 border-t border-border/70 px-4 py-3.5 sm:px-5">
          <p class="line-clamp-2 text-[13px] font-medium text-foreground">{{ queueItem.title }}</p>
          <div class="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
            <SourceIcon :source="queueItem.source" class="size-3" />
            <span>{{ SOURCE_META[queueItem.source].label }}</span>
            <span v-if="queueItem.hidden" class="inline-flex items-center gap-0.5 rounded-[3px] bg-fuchsia-950/80 px-1.5 py-0.5 text-fuchsia-100">
              <EyeOff class="size-2.5" />已隐藏
            </span>
            <span>{{ formDirty ? '有未保存更改' : '已保存' }}</span>
          </div>
          <p class="mt-2 text-[11px] leading-[16px] text-muted-foreground">
            左右滑动或在非输入区域按 ← / → 切换资源；有未保存的修改时会先校验并保存。
          </p>
        </div>
      </aside>

      <div
        data-vv-editor-fields
        :class="queueActive ? 'min-w-0 space-y-5 px-4 py-4 sm:px-5 lg:min-h-0 lg:overflow-y-auto lg:px-6 lg:py-5' : 'space-y-5'"
      >

        <div
          v-if="formError"
          class="flex items-start gap-2 rounded-[5px] border border-destructive/25 bg-destructive/6 px-3 py-2.5 text-[12px] leading-[18px] text-destructive"
          role="alert"
        >
          <CircleAlert class="mt-0.5 size-3.5 shrink-0" />
          <span>{{ formError }}</span>
        </div>

        <section>
          <h3 class="mb-2.5 text-[11px] font-semibold tracking-[0.07em] text-muted-foreground uppercase">基本信息</h3>
          <div class="grid grid-cols-1 gap-x-3 gap-y-3 sm:grid-cols-2">
            <div class="sm:col-span-2">
              <label for="vv-edit-title" class="mb-1 block text-[12px] font-medium text-foreground">
                标题 <span class="text-destructive">*</span>
              </label>
              <UiInput id="vv-edit-title" v-model="form.title" maxlength="160" placeholder="项目标题" :invalid="Boolean(formError && !form.title.trim())" />
            </div>

            <div>
              <label for="vv-edit-source" class="mb-1 block text-[12px] font-medium text-foreground">来源</label>
              <div class="relative">
                <SourceIcon :source="form.source" class="pointer-events-none absolute top-1/2 left-3 z-10 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <UiSelect id="vv-edit-source" v-model="form.source" :options="sourceOptions" class="pl-8" />
              </div>
            </div>

            <div>
              <label for="vv-edit-year" class="mb-1 block text-[12px] font-medium text-foreground">年份</label>
              <UiInput id="vv-edit-year" v-model="form.yearText" inputmode="numeric" maxlength="4" placeholder="例如 2026" />
            </div>

            <div>
              <label for="vv-edit-author" class="mb-1 block text-[12px] font-medium text-foreground">作者 / 发布者</label>
              <UiInput id="vv-edit-author" v-model="form.author" maxlength="100" placeholder="创作者、工作室或频道" />
            </div>

            <div>
              <label for="vv-edit-duration" class="mb-1 block text-[12px] font-medium text-foreground">时长</label>
              <UiInput id="vv-edit-duration" v-model="form.durationText" placeholder="mm:ss 或 hh:mm:ss" />
            </div>

            <div class="sm:col-span-2">
              <label for="vv-edit-performers" class="mb-1 block text-[12px] font-medium text-foreground">出演</label>
              <UiInput id="vv-edit-performers" v-model="form.performersText" placeholder="多位出演用逗号分隔，例如 Mina Laurent, Elena Voss" />
              <div v-if="parsedPerformers.length" class="mt-1.5 flex flex-wrap gap-1">
                <span v-for="name in parsedPerformers" :key="name" class="rounded-[4px] bg-secondary px-1.5 py-0.5 text-[10.5px] font-medium text-secondary-foreground">{{ name }}</span>
              </div>
            </div>

            <div class="sm:col-span-2">
              <label for="vv-edit-tags" class="mb-1 block text-[12px] font-medium text-foreground">标签</label>
              <UiInput
                id="vv-edit-tags"
                v-model="tagInput"
                :invalid="Boolean(tagError)"
                placeholder="输入标签，按 Enter 确认，例如 4K"
                aria-describedby="vv-edit-tags-help"
                data-vv-tag-input
                @keydown="onTagKeydown"
                @compositionstart="tagComposing = true"
                @compositionend="tagComposing = false"
              />
              <p id="vv-edit-tags-help" class="mt-1.5 text-[11px] leading-[17px] text-muted-foreground">
                输入标签后按 Enter 确认，可连续添加多个；点击标签上的 × 移除。
              </p>
              <p v-if="tagError" class="mt-1.5 text-[11.5px] leading-5 text-destructive" role="alert" data-vv-tag-error>{{ tagError }}</p>
              <div v-if="form.tags.length" class="mt-1.5 flex flex-wrap gap-1" data-vv-tag-list>
                <span
                  v-for="tag in form.tags"
                  :key="tag"
                  class="inline-flex items-center gap-1 rounded-[4px] bg-primary/10 py-0.5 pr-0.5 pl-1.5 text-[10.5px] font-medium text-primary"
                >
                  #{{ tag }}
                  <button
                    type="button"
                    class="rounded-[2px] p-0.5 text-primary/65 transition-colors outline-none hover:bg-primary/15 hover:text-primary focus-visible:ring-2 focus-visible:ring-ring/40"
                    :aria-label="`移除标签 #${tag}`"
                    :title="`移除标签 #${tag}`"
                    :data-vv-tag-remove="tag"
                    @click="removeTag(tag)"
                  >
                    <X class="size-3" aria-hidden="true" />
                  </button>
                </span>
              </div>
            </div>

            <div class="sm:col-span-2">
              <label for="vv-edit-description" class="mb-1 block text-[12px] font-medium text-foreground">简介</label>
              <UiTextarea id="vv-edit-description" v-model="form.description" :rows="3" maxlength="800" placeholder="一段简短的内容说明（可选）" />
            </div>
          </div>
        </section>

        <section>
          <h3 class="mb-2.5 text-[11px] font-semibold tracking-[0.07em] text-muted-foreground uppercase">封面与媒体地址</h3>
          <div class="space-y-3">
            <div>
              <label for="vv-edit-source-url" class="mb-1 block text-[12px] font-medium text-foreground">来源地址 / 磁力 URI</label>
              <UiInput id="vv-edit-source-url" v-model="form.sourceUrl" class="font-mono text-[12px]" spellcheck="false" placeholder="https://… 或 magnet:?xt=urn:btih:…" />
            </div>
            <div>
              <label for="vv-edit-cover" class="mb-1 block text-[12px] font-medium text-foreground">封面地址</label>
              <UiInput id="vv-edit-cover" v-model="form.coverUrl" class="font-mono text-[12px]" spellcheck="false" placeholder="https://…/cover.jpg 或本地图片地址" />
            </div>
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  for="vv-edit-playback"
                  class="mb-1 block text-[12px] font-medium text-foreground"
                  title="支持 MP4 / WebM 直链与 HLS（.m3u8）"
                >播放地址</label>
                <UiInput
                  id="vv-edit-playback"
                  v-model="form.playbackUrl"
                  class="font-mono text-[12px]"
                  spellcheck="false"
                  placeholder="https://…/video.mp4"
                  title="支持 MP4 / WebM 直链与 HLS（.m3u8）"
                />
              </div>
              <div>
                <label
                  for="vv-edit-download"
                  class="mb-1 block text-[12px] font-medium text-foreground"
                  title="留空则尝试从来源或播放地址获取"
                >下载地址</label>
                <UiInput
                  id="vv-edit-download"
                  v-model="form.downloadUrl"
                  class="font-mono text-[12px]"
                  spellcheck="false"
                  placeholder="https://…/video.mp4"
                  title="留空则尝试从来源或播放地址获取"
                />
              </div>
            </div>
          </div>
        </section>
      </div>
    </form>

    <template #footer>
      <div class="flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div v-if="queueActive" class="flex items-center gap-2">
          <UiButton
            variant="outline"
            size="sm"
            data-vv-editor-prev
            :disabled="saving || ui.editorQueueIndex <= 0"
            aria-label="上一个资源"
            @click="navigate(-1)"
          >
            <ChevronLeft class="size-3.5" />
            上一项
          </UiButton>
          <UiButton
            variant="outline"
            size="sm"
            data-vv-editor-next
            :disabled="saving || ui.editorQueueIndex >= queueTotal - 1"
            aria-label="下一个资源"
            @click="navigate(1)"
          >
            下一项
            <ChevronRight class="size-3.5" />
          </UiButton>
        </div>
        <div class="ml-auto flex items-center gap-2">
          <UiButton variant="outline" :disabled="saving" @click="requestCloseEditor()">取消</UiButton>
          <UiButton :disabled="saving" @click="save()">
            <LoaderCircle v-if="saving" class="size-3.5 animate-spin" />
            <Plus v-else-if="!ui.editorId" class="size-3.5" />
            {{ saving ? '保存中…' : ui.editorId ? '保存修改' : '创建项目' }}
          </UiButton>
        </div>
      </div>
    </template>
  </BaseDialog>
</template>
