<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { CircleAlert, LoaderCircle, Search, Tag, Trash2 } from '@lucide/vue'
import { useUiStore } from '@/stores/ui'
import { useToastStore } from '@/stores/toast'
import { SOURCE_META } from '@/lib/sources'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiInput from '@/components/ui/UiInput.vue'
import SourceIcon from '@/components/ui/SourceIcon.vue'

const ui = useUiStore()
const toast = useToastStore()

const nameInput = ref<InstanceType<typeof UiInput> | null>(null)
const name = ref('')
const query = ref('')
const selectedIds = ref<Set<string>>(new Set())
const error = ref('')
const saving = ref(false)
const deleteConfirm = ref(false)

const editing = computed(() => ui.tagEditorTag !== null)
const dialogTitle = computed(() =>
  deleteConfirm.value ? `删除标签 #${ui.tagEditorTag ?? ''}` : editing.value ? '编辑标签' : '新建标签',
)
const dialogDescription = computed(() =>
  deleteConfirm.value
    ? '确认是否从所有项目中移除这个标签。'
    : editing.value
      ? '修改标签名称，并选择使用该标签的项目。'
      : '创建一个标签，并选择要添加它的项目。',
)

const tokens = computed(() => query.value.trim().toLowerCase().split(/\s+/).filter(Boolean))
const visibleItems = computed(() => {
  const words = tokens.value
  if (words.length === 0) return ui.catalogItems
  return ui.catalogItems.filter((item) => {
    const haystack = [
      item.title,
      item.author ?? '',
      ...item.performers,
      ...item.tags,
      SOURCE_META[item.source].label,
    ]
      .join('\n')
      .toLowerCase()
    return words.every((word) => haystack.includes(word))
  })
})

const selectedCount = computed(() =>
  ui.catalogItems.reduce((count, item) => count + (selectedIds.value.has(item.id) ? 1 : 0), 0),
)
const taggedCount = computed(() =>
  ui.tagEditorTag === null
    ? 0
    : ui.catalogItems.filter((item) => item.tags.includes(ui.tagEditorTag as string)).length,
)

watch(
  () => [ui.tagEditorOpen, ui.tagEditorTag] as const,
  ([open]) => {
    if (!open) return
    name.value = ui.tagEditorTag ?? ''
    query.value = ''
    error.value = ''
    saving.value = false
    deleteConfirm.value = false
    selectedIds.value = new Set(
      ui.tagEditorTag === null
        ? []
        : ui.catalogItems.filter((item) => item.tags.includes(ui.tagEditorTag as string)).map((item) => item.id),
    )
    void nextTick(() => nameInput.value?.focus())
  },
  { immediate: true },
)

function handleOpenChange(open: boolean): void {
  if (!open && !saving.value) ui.closeTagEditor()
}

