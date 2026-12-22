import test from 'node:test'
import assert from 'node:assert/strict'

import { resolveViewerKind } from '../src/utils/viewer-kind.js'

test('viewer kind: active Tangl source always uses Tangl Viewer', () => {
  assert.equal(
    resolveViewerKind({ activeSource: 'tangl', hasNativeModels: true, hasTanglViewerModels: false }),
    'tangl',
  )
  assert.equal(
    resolveViewerKind({ activeSource: 'tangl', hasNativeModels: true, hasTanglViewerModels: true }),
    'tangl',
  )
  // Untyped/not-loaded status falls back to the default active source — Tangl.
  assert.equal(
    resolveViewerKind({ activeSource: null, hasNativeModels: true }),
    'tangl',
  )
})

test('viewer kind: BimContour Viewer only in BimContour source mode', () => {
  assert.equal(
    resolveViewerKind({ activeSource: 'bimcontour', hasNativeModels: true, hasTanglViewerModels: false }),
    'bimcontour',
  )
  assert.equal(
    resolveViewerKind({ activeSource: 'bimcontour', hasNativeModels: false, hasTanglViewerModels: false }),
    'tangl',
  )
  // Mixed report: Tangl Viewer shows the Tangl models, BimContour stays in tables.
  assert.equal(
    resolveViewerKind({ activeSource: 'bimcontour', hasNativeModels: true, hasTanglViewerModels: true }),
    'tangl',
  )
})
