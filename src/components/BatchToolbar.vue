<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { CheckCheck, Eye, EyeOff, Heart, HeartOff, ImageDown, LoaderCircle, Tag, Tags, Trash2 } from '@lucide/vue'
import { useUiStore } from '@/stores/ui'
import { useToastStore } from '@/stores/toast'
import { useMediaCacheStore } from '@/stores/mediaCache'
import { collectTagNames, MAX_TAG_LENGTH } from '@/lib/tags'
import { errorMessage } from '@/lib/utils'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiInput from '@/components/ui/UiInput.vue'

const ui = useUiStore()
const toast = useToastStore()
const mediaCache = useMediaCacheStore()

type BusyAction = '' | 'favorite' | 'unfavorite' | 'cache' | 'tag' | 'delete' | 'hide' | 'unhide'
const busy = ref<BusyAction>('')
const cacheProgress = ref('')

const selectedCount = computed(() => ui.batchSelectedCount)
const filteredCount = computed(() => ui.filteredItems.length)
const allFilteredSelected = computed(() => ui.batchAllFilteredSelected)

async function favorite(next: boolean): Promise<void> {
  if (busy.value) return
  busy.value = next ? 'favorite' : 'unfavorite'
  try {
    const result = await ui.batchFavorite(next)
    if (!result.ok) {
      toast.error(result.error || `有 ${result.failed} 个项目未能更新`)
      return
    }
    if (result.changed === 0) {
      toast.info(next ? '所选项目都已收藏' : '所选项目均未收藏')
      return
    }
    const suffix = result.skipped ? `，${result.skipped} 个无需改动` : ''
    toast.success(next ? `已收藏 ${result.changed} 个项目${suffix}` : `已取消收藏 ${result.changed} 个项目${suffix}`)
  } catch (error) {
    toast.error(errorMessage(error) || '批量更新收藏失败')
  } finally {
    busy.value = ''
  }
}

async function hideSelected(): Promise<void> {
  if (busy.value) return
  busy.value = 'hide'
  try {
    const result = await ui.batchHideSelected()
    // The hidden-lock dialog takes over; its unlock/setup flow applies the pending batch.
    if (result.pending) return
    if (!result.ok) {
      if (result.changed > 0) toast.success(`已隐藏 ${result.changed} 个项目`)
      toast.error(result.error || `有 ${result.failed} 个项目未能隐藏`)
      return
    }
    if (result.changed === 0) {
      toast.info(result.skipped ? '所选项目均已隐藏' : '请先选择项目')
      return
    }
    toast.success(`已隐藏 ${result.changed} 个项目`)
  } catch (error) {
    toast.error(errorMessage(error) || '批量隐藏失败')
  } finally {
    busy.value = ''
  }
}

async function unhideSelected(): Promise<void> {
  if (busy.value) return
  busy.value = 'unhide'
  try {
    const result = await ui.batchUnhideSelected()
    if (!result.ok) {
      if (result.changed > 0) toast.success(`已取消隐藏 ${result.changed} 个项目`)
      toast.error(result.error || `有 ${result.failed} 个项目未能取消隐藏`)
      return
    }
    if (result.changed === 0) {
      toast.info(result.skipped ? '所选项目均未隐藏' : '请先选择项目')
      return
    }
    toast.success(`已取消隐藏 ${result.changed} 个项目`)
  } catch (error) {
    toast.error(errorMessage(error) || '批量取消隐藏失败')
  } finally {
    busy.value = ''
  }
}

async function cacheSelected(): Promise<void> {
  if (busy.value) return
  if (!mediaCache.available) {
    toast.info('当前环境不支持本地媒体缓存，请使用桌面端')
    return
  }
  const items = [...ui.batchSelectedItems]
  if (!items.length) {
    toast.info('请先选择项目')
    return
  }
  busy.value = 'cache'
  cacheProgress.value = '准备缓存图片…'
  try {
    const result = await mediaCache.cacheItems(items, (done, total, cached, failed) => {
      cacheProgress.value = `正在缓存图片 ${done} / ${total}（成功 ${cached}${failed ? `，失败 ${failed}` : ''}）`
    })
    if (result.total === 0) {
      toast.info('所选项目没有可缓存的图片')
    } else if (!result.ok) {
      toast.error(`已缓存 ${result.cached} 张图片，${result.failed} 张失败：${result.error || '请稍后重试'}`)
    } else {
      toast.success(`已缓存 ${result.cached} 张图片到本机`)
    }
  } catch (error) {
    toast.error(errorMessage(error) || '缓存图片失败')
  } finally {
    busy.value = ''
    cacheProgress.value = ''
  }
}

