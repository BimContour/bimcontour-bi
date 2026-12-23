<script setup>
/**
 * A block that collapses into a thin strip docked to the nearest viewport edge.
 * The content stays mounted (v-show), so the 3D scene and the selected element
 * are not reloaded when the block is collapsed or expanded.
 *
 * The slot receives { collapse, expand, toggle, collapsed }; place collapse
 * buttons in the block headers and mark them with data-collapsible-trigger.
 */
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref } from 'vue'
import Icon from '@/components/common/Icon.vue'
import {
  dockSpan,
  dockStripStyle,
  edgeDockStacks,
  isVerticalEdge,
  pickNearestEdge,
  releaseDockAnywhere,
  reserveDock,
} from './collapsible-dock.js'

const props = defineProps({
  /** Label shown on the collapsed strip. */
  title: { type: String, default: '' },
  /** Icon name from common/Icon.vue. */
  icon: { type: String, default: 'layers' },
})
const emit = defineEmits(['update:collapsed'])

const rootEl = ref(null)
const active = ref(true)
const collapsed = ref(false)
const dockEdge = ref('')
const dockSpanPx = ref(0)
const dockCenter = ref(0)
const dockId = Symbol('collapsible-block')
const viewport = ref({
  width: typeof window === 'undefined' ? 1200 : window.innerWidth,
  height: typeof window === 'undefined' ? 800 : window.innerHeight,
})

const dockEntry = computed(() => (
  dockEdge.value
    ? edgeDockStacks[dockEdge.value].find((entry) => entry.id === dockId) || null
    : null
))

const stripStyle = computed(() => (
  collapsed.value && dockEdge.value
    ? dockStripStyle(dockEdge.value, dockEntry.value, viewport.value.width, viewport.value.height)
    : null
))

const stripClass = computed(() => [
  `is-edge-${dockEdge.value}`,
  isVerticalEdge(dockEdge.value) ? 'is-vertical' : 'is-horizontal',
])

function measureViewport() {
  viewport.value = { width: window.innerWidth, height: window.innerHeight }
}

function collapse() {
  if (collapsed.value || !rootEl.value) return
  const rect = rootEl.value.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  measureViewport()
  const edge = pickNearestEdge(rect, viewport.value.width, viewport.value.height)
  const span = dockSpan(edge, rect, viewport.value.width, viewport.value.height)
  const center = isVerticalEdge(edge) ? rect.top + rect.height / 2 : rect.left + rect.width / 2
  reserveDock(edgeDockStacks, edge, dockId, span, center, viewport.value.width, viewport.value.height)
  dockSpanPx.value = span
  dockCenter.value = center
  dockEdge.value = edge
  collapsed.value = true
  emit('update:collapsed', true)
}

function expand() {
  if (!collapsed.value) return
  releaseDockAnywhere(edgeDockStacks, dockId)
  dockEdge.value = ''
  collapsed.value = false
  emit('update:collapsed', false)
  nextTick(() => {
    rootEl.value?.querySelector('[data-collapsible-trigger]')?.focus?.({ preventScroll: true })
  })
}

function toggle() {
  if (collapsed.value) expand()
  else collapse()
}

function onResize() {
  measureViewport()
}

onMounted(() => {
  measureViewport()
  window.addEventListener('resize', onResize)
})

/* KeepAlive: do not leave a collapsed page's strip over another page. */
onDeactivated(() => {
  if (!active.value) return
  active.value = false
  if (collapsed.value) releaseDockAnywhere(edgeDockStacks, dockId)
})

onActivated(() => {
  measureViewport()
  if (collapsed.value && dockEdge.value && !dockEntry.value) {
    reserveDock(edgeDockStacks, dockEdge.value, dockId, dockSpanPx.value, dockCenter.value,
      viewport.value.width, viewport.value.height)
  }
  active.value = true
})

onBeforeUnmount(() => {
  releaseDockAnywhere(edgeDockStacks, dockId)
  window.removeEventListener('resize', onResize)
})

defineExpose({ collapse, expand, toggle, collapsed, dockEdge })
</script>

<template>
  <div v-show="!collapsed" ref="rootEl" class="collapsible-block">
    <slot :collapse="collapse" :expand="expand" :toggle="toggle" :collapsed="collapsed" />
    <Teleport to="body">
      <button
        v-if="collapsed && active"
        type="button"
        class="collapsible-block__strip"
        :class="stripClass"
        :style="stripStyle"
        :title="`Развернуть блок «${title}»`"
        :aria-label="`Развернуть блок «${title}»`"
        :aria-expanded="false"
        @click="expand"
      >
        <Icon :name="icon" :size="14" />
        <span class="collapsible-block__strip-label">{{ title }}</span>
      </button>
    </Teleport>
  </div>
</template>

<style scoped>
.collapsible-block {
  min-width: 0;
  min-height: 0;
}

.collapsible-block__strip {
  z-index: 90;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  margin: 0;
  padding: 3px 6px;
  border: 1px solid var(--pbi-border-strong);
  background: var(--pbi-surface);
  color: var(--pbi-fg-2);
  box-shadow: var(--pbi-shadow-pop);
  font: inherit;
  font-family: var(--pbi-font-semibold);
  font-size: var(--pbi-fs-small);
  line-height: 1.15;
  cursor: pointer;
  overflow: hidden;
  transition:
    background-color 0.12s ease,
    border-color 0.12s ease,
    color 0.12s ease;
}

.collapsible-block__strip:hover,
.collapsible-block__strip:focus-visible {
  border-color: var(--pbi-accent);
  background: var(--pbi-accent-tint);
  color: var(--pbi-accent-dark);
  outline: none;
}

.collapsible-block__strip:focus-visible {
  box-shadow: var(--pbi-focus);
}

.collapsible-block__strip.is-edge-left {
  border-left: 0;
  border-radius: 0 var(--pbi-radius) var(--pbi-radius) 0;
}

.collapsible-block__strip.is-edge-right {
  border-right: 0;
  border-radius: var(--pbi-radius) 0 0 var(--pbi-radius);
}

.collapsible-block__strip.is-edge-top {
  border-top: 0;
  border-radius: 0 0 var(--pbi-radius) var(--pbi-radius);
}

.collapsible-block__strip.is-edge-bottom {
  border-bottom: 0;
  border-radius: var(--pbi-radius) var(--pbi-radius) 0 0;
}

.collapsible-block__strip.is-vertical {
  flex-direction: column;
  padding: 6px 3px;
}

.collapsible-block__strip.is-horizontal {
  flex-direction: row;
}

.collapsible-block__strip-label {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.collapsible-block__strip.is-vertical .collapsible-block__strip-label {
  writing-mode: vertical-rl;
  max-height: 100%;
}

.collapsible-block__strip.is-edge-left .collapsible-block__strip-label {
  transform: rotate(180deg);
}

.collapsible-block__strip.is-horizontal .collapsible-block__strip-label {
  max-width: 100%;
}
</style>
