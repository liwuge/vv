<script setup lang="ts">
import { Menu, Settings, X } from '@lucide/vue'
import SidebarContent from './SidebarContent.vue'
import { useUiStore } from '@/stores/ui'
import { assetUrl } from '@/lib/utils'

const ui = useUiStore()
const logoUrl = assetUrl('vv-mark.svg')
</script>

<template>
  <aside
    :class="[
      'hidden min-h-0 w-[252px] shrink-0 flex-col border-r border-sidebar-border bg-sidebar',
      !ui.sidebarCollapsed && 'lg:flex',
    ]"
    aria-label="导航与筛选"
  >
    <SidebarContent />
  </aside>

  <Teleport to="body">
    <Transition name="vv-drawer">
      <div v-if="ui.sidebarOpen" class="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="导航与筛选">
        <button
          type="button"
          class="absolute inset-0 bg-black/45 backdrop-blur-[2px]"
          aria-label="关闭导航"
          @click="ui.closeMobileSidebar()"
        />
        <aside class="absolute inset-y-0 left-0 flex w-[286px] max-w-[86vw] flex-col border-r border-sidebar-border bg-sidebar shadow-[16px_0_48px_rgba(0,0,0,0.22)]">
          <div class="flex h-14 shrink-0 items-center justify-between border-b border-sidebar-border px-4">
            <div class="flex items-center gap-2.5">
              <img :src="logoUrl" alt="" class="size-7" />
              <span class="text-[15px] font-bold tracking-[0.03em] text-foreground">VV</span>
              <span class="rounded-[4px] border border-border bg-background/70 px-1.5 py-0.5 text-[9.5px] font-medium tracking-wide text-muted-foreground">DESKTOP</span>
            </div>
            <button
              type="button"
              class="flex size-8 items-center justify-center rounded-[5px] text-muted-foreground hover:bg-accent hover:text-foreground"
              aria-label="关闭导航"
              @click="ui.closeMobileSidebar()"
            >
              <X class="size-4" />
            </button>
          </div>
          <SidebarContent />
        </aside>
      </div>
    </Transition>
  </Teleport>

  <span class="hidden"><Menu /><Settings /></span>
</template>

<style scoped>
.vv-drawer-enter-active,
.vv-drawer-leave-active {
  transition: opacity 180ms ease;
}
.vv-drawer-enter-active aside,
.vv-drawer-leave-active aside {
  transition: transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.vv-drawer-enter-from,
.vv-drawer-leave-to {
  opacity: 0;
}
.vv-drawer-enter-from aside,
.vv-drawer-leave-to aside {
  transform: translateX(-100%);
}
</style>
