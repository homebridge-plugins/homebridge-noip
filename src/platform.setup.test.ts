import type { API, Logging } from 'homebridge'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { NoIPMatterPlatform } from './NoIPMatterPlatform.js'
import { NoIPPlatform } from './platform.js'

vi.mock('undici', () => ({
  request: vi.fn(async () => ({
    statusCode: 200,
    body: {
      json: async () => ({ ip: '192.0.2.1' }),
      text: async () => 'nochg 192.0.2.1',
    },
  })),
}))

const sensors = vi.hoisted(() => [] as string[])
vi.mock('./devices/contactsensor.js', () => ({
  ContactSensor: class {
    constructor(_platform: any, accessory: any) {
      sensors.push(accessory.displayName)
    }

    shutdown() {}
  },
}))

function host(hostname: string | undefined, more = {}) {
  return {
    hostname,
    username: 'me@example.com',
    password: 'p',
    ...more,
  }
}

function start(Platform: any, devices: any, matter?: any, more: any = {}) {
  const log = {
    info: vi.fn(),
    success: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }
  const events: Record<string, () => Promise<void>> = {}
  const generate = (id: string) => {
    if (typeof id !== 'string') {
      throw new TypeError('The "data" argument must be of type string')
    }
    return `uuid-${id}`
  }
  const api = {
    hap: {
      uuid: { generate },
    },
    platformAccessory: class {
      context = {}
      constructor(public displayName: string, public UUID: string) {}
    },
    on: (name: string, handler: () => Promise<void>) => {
      events[name] = handler
    },
    registerPlatformAccessories: vi.fn(),
    updatePlatformAccessories: vi.fn(),
    unregisterPlatformAccessories: vi.fn(),
    matter,
    ...more,
  }
  const platform = new Platform(log as unknown as Logging, {
    platform: 'NoIP',
    name: 'NoIP',
    devices,
    options: {},
  }, api as unknown as API)
  return {
    api,
    platform,
    errors: () => log.error.mock.calls.map(([line]) => String(line)),
    launch: async () => {
      await events.didFinishLaunching()
      await new Promise(resolve => setTimeout(resolve, 5))
      events.shutdown()
    },
  }
}

function makeMatter() {
  const published = new Set<string>()
  return {
    uuid: {
      generate: (id: string) => `matter-${id}`,
    },
    deviceTypes: { ContactSensor: 'ContactSensor' },
    registerPlatformAccessories: vi.fn(async (_plugin: string, _platform: string, accessories: any[]) => accessories.forEach(a => published.add(a.UUID))),
    updatePlatformAccessories: vi.fn(async (accessories: any[]) => accessories.forEach(a => published.add(a.UUID))),
    unregisterPlatformAccessories: vi.fn(),
    updateAccessoryState: vi.fn(async () => {}),
    getAccessoryState: vi.fn(async (uuid: string) => published.has(uuid)
      ? { stateValue: true }
      : undefined),
  }
}

beforeEach(() => {
  sensors.length = 0
})

/** One rejected promise that nobody handles ends homebridge, with all other plugins */
describe('a device that cannot be set up', () => {
  it.each([undefined, '', '  ', 12])('skips a device with hostname %s, and sets up the others', async (hostname: any) => {
    const { launch, errors } = start(NoIPPlatform, [
      host(hostname),
      host('home.example.com'),
    ])
    await launch()

    expect(sensors).toEqual(['home'])
    expect(errors()).toContain('Skipping 1 device(s) without a hostname. Add the hostname in the plugin settings.')
  })

  it('says which device failed, and sets up the others', async () => {
    const { api, launch, errors } = start(NoIPPlatform, [
      host('bad.example.com'),
      host('home.example.com'),
    ])
    api.registerPlatformAccessories.mockImplementationOnce(() => {
      throw new Error('already bridged')
    })
    await launch()

    expect(sensors).toEqual(['bad', 'home'])
    expect(errors()).toEqual(['Failed to set up bad.example.com: already bridged'])
  })

  it('sets up the others over matter as well', async () => {
    const matter = makeMatter()
    const { launch, errors } = start(NoIPMatterPlatform, [
      host(undefined),
      host('home.example.com'),
    ], matter)
    await launch()

    expect(matter.registerPlatformAccessories).toHaveBeenCalledTimes(1)
    expect(errors()).toContain('Skipping 1 device(s) without a hostname. Add the hostname in the plugin settings.')
  })

  it.each([undefined, {}])('says that there is no device when devices is %s', async (devices: any) => {
    const { launch, errors } = start(NoIPPlatform, devices)
    await launch()
    expect(errors()).toContain('discoverDevices, No Device Config')
  })
})

it('names the sensor after the name in the settings', async () => {
  const { launch } = start(NoIPPlatform, [
    host('home.example.com', { configDeviceName: 'My Address' }),
  ])
  await launch()
  expect(sensors).toEqual(['My Address'])
})

/** A sensor removed from homekit loses its room and automations */
describe('with matter on', () => {
  const cached = (hostname: string) => ({ UUID: `uuid-${hostname}`, displayName: hostname, context: {} })
  const removed = (api: any) => api.unregisterPlatformAccessories.mock.calls.flatMap(([, , list]: any[]) => list.map((a: any) => a.UUID))

  async function run(prepare: (matter: any) => void, more?: any) {
    const matter = makeMatter()
    prepare(matter)
    const started = start(NoIPMatterPlatform, [
      host('home.example.com'),
    ], matter, more)
    await started.platform.configureAccessory(cached('home.example.com'))
    await started.platform.configureAccessory(cached('old.example.com'))
    vi.useFakeTimers()
    const launched = started.launch()
    await vi.advanceTimersByTimeAsync(10000)
    vi.useRealTimers()
    await launched
    return { ...started, matter }
  }

  it('removes the homekit sensors once the matter one is published', async () => {
    const { api, matter } = await run(() => {})
    expect(removed(api)).toEqual(['uuid-home.example.com', 'uuid-old.example.com'])
    // open means "not known to be up to date"
    expect(matter.registerPlatformAccessories.mock.calls[0][2][0].clusters.booleanState.stateValue).toBe(false)
    expect(sensors).toEqual([])
  })

  it.each([
    [
      'homebridge refuses the sensor',
      (matter: any) => matter.registerPlatformAccessories.mockRejectedValue(new Error('Matter server not started')),
    ],
    [
      'the sensor is never published',
      (matter: any) => matter.getAccessoryState.mockResolvedValue(undefined),
    ],
  ])('keeps the homekit sensors, and keeps them working, when %s', async (_name, prepare) => {
    const { api, platform } = await run(prepare)
    expect(removed(api)).toEqual([])
    expect(sensors).toEqual(['home'])
    expect(platform.matterPollers.size).toBe(0)
  })

  it('uses homekit when matter is only for external accessories', async () => {
    const { api, matter } = await run(() => {}, {
      isMatterExternalsOnly: () => true,
    })
    expect(matter.registerPlatformAccessories).not.toHaveBeenCalled()
    expect(removed(api)).toEqual([])
    expect(sensors).toEqual(['home'])
  })
})