// 批量标签对话框：可新增标签，也可从选中项目已有标签中选一个移除。
type TagMode = 'add' | 'remove'
const tagDialogOpen = ref(false)
const tagMode = ref<TagMode>('add')
const tagValue = ref('')
const tagError = ref('')
const tagBusy = ref(false)
const tagInput = ref<InstanceType<typeof UiInput> | null>(null)

const existingTags = computed(() => collectTagNames(ui.catalogItems))
const tagSuggestions = computed(() => {
  const query = tagValue.value.trim().replace(/^#+/, '').toLowerCase()
  if (tagMode.value !== 'add' || !query) return existingTags.value.slice(0, 24)
  return existingTags.value
    .filter((tag) => tag.toLowerCase() !== query && tag.toLowerCase().includes(query))
    .slice(0, 8)
})
const selectedTagCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const item of ui.batchSelectedItems) {
    for (const tag of item.tags) counts.set(tag, (counts.get(tag) || 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
})

function openTagDialog(mode: TagMode): void {
  if (busy.value) return
  tagMode.value = mode
  tagValue.value = ''
  tagError.value = ''
  tagDialogOpen.value = true
  if (mode === 'add') void nextTick(() => tagInput.value?.focus())
}

function closeTagDialog(): void {
  if (tagBusy.value) return
  tagDialogOpen.value = false
  tagError.value = ''
}

function pickTag(tag: string): void {
  if (tagBusy.value) return
  tagValue.value = tagValue.value.trim() === tag ? '' : tag
  tagError.value = ''
}

async function confirmTag(): Promise<void> {
  if (tagBusy.value || busy.value) return
  tagBusy.value = true
  busy.value = 'tag'
  tagError.value = ''
  try {
    if (tagMode.value === 'add') {
      const result = await ui.batchAddTag(tagValue.value)
      if (!result.ok) {
        tagError.value = result.changed
          ? `${result.error || '部分项目未能更新'}（已成功更新 ${result.changed} 个项目）`
          : result.error || '添加标签失败'
        return
      }
      tagDialogOpen.value = false
      if (result.changed === 0) toast.info(`所选项目均已带有标签 #${result.tag}`)
      else toast.success(`已为 ${result.changed} 个项目添加标签 #${result.tag}${result.skipped ? `，${result.skipped} 个已有该标签` : ''}`)
    } else {
      const result = await ui.batchRemoveTag(tagValue.value)
      if (!result.ok) {
        tagError.value = result.changed
          ? `${result.error || '部分项目未能更新'}（已成功更新 ${result.changed} 个项目）`
          : result.error || '移除标签失败'
        return
      }
      tagDialogOpen.value = false
      if (result.changed === 0) toast.info(`所选项目均没有标签 #${result.tag}`)
      else toast.success(`已从 ${result.changed} 个项目移除标签 #${result.tag}${result.skipped ? `，${result.skipped} 个没有该标签` : ''}`)
    }
  } catch (error) {
    tagError.value = errorMessage(error) || '批量标签操作失败'
  } finally {
    tagBusy.value = false
    busy.value = ''
  }
}

// 批量删除确认：默认仅移除项目记录，是否删除本地文件由用户单独勾选。
const deleteDialogOpen = ref(false)
const deleteLocalFile = ref(false)
const deleteError = ref('')
const deleteBusy = ref(false)
const selectedWithLocalFile = computed(() => ui.batchSelectedItems.filter((item) => Boolean(item.localPath?.trim())).length)

function openDeleteDialog(): void {
  if (busy.value) return
  deleteLocalFile.value = false
  deleteError.value = ''
  deleteDialogOpen.value = true
}

function closeDeleteDialog(): void {
  if (deleteBusy.value) return
  deleteDialogOpen.value = false
  deleteError.value = ''
}

async function confirmDelete(): Promise<void> {
  if (deleteBusy.value) return
  deleteBusy.value = true
  busy.value = 'delete'
  deleteError.value = ''
  try {
    const result = await ui.deleteBatchSelected(deleteLocalFile.value)
    if (result.removed > 0) toast.success(`已删除 ${result.removed} 个项目`)
    if (!result.ok) {
      deleteError.value = result.error || `有 ${result.failed} 个项目未能删除`
      return
    }
    deleteDialogOpen.value = false
  } catch (error) {
    deleteError.value = errorMessage(error) || '批量删除失败'
  } finally {
    deleteBusy.value = false
    busy.value = ''
  }
}
</script>

<template>
  <div class="shrink-0 border-b border-border/60 bg-primary/4 px-3 py-2.5 sm:px-5" data-vv-batch-toolbar>
    <div class="mx-auto flex w-full max-w-[1760px] flex-wrap items-center gap-x-2 gap-y-2">
      <div class="flex items-center gap-2">
        <span class="inline-flex h-6 items-center rounded-[4px] bg-primary/12 px-2 text-[12px] font-semibold text-primary tabular-nums">
          已选 {{ selectedCount }}
        </span>
        <span class="text-[11.5px] text-muted-foreground">共 {{ filteredCount }} 个当前结果</span>
      </div>
      <div class="flex items-center gap-1.5">
        <UiButton
          variant="ghost"
          size="sm"
          class="h-7 px-2 text-[11.5px]"
          :disabled="!filteredCount"
          data-vv-batch-select-all
          @click="ui.selectAllFilteredBatch()"
        >
          <CheckCheck class="size-3.5" />
          全选当前
        </UiButton>
        <UiButton
          variant="ghost"
          size="sm"
          class="h-7 px-2 text-[11.5px]"
          :disabled="!selectedCount"
          data-vv-batch-clear
          @click="ui.clearBatchSelection()"
        >
          清空
        </UiButton>
        <span v-if="allFilteredSelected && filteredCount" class="hidden text-[11px] text-muted-foreground sm:inline">当前结果已全选</span>
      </div>
      <div class="ml-auto flex flex-wrap items-center gap-1.5">
        <UiButton variant="outline" size="sm" class="h-7 px-2 text-[11.5px]" :disabled="!selectedCount || Boolean(busy)" data-vv-batch-add-tag @click="openTagDialog('add')">
          <Tags class="size-3.5" /> 添加标签
        </UiButton>
        <UiButton variant="outline" size="sm" class="h-7 px-2 text-[11.5px]" :disabled="!selectedCount || Boolean(busy)" data-vv-batch-remove-tag @click="openTagDialog('remove')">
          <Tag class="size-3.5" /> 移除标签
        </UiButton>
        <UiButton variant="outline" size="sm" class="h-7 px-2 text-[11.5px]" :disabled="!selectedCount || Boolean(busy)" data-vv-batch-favorite @click="favorite(true)">
          <Heart class="size-3.5" /> 收藏
        </UiButton>
        <UiButton variant="outline" size="sm" class="h-7 px-2 text-[11.5px]" :disabled="!selectedCount || Boolean(busy)" data-vv-batch-unfavorite @click="favorite(false)">
          <HeartOff class="size-3.5" /> 取消收藏
        </UiButton>
        <UiButton
          variant="outline"
          size="sm"
          class="h-7 px-2 text-[11.5px]"
          :disabled="!selectedCount || Boolean(busy)"
          title="把所选项目设为已隐藏；已隐藏的项目会跳过，隐藏锁未解锁时会先提示解锁"
          data-vv-batch-hide
          @click="hideSelected()"
        >
          <LoaderCircle v-if="busy === 'hide'" class="size-3.5 animate-spin" />
          <EyeOff v-else class="size-3.5" />
          隐藏
        </UiButton>
        <UiButton
          variant="outline"
          size="sm"
          class="h-7 px-2 text-[11.5px]"
          :disabled="!selectedCount || Boolean(busy)"
          title="把已选中的隐藏项目恢复为普通项目"
          data-vv-batch-unhide
          @click="unhideSelected()"
        >
          <LoaderCircle v-if="busy === 'unhide'" class="size-3.5 animate-spin" />
          <Eye v-else class="size-3.5" />
          取消隐藏
        </UiButton>
        <UiButton
          variant="outline"
          size="sm"
          class="h-7 px-2 text-[11.5px]"
          :disabled="!selectedCount || Boolean(busy) || !mediaCache.available"
          :title="mediaCache.available ? '把所选项目的封面和图集图片下载到本机缓存' : '当前环境不支持本地媒体缓存，请使用桌面端'"
          data-vv-batch-cache
          @click="cacheSelected()"
        >
          <LoaderCircle v-if="busy === 'cache'" class="size-3.5 animate-spin" />
          <ImageDown v-else class="size-3.5" />
          缓存图片
        </UiButton>
        <UiButton variant="destructive-outline" size="sm" class="h-7 px-2 text-[11.5px]" :disabled="!selectedCount || Boolean(busy)" data-vv-batch-delete @click="openDeleteDialog()">
          <Trash2 class="size-3.5" /> 删除
        </UiButton>
      </div>
    </div>
    <p v-if="cacheProgress" class="mx-auto mt-1.5 w-full max-w-[1760px] text-[11.5px] text-muted-foreground" role="status" data-vv-batch-cache-progress>
      {{ cacheProgress }}
    </p>
  </div>

  <BaseDialog
    :open="tagDialogOpen"
    :title="tagMode === 'add' ? '批量添加标签' : '批量移除标签'"
    :description="tagMode === 'add' ? '为选中的项目添加同一个标签。' : '从选中的项目上移除一个已有标签。'"
    size="md"
    :icon="Tags"
    @update:open="(open) => !open && closeTagDialog()"
  >
    <form id="vv-batch-tag-form" @submit.prevent="confirmTag()">
      <p class="text-[12.5px] leading-5 text-muted-foreground">
        {{ tagMode === 'add'
          ? `为已选的 ${selectedCount} 个项目添加标签；已带该标签的项目会跳过，其它标签保持不变。`
          : `从已选的 ${selectedCount} 个项目上移除标签；没有该标签的项目会跳过，其它标签保持不变。` }}
      </p>
      <div v-if="tagMode === 'add'" class="mt-3">
        <label for="vv-batch-tag-input" class="mb-1.5 block text-[12px] font-medium text-foreground">标签名称</label>
        <UiInput
          id="vv-batch-tag-input"
          ref="tagInput"
          v-model="tagValue"
          :maxlength="MAX_TAG_LENGTH"
          placeholder="例如：ins"
          :invalid="Boolean(tagError)"
          :disabled="tagBusy"
          data-vv-batch-tag-input
        />
        <p class="mt-1.5 text-[11px] leading-[17px] text-muted-foreground">最多 40 个字符，不含逗号或换行；大小写不同的同名标签会沿用已有写法。</p>
      </div>
      <div v-else class="mt-3">
        <p class="mb-1.5 text-[12px] font-medium text-foreground">选择要移除的标签</p>
        <div v-if="selectedTagCounts.length" class="flex max-h-[220px] flex-wrap gap-1.5 overflow-y-auto rounded-[6px] border border-border bg-muted/20 p-2.5">
          <button
            v-for="([tag, count]) in selectedTagCounts"
            :key="tag"
            type="button"
            class="inline-flex h-7 items-center gap-1.5 rounded-[4px] border px-2 text-[12px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            :class="tagValue === tag ? 'border-primary bg-primary/12 text-primary' : 'border-border bg-background text-foreground hover:border-foreground/25'"
            :aria-pressed="tagValue === tag"
            :disabled="tagBusy"
            :data-vv-batch-remove-option="tag"
            @click="pickTag(tag)"
          >
            <span>#{{ tag }}</span>
            <span class="text-[10.5px] text-muted-foreground tabular-nums">{{ count }}</span>
          </button>
        </div>
        <p v-else class="rounded-[6px] border border-dashed border-border px-3 py-4 text-center text-[12px] text-muted-foreground">
          所选项目目前没有标签可以移除。
        </p>
      </div>
      <div v-if="tagMode === 'add' && tagSuggestions.length" class="mt-3">
        <p class="mb-1.5 text-[11.5px] text-muted-foreground">已有标签（点击选用）</p>
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="tag in tagSuggestions"
            :key="tag"
            type="button"
            class="h-6 rounded-[4px] border border-border bg-secondary px-2 text-[11.5px] text-secondary-foreground transition-colors outline-none hover:border-foreground/20 hover:bg-secondary/75 focus-visible:ring-2 focus-visible:ring-ring/40"
            :class="tagValue.trim() === tag ? 'border-primary text-primary' : ''"
            :disabled="tagBusy"
            :data-vv-batch-tag-suggestion="tag"
            @click="tagValue = tag"
          >
            #{{ tag }}
          </button>
        </div>
      </div>
      <p v-if="tagError" class="mt-3 break-words text-[11.5px] leading-5 text-destructive" role="alert" data-vv-batch-tag-error>{{ tagError }}</p>
    </form>
    <template #footer>
      <UiButton variant="outline" :disabled="tagBusy" @click="closeTagDialog()">取消</UiButton>
      <UiButton
        type="submit"
        form="vv-batch-tag-form"
        :disabled="tagBusy || !tagValue.trim() || !selectedCount"
        data-vv-batch-tag-submit
      >
        <LoaderCircle v-if="tagBusy" class="size-3.5 animate-spin" />
        <Tags v-else class="size-3.5" />
        {{ tagBusy ? '保存中…' : tagMode === 'add' ? '添加标签' : '移除标签' }}
      </UiButton>
    </template>
  </BaseDialog>

  <BaseDialog
    :open="deleteDialogOpen"
    title="批量删除项目？"
    :description="`删除已选的 ${selectedCount} 个项目。`"
    size="sm"
    :icon="Trash2"
    :prevent-outside-dismiss="deleteBusy"
    @update:open="(open) => !open && closeDeleteDialog()"
  >
    <p class="text-[13px] leading-6 text-foreground">
      确定删除已选的 <span class="font-semibold tabular-nums">{{ selectedCount }}</span> 个项目吗？隐藏项目会从其加密保险库中删除。
    </p>
    <label v-if="selectedWithLocalFile" class="mt-3 flex cursor-pointer items-start gap-2.5 rounded-[6px] border border-border bg-muted/25 px-3 py-2.5">
      <input
        v-model="deleteLocalFile"
        type="checkbox"
        class="mt-0.5 size-4 shrink-0 accent-primary"
        :disabled="deleteBusy"
        data-vv-batch-delete-local-file
      />
      <span class="min-w-0">
        <span class="block text-[12.5px] font-medium leading-5 text-foreground">同时删除已下载的本地文件</span>
        <span class="mt-0.5 block text-[11.5px] leading-[18px] text-muted-foreground">已选的 {{ selectedWithLocalFile }} 个项目有本地文件；不勾选时只移除项目，文件会保留。</span>
        <span class="mt-1 block text-[11.5px] leading-[18px] text-destructive">勾选后这些文件会从磁盘删除，无法恢复。</span>
      </span>
    </label>
    <div class="mt-3 flex items-start gap-2 rounded-[6px] border border-amber-500/25 bg-amber-500/6 px-3 py-2.5 text-[12px] leading-5 text-amber-700 dark:text-amber-300">
      <Trash2 class="mt-0.5 size-3.5 shrink-0" />
      <p>已选项目的进行中下载任务会取消。此操作无法在 VV 内撤销。</p>
    </div>
    <p v-if="deleteError" class="mt-3 break-words text-[11.5px] text-destructive" role="alert" data-vv-batch-delete-error>{{ deleteError }}</p>
    <template #footer>
      <UiButton variant="outline" :disabled="deleteBusy" @click="closeDeleteDialog()">保留项目</UiButton>
      <UiButton variant="destructive" :disabled="deleteBusy || !selectedCount" data-vv-batch-confirm-delete @click="confirmDelete()">
        <LoaderCircle v-if="deleteBusy" class="size-3.5 animate-spin" />
        <Trash2 v-else class="size-3.5" />
        {{ deleteBusy ? '删除中…' : '删除项目' }}
      </UiButton>
    </template>
  </BaseDialog>
</template>
