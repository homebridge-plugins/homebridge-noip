import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { NoIPMatterPlatform } from './NoIPMatterPlatform.js'

const { request } = vi.hoisted(() => ({
  request: vi.fn(),
}))
vi.mock('undici', () => ({ request }))

/**
 * With Matter on, this class replaces the contact sensor and sends the updates
 * itself, so it has to explain a refusal and stop in the same way.
 */
describe('when No-IP refuses an update in matter mode', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    request.mockReset()
  })

  async function poll(reply: string) {
    request.mockResolvedValue({
      statusCode: 200,
      body: {
        text: () => Promise.resolve(reply),
      },
    })
    const host: any = Object.create(NoIPMatterPlatform.prototype)
    host.matterPollers = new Map()
    host.publicIPv4 = vi.fn().mockResolvedValue('192.168.1.100')
    host.getVersion = vi.fn().mockResolvedValue('4.2.9')
    host.debugLog = vi.fn()
    host.errorLog = vi.fn()
    const matterApi = {
      updateAccessoryState: vi.fn(),
    }

    host.startMatterPolling({ hostname: 'test.example.com', refreshRate: 1800 }, matterApi, 'uuid-1')
    await vi.advanceTimersByTimeAsync(2 * 1800 * 1000 + 1000)
    host.matterPollers.forEach((poller: any) => poller.unsubscribe())
    return {
      matterApi,
      errors: host.errorLog.mock.calls.map((call: any[]) => String(call[0])),
    }
  }

  it('explains the refusal, stops, and shows the hostname as out of sync', async () => {
    const { matterApi, errors } = await poll('badauth')
    expect(request).toHaveBeenCalledTimes(1)
    expect(errors[0]).toContain('Invalid username password combination')
    expect(errors[1]).toContain('No more updates will be sent for test.example.com')
    expect(matterApi.updateAccessoryState).toHaveBeenCalledWith('uuid-1', 'booleanState', { stateValue: false })
  })

  it('tries again after a fault at No-IP', async () => {
    const { errors } = await poll('911')
    expect(request).toHaveBeenCalledTimes(3)
    expect(errors[0]).toContain('A fatal error on our side')
  })

  it('keeps going, with no errors, after a good reply', async () => {
    const { errors } = await poll('nochg 192.168.1.100')
    expect(request).toHaveBeenCalledTimes(3)
    expect(errors).toEqual([])
  })
})

/** The sensor kept saying "up to date" when nobody could know */
describe('when No-IP cannot be reached in matter mode', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    request.mockReset()
  })

  it('shows the sensor as not reachable, until a check works again', async () => {
    const host: any = Object.create(NoIPMatterPlatform.prototype)
    host.matterPollers = new Map()
    host.publicIPv4 = vi.fn().mockResolvedValue('192.168.1.100')
    host.getVersion = vi.fn().mockResolvedValue('4.2.9')
    host.debugLog = vi.fn()
    host.errorLog = vi.fn()
    const updateAccessoryState = vi.fn()
    request.mockRejectedValue(new Error('getaddrinfo ENOTFOUND'))

    host.startMatterPolling({ hostname: 'test.example.com', refreshRate: 1800 }, { updateAccessoryState }, 'uuid-1')
    await vi.advanceTimersByTimeAsync(1800 * 1000 + 1000)
    expect(updateAccessoryState.mock.calls).toEqual([
      [
        'uuid-1',
        'bridgedDeviceBasicInformation',
        { reachable: false },
      ],
    ])
    expect(host.errorLog).toHaveBeenCalledWith('test.example.com: failed to update status, Error: getaddrinfo ENOTFOUND')

    updateAccessoryState.mockClear()
    request.mockResolvedValue({
      statusCode: 200,
      body: {
        text: async () => 'nochg 192.168.1.100',
      },
    })
    await vi.advanceTimersByTimeAsync(2 * 1800 * 1000)
    host.matterPollers.forEach((poller: any) => poller.unsubscribe())
    expect(updateAccessoryState.mock.calls).toEqual([
      [
        'uuid-1',
        'booleanState',
        { stateValue: true },
      ],
      [
        'uuid-1',
        'bridgedDeviceBasicInformation',
        { reachable: true },
      ],
      [
        'uuid-1',
        'booleanState',
        { stateValue: true },
      ],
    ])
  })
})
