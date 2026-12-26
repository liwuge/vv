<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { Copy, Images, LoaderCircle, Trash2 } from '@lucide/vue'
import type { MediaItem } from '@/lib/types'
import { SOURCE_META } from '@/lib/sources'
import { findDuplicateGroups, planDuplicateRemoval, type DuplicateDecision } from '@/lib/duplicates'
import { errorMessage, formatDuration, formatSavedAt } from '@/lib/utils'
import { useUiStore } from '@/stores/ui'
import { useToastStore } from '@/stores/toast'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import SourceIcon from '@/components/ui/SourceIcon.vue'

const ui = useUiStore()
const toast = useToastStore()

const groups = computed(() => findDuplicateGroups(ui.catalogItems))
const totalDuplicateItems = computed(() => groups.value.reduce((sum, group) => sum + group.items.length, 0))
const decisions = reactive<Record<string, DuplicateDecision>>({})
const error = ref('')
const saving = ref(false)

const groupSignature = computed(() =>
  groups.value.map((group) => group.key + '|' + group.items.map((item) => item.id).join(',')).join(';'),
)

watch(
  [() => ui.duplicateOpen, groupSignature],
  ([open]) => {
    error.value = ''
    if (open) resetDecisions()
  },
  { immediate: true },
)

function completenessScore(item: MediaItem): number {
  let score = 0
  if (item.localPath) score += 100
  if (item.favorite) score += 20
  if (item.playbackUrl) score += 10
  if (item.downloadUrl) score += 8
  if (item.coverUrl) score += 4
  if (item.description) score += 2
  score += Math.min(item.tags.length, 10)
  score += Math.min(item.images?.length || 0, 5)
  if (item.durationSec) score += 2
  if (item.year) score += 1
  return score
}

function defaultKeeper(items: MediaItem[]): string {
  return [...items].sort((a, b) => {
    const score = completenessScore(b) - completenessScore(a)
    if (score !== 0) return score
    return (b.updatedAt || '').localeCompare(a.updatedAt || '')
  })[0].id
}

function resetDecisions(): void {
  for (const key of Object.keys(decisions)) delete decisions[key]
  for (const group of groups.value) {
    decisions[group.key] = { dedupe: true, keepId: defaultKeeper(group.items) }
  }
  saving.value = false
}

function setDedupe(key: string, dedupe: boolean): void {
  const decision = decisions[key]
  if (!decision) return
  decision.dedupe = dedupe
  error.value = ''
}

function setKeeper(key: string, keepId: string): void {
  const decision = decisions[key]
  if (!decision) return
  decision.keepId = keepId
  error.value = ''
}

const selectedGroups = computed(
  () => groups.value.filter((group) => decisions[group.key]?.dedupe).length,
)
const plan = computed(() => planDuplicateRemoval(groups.value, decisions))

function closeDialog(): void {
  if (saving.value) return
  ui.closeDuplicates()
}

async function confirmDedupe(): Promise<void> {
  if (saving.value) return
  const current = plan.value
  if (!current.dedupedGroups) {
    error.value = '请至少勾选一组需要去重的项目'
    return
  }
  saving.value = true
  error.value = ''
  try {
    const result = await ui.removeDuplicateItems(current.removeIds)
    if (result.removed > 0) {
      toast.success('已去除 ' + result.removed + ' 个重复项目，保留 ' + current.keptIds.length + ' 个')
    }
    if (result.failed > 0) {
      error.value = result.error || '有 ' + result.failed + ' 个重复项目未能删除，请重试'
      return
    }
    ui.closeDuplicates()
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    saving.value = false
  }
}

function hideBrokenCover(event: Event): void {
  const image = event.target as HTMLImageElement | null
  if (image) image.style.display = 'none'
}

function itemTitle(item: MediaItem): string {
  return item.title || '未命名项目'
}
</script>

