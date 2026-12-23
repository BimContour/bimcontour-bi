import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DOCK_MARGIN,
  DOCK_THICKNESS,
  dockSpan,
  dockStripStyle,
  pickNearestEdge,
  releaseDock,
  reserveDock,
} from '../src/components/common/collapsible-dock.js'

const emptyStack = () => ({ left: [], right: [], top: [], bottom: [] })

test('pickNearestEdge chooses the closest viewport border', () => {
  assert.equal(pickNearestEdge({ left: 1340, right: 1590, top: 500, bottom: 800 }, 1600, 1100), 'right')
  assert.equal(pickNearestEdge({ left: 100, right: 400, top: 20, bottom: 300 }, 1600, 1100), 'top')
  assert.equal(pickNearestEdge({ left: 300, right: 1000, top: 600, bottom: 1000 }, 1600, 1100), 'bottom')
  assert.equal(pickNearestEdge({ left: 10, right: 400, top: 600, bottom: 990 }, 1600, 1100), 'left')
})

test('dockSpan keeps the strip readable and within the viewport', () => {
  assert.equal(dockSpan('right', { height: 580, width: 260 }, 1600, 1100), 280)
  assert.equal(dockSpan('right', { height: 58, width: 260 }, 1600, 1100), 120)
  assert.equal(dockSpan('bottom', { height: 58, width: 900 }, 1600, 1100), 300)
})

test('reserveDock stacks strips on the same edge instead of overlapping them', () => {
  const stack = emptyStack()
  const first = reserveDock(stack, 'right', 'a', 260, 800, 1600, 1100)
  assert.equal(first, 670)
  const second = reserveDock(stack, 'right', 'b', 260, 800, 1600, 1100)
  assert.equal(stack.right.length, 2)
  assert.ok(second + 260 <= first || second >= first + 260, 'strips overlap')
  const third = reserveDock(stack, 'bottom', 'c', 200, 800, 1600, 1100)
  assert.equal(stack.bottom.length, 1)
  assert.ok(third >= DOCK_MARGIN)
  releaseDock(stack, 'right', 'a')
  assert.deepEqual(stack.right.map((entry) => entry.id), ['b'])
})

test('dockStripStyle pins a thin strip to the chosen edge', () => {
  const stack = emptyStack()
  reserveDock(stack, 'right', 'a', 260, 800, 1600, 1100)
  const style = dockStripStyle('right', stack.right[0], 1600, 1100)
  assert.equal(style.position, 'fixed')
  assert.equal(style.right, '0')
  assert.equal(style.width, `${DOCK_THICKNESS}px`)
  assert.equal(style.height, '260px')
  assert.equal(style.top, '670px')
})
