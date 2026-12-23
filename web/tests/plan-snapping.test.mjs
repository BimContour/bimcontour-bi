import test from 'node:test'
import assert from 'node:assert/strict'
import { collectPlanCorners, findNearestCorner, pathCorners, pathSubpaths } from '../src/components/semantic/planSnap.js'
import { PLAN_ZOOM_LEVELS } from '../src/components/semantic/planUtils.js'

test('plan zoom levels grow from fit to 1200%', () => {
  assert.equal(PLAN_ZOOM_LEVELS[0], 1)
  assert.equal(PLAN_ZOOM_LEVELS.at(-1), 12)
  for (let index = 1; index < PLAN_ZOOM_LEVELS.length; index++) {
    assert.ok(PLAN_ZOOM_LEVELS[index] > PLAN_ZOOM_LEVELS[index - 1])
  }
  assert.ok(PLAN_ZOOM_LEVELS.includes(6))
  assert.ok(PLAN_ZOOM_LEVELS.includes(7))
})

test('pathCorners keeps actual corners and skips collinear vertices', () => {
  assert.deepEqual(pathCorners('M0,0 L50,0 L100,0 L100,100 L0,100 Z'), [
    [0, 0], [100, 0], [100, 100], [0, 100],
  ])
})

test('pathCorners supports open contours, relative commands and several subpaths', () => {
  assert.deepEqual(pathCorners('M0,0 L50,0 L100,0 L100,100'), [[0, 0], [100, 0], [100, 100]])
  assert.deepEqual(pathCorners('m0,0 l100,0 l0,100 z'), [[0, 0], [100, 0], [100, 100]])
  assert.equal(pathCorners('M0,0 L100,0 L100,100 L0,100 Z M200,0 L250,0 L250,50 L200,50 Z').length, 8)
  assert.deepEqual(pathSubpaths('M0,0 L100,0 L100,100 Z').map((item) => item.closed), [true])
})

test('collectPlanCorners merges shared vertices of adjacent contours', () => {
  const corners = collectPlanCorners([
    { path: 'M0,0 L100,0 L100,100 L0,100 Z' },
    { path: 'M100,0 L200,0 L200,100 L100,100 Z' },
  ])
  assert.equal(corners.length, 6)
  assert.ok(corners.some((point) => point.x === 100 && point.y === 0))
})

test('findNearestCorner snaps within the screen-pixel radius only', () => {
  const matrix = { a: 2, b: 0, c: 0, d: 2, e: 10, f: 20 }
  const corners = [{ x: 0, y: 0 }, { x: 100, y: 100 }]
  // Corner (0, 0) is at screen (10, 20): the click is 4 px away with a 12 px radius.
  assert.deepEqual(findNearestCorner(corners, 14, 23, matrix, 12), { x: 0, y: 0 })
  assert.equal(findNearestCorner(corners, 30, 30, matrix, 12), null)
  assert.equal(findNearestCorner(corners, 14, 23, matrix, 0), null)
})
