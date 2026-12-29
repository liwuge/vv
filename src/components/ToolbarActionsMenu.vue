<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  ArrowDownToLine,
  Copy,
  Ellipsis,
  ListChecks,
  Pencil,
  Search,
  SquarePen,
} from '@lucide/vue'
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from 'reka-ui'
import UiButton from '@/components/ui/UiButton.vue'
import { findDuplicateGroups } from '@/lib/duplicates'
import { useDownloadsStore } from '@/stores/downloads'
import { useUiStore } from '@/stores/ui'

const ui = useUiStore()
const downloads = useDownloadsStore()
const menuOpen = ref(false)
const duplicateCount = computed(() => findDuplicateGroups(ui.catalogItems).length)
const triggerLabel = computed(() =>
  downloads.activeCount
    ? `更多操作，${downloads.activeCount} 个下载进行中`
    : '更多操作',
)

const menuItemClass =
  'flex cursor-pointer select-none items-center gap-2 rounded-[4px] px-2 py-2 text-[12px] leading-4 text-foreground outline-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-45 [&_svg]:size-3.5 [&_svg]:shrink-0'

function run(action: () => void): void {
  menuOpen.value = false
  action()
}
</script>

<template>
  <DropdownMenuRoot v-model:open="menuOpen">
    <DropdownMenuTrigger as-child>
      <UiButton
        variant="ghost"
        size="sm"
        class="relative h-8 gap-1.5 px-2 text-muted-foreground hover:text-foreground"
        :title="triggerLabel"
        :aria-label="triggerLabel"
        data-vv-more-actions
      >
        <span class="relative">
          <Ellipsis class="size-4" />
          <span
            v-if="downloads.activeCount"
            class="absolute -top-1 -right-1 size-1.5 rounded-full bg-primary ring-2 ring-background"
          />
        </span>
        <span class="hidden sm:inline">更多</span>
        <span
          v-if="downloads.activeCount"
          class="inline-flex h-4 min-w-4 items-center justify-center rounded-[4px] bg-primary px-1 text-[10px] font-semibold text-primary-foreground tabular-nums"
        >
          {{ downloads.activeCount }}
        </span>
      </UiButton>
    </DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent
        align="end"
        :side-offset="8"
        :collision-padding="8"
        class="vv-popover-surface w-[232px] p-1.5"
        aria-label="更多操作"
      >
        <DropdownMenuLabel class="px-2 pt-1 pb-1.5 text-[10.5px] font-medium tracking-[0.04em] text-muted-foreground">
          查找与新建
        </DropdownMenuLabel>
        <DropdownMenuItem
          :class="menuItemClass"
          title="输入番号查询 JavDB 磁力与预览图"
          data-vv-more-action="javdb"
          @select="run(() => ui.openJavdbLookup())"
        >
          <Search />
          <span>番号查询</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          :class="menuItemClass"
          title="手动新建媒体条目"
          data-vv-more-action="new"
          @select="run(() => ui.openEditor(null))"
        >
          <SquarePen />
          <span>新建条目</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          :class="menuItemClass"
          :title="`下载队列，${downloads.activeCount} 个进行中`"
          data-vv-more-action="queue"
          @select="run(() => ui.openQueue())"
        >
          <ArrowDownToLine />
          <span>下载队列</span>
          <span
            v-if="downloads.activeCount"
            class="ml-auto text-[10.5px] font-medium text-muted-foreground tabular-nums"
          >
            {{ downloads.activeCount }} 个进行中
          </span>
        </DropdownMenuItem>
        <DropdownMenuSeparator class="-mx-1 my-1 h-px bg-border" />
        <DropdownMenuLabel class="px-2 pt-1 pb-1.5 text-[10.5px] font-medium tracking-[0.04em] text-muted-foreground">
          资料管理
        </DropdownMenuLabel>
        <DropdownMenuItem
          :class="menuItemClass"
          :title="ui.batchMode ? '退出批量编辑，清空已选项目' : '批量选择项目并编辑标签、收藏、删除或缓存'"
          data-vv-more-action="batch"
          @select="run(() => ui.toggleBatchMode())"
        >
          <ListChecks />
          <span>{{ ui.batchMode ? '退出批量' : '批量管理' }}</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          :class="menuItemClass"
          :title="duplicateCount ? '查看 ' + duplicateCount + ' 组来源地址相同的重复项目' : '按来源地址检查重复项目'"
          data-vv-more-action="dedup"
          @select="run(() => ui.openDuplicates())"
        >
          <Copy />
          <span>去重</span>
          <span
            v-if="duplicateCount"
            class="ml-auto text-[10.5px] font-medium text-muted-foreground tabular-nums"
          >
            {{ duplicateCount }} 组
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem
          :class="menuItemClass"
          :disabled="ui.filteredItems.length === 0"
          :title="ui.anyFilter ? '左右滑动编辑当前筛选结果中的项目信息' : '左右滑动编辑全部项目的信息'"
          data-vv-more-action="edit"
          @select="run(() => ui.openResourceEditor())"
        >
          <Pencil />
          <span>编辑资源</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
</template>
