import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildBimContourPropertyTree,
  formatBimContourPropertyValue,
  resolvePropertyPath,
} from '../src/components/general/bimcontour-properties.js'
import { filterPropertyTree } from '../src/components/tangl-viewer/viewer-properties.js'

const group = (node, label) => (node.children || []).find((child) => child.label === label)

test('BimContour properties: object parameters become nested groups', () => {
  const tree = buildBimContourPropertyTree({
    'Pars.Марка': 'Д-01',
    'Pars.Тип': '1',
    'Pars.Тип.Pars.Высота': '2300',
    'Pars.Тип.Pars.Профиль.Name': 'Профиль 100',
    'Pars.Тип.Pars.Профиль.Category': 'Профили',
    'Pars.Тип.Pars.Профиль.Pars.KS_Периметр': '120',
    "Pars.Тип.Pars.Профиль.Pars['Масса погонного метра']": '5.2',
    'Pars.Основа.Name': 'Уровень 1',
    'Pars.Основа.Pars.Отметка': '0',
    'Materials.0.Volume': '1.2',
    'Boundings.Top': '3000',
  })

  assert.deepEqual(tree.roots.map((node) => node.label), [
    'Параметры типа',
    'Параметры экземпляра',
    'Материалы',
    'Границы',
  ])
  assert.equal(tree.leaves, 11)
  assert.ok(tree.roots.every((node) => node.isGroup))

  const typeRoot = tree.roots[0]
  const profile = group(typeRoot, 'Профиль')
  assert.equal(profile.isGroup, true)
  assert.equal(group(profile, 'Name').value, 'Профиль 100')
  assert.equal(group(group(profile, 'Pars'), 'KS_Периметр').value, '120')
  assert.equal(group(group(profile, 'Pars'), 'Масса погонного метра').value, '5.2')
  assert.equal(group(typeRoot, 'Высота').value, '2300')

  // The literal instance parameter named "Тип" stays in the instance group; it is not swallowed
  // by the synthetic "Pars.Тип.Pars.*" type-parameter branch.
  const instanceRoot = tree.roots[1]
  assert.equal(group(instanceRoot, 'Тип').value, '1')
  const osnova = group(instanceRoot, 'Основа')
  assert.equal(osnova.isGroup, true)
  assert.equal(group(osnova, 'Name').value, 'Уровень 1')
  assert.equal(group(group(osnova, 'Pars'), 'Отметка').value, '0')

  assert.equal(group(group(tree.roots[2], 'Материал 0'), 'объём').value, '1.2')
  assert.equal(group(tree.roots[3], 'Верх (Top)').value, '3000')
})

test('BimContour properties: leaf search keeps ancestors and opens nested branches', () => {
  const tree = buildBimContourPropertyTree({
    'Pars.Тип.Pars.Профиль.Pars.KS_Периметр': '120',
    'Pars.Тип.Pars.Профиль.Pars.KS_Площадь': '240',
    'Pars.Марка': 'Д-01',
  })
  const filtered = filterPropertyTree(tree, 'ks_периметр')
  assert.equal(filtered.active, true)
  assert.equal(filtered.matches, 1)
  assert.equal(filtered.roots.length, 1)
  assert.equal(filtered.roots[0].label, 'Параметры типа')
  assert.equal(filtered.openPaths.size, 3)
})

test('BimContour properties: path classification and scalar formatting', () => {
  assert.deepEqual(resolvePropertyPath('Pars.Тип'), { root: 'instance', segments: ['Тип'] })
  assert.deepEqual(resolvePropertyPath('Pars.Тип.Pars.Профиль.Pars.KS_Периметр'), {
    root: 'type',
    segments: ['Профиль', 'Pars', 'KS_Периметр'],
  })
  assert.match(formatBimContourPropertyValue(12.5), /^12[.,]5$/)
  assert.equal(formatBimContourPropertyValue(null), '')
})

test('BimContour properties: scalar and nested group sharing a path token both survive', () => {
  const tree = buildBimContourPropertyTree({
    'Pars.Основа': 'значение',
    'Pars.Основа.Pars.Отметка': '0',
  })
  const instanceRoot = tree.roots.find((node) => node.label === 'Параметры экземпляра')
  const osnova = group(instanceRoot, 'Основа')
  assert.equal(osnova.isGroup, true)
  assert.equal(osnova.value, 'значение')
  assert.equal(group(group(osnova, 'Pars'), 'Отметка').value, '0')
  assert.equal(tree.leaves, 2)
})
