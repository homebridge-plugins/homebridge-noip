import { openPage } from '@bwp91/plugin-ui-kit/testing'
import { expect, it } from 'vitest'

import ui from './main.js'
import sample from './sample.js'

it('keeps all settings as they were when a user looks around and saves', async () => {
  const { click, host } = await openPage(ui, sample, 'NoIP')
  await click('My Devices')
  await click('Support')
  await click('Settings')
  expect(host.save()).toEqual([
    { platform: 'NoIP', ...sample.config },
  ])
})

it('shows the details of a hostname', async () => {
  const { click, text } = await openPage(ui, sample, 'NoIP')
  await click('My Devices')
  expect(text()).toContain('Serial Numberhome.example.com')
  expect(text()).toContain('ModelDUC')
  expect(text()).toContain('Firmware Version4.2.10')
})

it('helps a new user, and gives them the first settings', async () => {
  const { click, host, text } = await openPage(ui, {}, 'NoIP')
  expect(text()).toContain('create your own No-IP hostname')
  await click('Continue →')
  expect(host.isFormShown).toBe(true)
  expect(host.save()).toEqual([
    { platform: 'NoIP', name: 'NoIP' },
  ])
})