function toggleItem(id: string): void {
  const next = new Set(selectedIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  selectedIds.value = next
}

function selectVisible(): void {
  const next = new Set(selectedIds.value)
  for (const item of visibleItems.value) next.add(item.id)
  selectedIds.value = next
}

function clearSelection(): void {
  selectedIds.value = new Set()
}

function hideBrokenCover(event: Event): void {
  const image = event.currentTarget as HTMLImageElement | null
  if (image) image.style.display = 'none'
}

async function save(): Promise<void> {
  if (saving.value || deleteConfirm.value) return
  saving.value = true
  error.value = ''
  try {
    const result = await ui.saveTagEdit({ name: name.value, selectedIds: selectedIds.value })
    if (!result.ok) {
      error.value = result.error ?? '标签保存失败'
      return
    }
    const message = result.created
      ? `已新建标签 #${result.name}，已添加到 ${result.changed} 个项目`
      : result.changed > 0
        ? `已更新标签 #${result.name}，涉及 ${result.changed} 个项目`
        : '标签没有变化'
    toast.success(message)
    ui.closeTagEditor()
  } finally {
    saving.value = false
  }
}

function askDelete(): void {
  if (saving.value || ui.tagEditorTag === null) return
  error.value = ''
  deleteConfirm.value = true
}

function cancelDelete(): void {
  if (saving.value) return
  error.value = ''
  deleteConfirm.value = false
}

async function confirmDelete(): Promise<void> {
  if (saving.value || ui.tagEditorTag === null) return
  const tag = ui.tagEditorTag
  saving.value = true
  error.value = ''
  try {
    const result = await ui.deleteTag(tag)
    if (!result.ok) {
      error.value = result.error ?? '标签删除失败'
      return
    }
    toast.success(
      result.changed > 0 ? `已删除标签 #${tag}，从 ${result.changed} 个项目移除` : `已删除标签 #${tag}`,
    )
    ui.closeTagEditor()
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <BaseDialog
    :open="ui.tagEditorOpen"
    :title="dialogTitle"
    :description="dialogDescription"
    size="lg"
    :icon="Tag"
    @update:open="handleOpenChange"
  >
    <template v-if="deleteConfirm">
      <div class="space-y-3">
        <div
          class="flex items-start gap-2.5 rounded-[6px] border border-destructive/25 bg-destructive/5 px-3.5 py-3 text-destructive"
          role="alert"
        >
          <CircleAlert class="mt-0.5 size-4 shrink-0" />
          <div class="min-w-0 space-y-1">
            <p class="text-[13px] font-medium leading-5">
              确定删除标签 #<span class="font-semibold">{{ ui.tagEditorTag }}</span> 吗？
            </p>
            <p class="text-[12px] leading-5">
              将从 {{ taggedCount }} 个项目上移除该标签，项目本身不会被删除。此操作无法撤销。
            </p>
          </div>
        </div>
        <div
          v-if="error"
          class="flex items-start gap-2 rounded-[6px] border border-destructive/25 bg-destructive/5 px-3 py-2.5 text-[12px] leading-5 text-destructive"
          role="alert"
          data-vv-tag-editor-error
        >
          <CircleAlert class="mt-0.5 size-3.5 shrink-0" />
          <span class="min-w-0 break-words">{{ error }}</span>
        </div>
      </div>
    </template>

    <form v-else id="vv-tag-editor-form" class="space-y-4" @submit.prevent="save">
      <div
        v-if="error"
        class="flex items-start gap-2 rounded-[6px] border border-destructive/25 bg-destructive/5 px-3 py-2.5 text-[12px] leading-5 text-destructive"
        role="alert"
        data-vv-tag-editor-error
      >
        <CircleAlert class="mt-0.5 size-3.5 shrink-0" />
        <span class="min-w-0 break-words">{{ error }}</span>
      </div>

      <div>
        <div class="flex items-baseline justify-between gap-3">
          <label
            for="vv-tag-editor-name"
            class="text-[12px] font-medium text-foreground"
          >
            标签名称
          </label>
          <span class="text-[10.5px] text-muted-foreground">编辑时可用 # 前缀，保存会自动去除</span>
        </div>
        <UiInput
          id="vv-tag-editor-name"
          ref="nameInput"
          v-model="name"
          placeholder="例如：ins"
          autocomplete="off"
          maxlength="64"
          class="mt-1.5"
          aria-label="标签名称"
          data-vv-tag-name
        />
        <p class="mt-1.5 text-[11px] leading-4 text-muted-foreground">
          {{ editing
            ? '改名会同步更新所有使用此标签的项目；取消勾选会把旧标签从对应项目移除。'
            : '保存后会添加到下方勾选的项目。' }}
        </p>
      </div>

      <div>
        <div class="flex items-end justify-between gap-3">
          <div class="min-w-0">
            <div class="text-[12px] font-semibold text-foreground">选择项目</div>
            <p class="mt-0.5 text-[11px] leading-4 text-muted-foreground">
              已选 {{ selectedCount }} / {{ ui.catalogItems.length }} 个项目
            </p>
          </div>
          <div class="flex shrink-0 items-center gap-1">
            <UiButton
              variant="ghost"
              size="sm"
              :disabled="visibleItems.length === 0"
              data-vv-tag-select-visible
              @click="selectVisible()"
            >
              全选当前
            </UiButton>
            <UiButton
              variant="ghost"
              size="sm"
              :disabled="selectedCount === 0"
              data-vv-tag-clear-selection
              @click="clearSelection()"
            >
              清空
            </UiButton>
          </div>
        </div>

        <div class="relative mt-2.5">
          <Search
            class="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <UiInput
            v-model="query"
            placeholder="搜索已保存的项目（标题、作者、标签…）"
            aria-label="搜索已保存的项目"
            class="pl-8"
            data-vv-tag-search
          />
        </div>

        <div
          class="mt-2 max-h-[min(40vh,330px)] overflow-y-auto rounded-[6px] border border-border bg-background"
        >
          <div v-if="visibleItems.length" class="divide-y divide-border/60">
            <label
              v-for="item in visibleItems"
              :key="item.id"
              class="flex cursor-pointer items-center gap-3 px-2.5 py-2 transition-colors hover:bg-muted/40"
              :class="selectedIds.has(item.id) && 'bg-primary/5'"
            >
              <input
                type="checkbox"
                class="size-4 shrink-0 accent-primary"
                :checked="selectedIds.has(item.id)"
                :aria-label="`选择项目：${item.title}`"
                :data-vv-tag-item="item.id"
                @change="toggleItem(item.id)"
              />
              <span
                class="relative grid h-10 w-[68px] shrink-0 place-items-center overflow-hidden rounded-[4px] text-white"
                :class="['bg-linear-to-br', SOURCE_META[item.source].placeholderGradient]"
              >
                <img
                  v-if="item.coverUrl"
                  :src="item.coverUrl"
                  alt=""
                  class="absolute inset-0 size-full object-cover"
                  loading="lazy"
                  referrerpolicy="no-referrer"
                  @error="hideBrokenCover"
                />
                <SourceIcon :source="item.source" class="relative size-4 drop-shadow" />
              </span>
              <span class="min-w-0 flex-1">
                <span class="flex min-w-0 items-center gap-1.5">
                  <span class="truncate text-[12.5px] font-medium text-foreground">{{ item.title }}</span>
                  <span
                    v-if="item.hidden"
                    class="shrink-0 rounded-[3px] bg-fuchsia-950/80 px-1.5 py-0.5 text-[9.5px] font-semibold tracking-wide text-fuchsia-100"
                  >
                    已隐藏
                  </span>
                </span>
                <span
                  class="mt-0.5 flex min-w-0 items-center gap-1.5 text-[10.5px] text-muted-foreground"
                >
                  <SourceIcon :source="item.source" class="size-3 shrink-0" />
                  <span class="shrink-0">{{ SOURCE_META[item.source].label }}</span>
                  <span v-if="item.author" class="truncate">· {{ item.author }}</span>
                </span>
              </span>
            </label>
          </div>
          <p v-else class="px-4 py-8 text-center text-[12px] text-muted-foreground">
            {{ ui.catalogItems.length === 0 ? '还没有可选择的项目，请先导入项目。' : '没有匹配搜索的项目' }}
          </p>
        </div>
      </div>
    </form>

    <template #footer>
      <div class="flex w-full flex-wrap items-center justify-end gap-2">
        <template v-if="deleteConfirm">
          <UiButton variant="outline" :disabled="saving" @click="cancelDelete()">取消</UiButton>
          <UiButton
            variant="destructive"
            :disabled="saving"
            data-vv-confirm-tag-delete
            @click="confirmDelete()"
          >
            <LoaderCircle v-if="saving" class="size-3.5 animate-spin" />
            <Trash2 v-else class="size-3.5" />
            {{ saving ? '删除中…' : '确认删除' }}
          </UiButton>
        </template>
        <template v-else>
          <UiButton
            v-if="editing"
            variant="destructive-outline"
            class="mr-auto"
            :disabled="saving"
            data-vv-delete-tag
            @click="askDelete()"
          >
            <Trash2 class="size-3.5" />
            删除标签
          </UiButton>
          <UiButton variant="outline" :disabled="saving" @click="ui.closeTagEditor()">取消</UiButton>
          <UiButton type="submit" form="vv-tag-editor-form" :disabled="saving" data-vv-save-tag>
            <LoaderCircle v-if="saving" class="size-3.5 animate-spin" />
            <Tag v-else class="size-3.5" />
            {{ saving ? '保存中…' : editing ? '保存修改' : '创建标签' }}
          </UiButton>
        </template>
      </div>
    </template>
  </BaseDialog>
</template>