<template>
  <BaseDialog
    :open="ui.duplicateOpen"
    size="lg"
    :icon="Copy"
    title="重复项目"
    description="按来源地址匹配重复项目，查看每个项目的信息，再决定是否去重以及保留哪一个。"
    :prevent-outside-dismiss="saving"
    @update:open="(open: boolean) => !open && closeDialog()"
  >
    <div v-if="!groups.length" class="flex flex-col items-center gap-2 py-12 text-center" data-vv-duplicates-empty>
      <Copy class="size-8 text-muted-foreground/50" />
      <p class="text-[13px] font-medium text-foreground">没有发现重复项目</p>
      <p class="max-w-md text-[12px] leading-5 text-muted-foreground">当前全部项目中没有来源地址相同的条目。尾斜杠、常见的追踪参数、X 镜像域名以及 MissAV 镜像会被视为同一来源。</p>
    </div>
    <div v-else class="space-y-4" data-vv-duplicates-list>
      <p class="rounded-[8px] border border-border bg-muted/30 px-3 py-2.5 text-[12px] leading-5 text-muted-foreground">
        发现 <strong class="text-foreground">{{ groups.length }}</strong> 组重复、共
        <strong class="text-foreground">{{ totalDuplicateItems }}</strong> 个项目。逐组确认是否去重并选择要保留的项目；未勾选的组不会被修改。删除只移除资料库条目，不会删除已下载的本地文件。
      </p>

      <section
        v-for="group in groups"
        :key="group.key"
        class="rounded-[10px] border border-border bg-card/50 p-3"
        :data-vv-duplicate-group="group.key"
      >
        <div class="flex flex-wrap items-start justify-between gap-2 border-b border-border/70 pb-2.5">
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <span class="inline-flex items-center rounded-[4px] bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                重复 {{ group.items.length }} 项
              </span>
              <code class="min-w-0 break-all font-mono text-[11px] leading-5 text-muted-foreground">{{ group.key }}</code>
            </div>
            <p class="mt-1 text-[11.5px] text-muted-foreground">来源地址匹配成功。保留一项，其余所选重复项会被移除。</p>
          </div>
          <label class="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-[5px] border border-border bg-background px-2 py-1.5 text-[12px] font-medium text-foreground">
            <input
              type="checkbox"
              class="size-3.5 accent-primary"
              :checked="decisions[group.key]?.dedupe ?? false"
              :disabled="saving"
              :aria-label="`去重这一组：${group.items.length} 个来源相同的项目`"
              :data-vv-duplicate-enable="group.key"
              @change="setDedupe(group.key, ($event.target as HTMLInputElement).checked)"
            />
            {{ decisions[group.key]?.dedupe ? '去重这一组' : '保留全部（不去重）' }}
          </label>
        </div>

        <div class="mt-3 grid gap-3 md:grid-cols-2">
          <article
            v-for="candidate in group.items"
            :key="candidate.id"
            class="flex min-w-0 flex-col overflow-hidden rounded-[8px] border bg-background transition-colors"
            :class="decisions[group.key]?.keepId === candidate.id ? 'border-primary/70 ring-2 ring-primary/20' : 'border-border'"
            :data-vv-duplicate-item="candidate.id"
          >
            <div class="flex gap-3 p-2.5">
              <div
                class="relative aspect-video w-28 shrink-0 overflow-hidden rounded-[6px] bg-gradient-to-br"
                :class="SOURCE_META[candidate.source]?.placeholderGradient || 'from-zinc-800 to-zinc-600'"
              >
                <img
                  v-if="candidate.coverUrl"
                  :src="candidate.coverUrl"
                  alt=""
                  loading="lazy"
                  class="size-full object-cover"
                  @error="hideBrokenCover"
                />
                <SourceIcon v-else :source="candidate.source" class="absolute inset-0 m-auto size-6 text-white/60" />
              </div>
              <div class="min-w-0 flex-1">
                <h3 class="line-clamp-2 text-[13px] font-semibold leading-5 text-foreground">{{ itemTitle(candidate) }}</h3>
                <div class="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10.5px]">
                  <span class="inline-flex items-center gap-1 rounded-[4px] bg-secondary px-1.5 py-0.5 font-medium text-secondary-foreground">
                    <SourceIcon :source="candidate.source" class="size-3" />{{ SOURCE_META[candidate.source]?.label || candidate.source }}
                  </span>
                  <span v-if="candidate.hidden" class="rounded-[4px] bg-fuchsia-950/80 px-1.5 py-0.5 text-fuchsia-100">已隐藏</span>
                  <span v-if="candidate.favorite" class="rounded-[4px] bg-rose-500/15 px-1.5 py-0.5 text-rose-700 dark:text-rose-300">已收藏</span>
                  <span v-if="candidate.localPath" class="rounded-[4px] bg-emerald-500/15 px-1.5 py-0.5 text-emerald-700 dark:text-emerald-300">有本地文件</span>
                </div>
                <label class="mt-2 inline-flex cursor-pointer items-center gap-1.5 text-[12px] font-semibold text-primary">
                  <input
                    type="radio"
                    class="size-3.5 accent-primary"
                    :name="`duplicate-keep-${group.key}`"
                    :value="candidate.id"
                    :checked="decisions[group.key]?.keepId === candidate.id"
                    :disabled="saving"
                    :data-vv-duplicate-keep="candidate.id"
                    @change="setKeeper(group.key, candidate.id)"
                  />
                  {{ decisions[group.key]?.keepId === candidate.id ? '保留此项目' : '改为保留此项目' }}
                </label>
                <span
                  v-if="decisions[group.key]?.dedupe && decisions[group.key]?.keepId !== candidate.id"
                  class="ml-1.5 inline-flex rounded-[4px] bg-destructive/10 px-1.5 py-0.5 text-[10.5px] font-medium text-destructive"
                >将删除此项目</span>
              </div>
            </div>
            <dl class="grid grid-cols-2 gap-x-3 gap-y-1.5 border-t border-border/60 px-3 py-2.5 text-[11.5px] leading-[18px]">
              <div v-if="candidate.author" class="col-span-2 min-w-0"><dt class="inline text-muted-foreground">作者：</dt><dd class="inline break-words text-foreground">{{ candidate.author }}</dd></div>
              <div v-if="candidate.performers.length" class="col-span-2 min-w-0"><dt class="inline text-muted-foreground">出演：</dt><dd class="inline break-words text-foreground">{{ candidate.performers.join('、') }}</dd></div>
              <div v-if="candidate.durationSec"><dt class="inline text-muted-foreground">时长：</dt><dd class="inline text-foreground">{{ formatDuration(candidate.durationSec) }}</dd></div>
              <div v-if="candidate.year"><dt class="inline text-muted-foreground">年份：</dt><dd class="inline text-foreground">{{ candidate.year }}</dd></div>
              <div v-if="candidate.tags.length" class="col-span-2 min-w-0"><dt class="inline text-muted-foreground">标签：</dt><dd class="inline break-words text-foreground">{{ candidate.tags.map((tag) => '#' + tag).join(' ') }}</dd></div>
              <div v-if="candidate.images?.length" class="col-span-2 flex items-center gap-1 text-muted-foreground"><dt>图集：</dt><dd class="inline-flex items-center gap-1 text-foreground"><Images class="size-3" />{{ candidate.images.length }} 张图片</dd></div>
              <div class="col-span-2 min-w-0"><dt class="inline text-muted-foreground">来源地址：</dt><dd class="inline break-all font-mono text-[10.5px] text-foreground">{{ candidate.sourceUrl || '—' }}</dd></div>
              <div v-if="candidate.playbackUrl" class="col-span-2 min-w-0"><dt class="inline text-muted-foreground">播放地址：</dt><dd class="inline break-all font-mono text-[10.5px] text-foreground">{{ candidate.playbackUrl }}</dd></div>
              <div v-if="candidate.downloadUrl" class="col-span-2 min-w-0"><dt class="inline text-muted-foreground">下载地址：</dt><dd class="inline break-all font-mono text-[10.5px] text-foreground">{{ candidate.downloadUrl }}</dd></div>
              <div v-if="candidate.localPath" class="col-span-2 min-w-0"><dt class="inline text-muted-foreground">本地文件：</dt><dd class="inline break-all font-mono text-[10.5px] text-foreground">{{ candidate.localPath }}</dd></div>
              <div><dt class="inline text-muted-foreground">添加：</dt><dd class="inline text-foreground">{{ formatSavedAt(candidate.addedAt) }}</dd></div>
              <div><dt class="inline text-muted-foreground">更新：</dt><dd class="inline text-foreground">{{ formatSavedAt(candidate.updatedAt) }}</dd></div>
            </dl>
          </article>
        </div>
      </section>

      <p v-if="error" class="rounded-[6px] border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive" role="alert" data-vv-duplicate-error>{{ error }}</p>
    </div>

    <template #footer>
      <div v-if="groups.length" class="flex w-full flex-wrap items-center justify-between gap-2">
        <p class="text-[11.5px] text-muted-foreground" data-vv-duplicate-summary>
          已勾选 {{ selectedGroups }} / {{ groups.length }} 组 · 将删除 {{ plan.removeIds.length }} 个项目，保留 {{ plan.keptIds.length }} 个
        </p>
        <div class="flex items-center gap-2">
          <UiButton variant="outline" :disabled="saving" @click="closeDialog()">取消</UiButton>
          <UiButton
            variant="destructive"
            :disabled="saving || !selectedGroups"
            data-vv-duplicate-confirm
            @click="confirmDedupe()"
          >
            <LoaderCircle v-if="saving" class="size-3.5 animate-spin" />
            <Trash2 v-else class="size-3.5" />
            {{ saving ? '正在去重…' : `去重并删除 ${plan.removeIds.length} 个项目` }}
          </UiButton>
        </div>
      </div>
      <div v-else class="flex w-full justify-end">
        <UiButton variant="outline" @click="closeDialog()">关闭</UiButton>
      </div>
    </template>
  </BaseDialog>
</template>