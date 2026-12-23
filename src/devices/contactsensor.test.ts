import type { API, Logging, PlatformAccessory } from 'homebridge'

import type { NoIPPlatform } from '../platform.js'
import type { devicesConfig } from '../settings.js'

import { Buffer } from 'node:buffer'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ContactSensor } from './contactsensor.js'

// Mock the request function
vi.mock('undici', () => ({
  request: vi.fn(),
}))

describe('contactSensor Renewal Functionality', () => {
  let contactSensor: ContactSensor
  let mockPlatform: NoIPPlatform
  let mockAccessory: PlatformAccessory
  let mockDevice: devicesConfig

  beforeEach(async () => {
    // Reset all mocks
    vi.clearAllMocks()

    // Mock platform
    mockPlatform = {
      api: {
        hap: {
          Service: {
            AccessoryInformation() {},
            ContactSensor() {},
          },
          Characteristic: {
            Manufacturer: {},
            Name: {},
            ConfiguredName: {},
            Model: {},
            SerialNumber: {},
            FirmwareRevision: {},
            HardwareRevision: {},
            SoftwareRevision: {},
            ContactSensorState: {},
          },
        },
      } as unknown as API,
      log: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        success: vi.fn(),
        debug: vi.fn(),
      } as unknown as Logging,
      config: {
        devices: [],
      },
      platformLogging: 'standard',
      platformAutoRenewal: false,
      platformRenewalInterval: 25,
      version: '4.1.2',
      publicIPv4: vi.fn().mockResolvedValue('192.168.1.100'),
      publicIPv6: vi.fn().mockResolvedValue('2001:db8::1'),
    } as unknown as NoIPPlatform

    // Mock accessory
    mockAccessory = {
      displayName: 'Test NoIP Device',
      context: {
        model: 'NoIP Contact Sensor',
        serialNumber: 'TEST123',
      },
      getService: vi.fn().mockReturnValue({
        setCharacteristic: vi.fn().mockReturnThis(),
        getCharacteristic: vi.fn().mockReturnValue({
          updateValue: vi.fn(),
        }),
        updateCharacteristic: vi.fn(),
      }),
    } as unknown as PlatformAccessory

    // Mock device config
    mockDevice = {
      hostname: 'test.example.com',
      username: 'testuser',
      password: 'testpass',
      firmware: '4.1.2',
      autoRenewal: true,
      renewalInterval: 25,
    }
  })

  it('should initialize with renewal settings enabled', () => {
    contactSensor = new ContactSensor(mockPlatform, mockAccessory, mockDevice)

    expect(contactSensor.autoRenewal).toBe(true)
    expect(contactSensor.renewalIntervalDays).toBe(25)
    expect(contactSensor.RenewalInProgress).toBe(false)
  })

  it('should initialize with renewal settings disabled', () => {
    mockDevice.autoRenewal = false
    contactSensor = new ContactSensor(mockPlatform, mockAccessory, mockDevice)

    expect(contactSensor.autoRenewal).toBe(false)
    expect(contactSensor.renewalIntervalDays).toBe(25) // Default value
    expect(contactSensor.RenewalInProgress).toBe(false)
  })

  it('should use default renewal interval when not specified', () => {
    delete mockDevice.renewalInterval
    contactSensor = new ContactSensor(mockPlatform, mockAccessory, mockDevice)

    expect(contactSensor.renewalIntervalDays).toBe(25) // Default for free accounts
  })

  it.skip('should handle renewal in progress flag correctly', async () => {
    const { request } = await import('undici')
    const mockRequest = request as any

    contactSensor = new ContactSensor(mockPlatform, mockAccessory, mockDevice)

    // Set renewal in progress before calling renewDomain
    contactSensor.RenewalInProgress = true

    await contactSensor.renewDomain()

    expect(mockRequest).not.toHaveBeenCalled()
  })

  it('should perform domain renewal successfully', async () => {
    const { request } = await import('undici')
    const mockRequest = request as any

    // Mock successful renewal response (similar to normal No-IP update response)
    mockRequest.mockResolvedValueOnce({
      statusCode: 200,
      body: {
        text: () => Promise.resolve('good'),
      },
    })

    contactSensor = new ContactSensor(mockPlatform, mockAccessory, mockDevice)

    await contactSensor.renewDomain()

    expect(mockRequest).toHaveBeenCalledWith('https://dynupdate.no-ip.com/nic/update', {
      method: 'GET',
      headers: {
        'Authorization': `Basic ${Buffer.from('testuser:testpass').toString('base64')}`,
        'User-Agent': expect.stringContaining('Homebridge-NoIP'),
      },
      query: {
        hostname: 'test.example.com',
        myip: expect.any(String),
      },
    })

    expect(contactSensor.RenewalInProgress).toBe(false)
  })

  it('should handle renewal failure gracefully', async () => {
    const { request } = await import('undici')
    const mockRequest = request as any

    // Mock failed renewal response (No-IP error response)
    mockRequest.mockResolvedValueOnce({
      statusCode: 200,
      body: {
        text: () => Promise.resolve('nohost'),
      },
    })

    contactSensor = new ContactSensor(mockPlatform, mockAccessory, mockDevice)

    await contactSensor.renewDomain()

    expect(contactSensor.RenewalInProgress).toBe(false)
  })

  it('should handle renewal network errors', async () => {
    const { request } = await import('undici')
    const mockRequest = request as any

    // Mock network error
    mockRequest.mockRejectedValueOnce(new Error('Network error'))

    contactSensor = new ContactSensor(mockPlatform, mockAccessory, mockDevice)

    await contactSensor.renewDomain()

    expect(contactSensor.RenewalInProgress).toBe(false)
  })
  /**
   * Only 'good' and 'nochg' replies reached the code that explains them, so a
   * refused update was logged as the bare code, such as "error: badauth".
   */
  describe('when No-IP refuses an update', () => {
    async function refreshWith(reply: string) {
      const { request } = await import('undici')
      ;(request as any).mockResolvedValue({
        statusCode: 200,
        body: {
          text: () => Promise.resolve(reply),
        },
      })
      contactSensor = new ContactSensor(mockPlatform, mockAccessory, mockDevice)
      // Creating the sensor starts a refresh of its own, so let that one finish
      await vi.waitFor(() => expect(contactSensor.SensorUpdateInProgress).toBe(false))
      vi.mocked(mockPlatform.log.error).mockClear()
      await contactSensor.refreshStatus()
      contactSensor.shutdown()
      return vi.mocked(mockPlatform.log.error).mock.calls.map(call => String(call[1]))
    }

    it.each([
      ['nohost', 'Hostname supplied does not exist'],
      ['badauth', 'Invalid username password combination'],
      ['badagent', 'Client disabled'],
      ['!donator', 'a feature that is not available'],
      ['abuse', 'Username is blocked due to abuse'],
      ['911', 'A fatal error on our side'],
    ])('explains a %s reply, and nothing else fails', async (reply, message) => {
      const errors = await refreshWith(`${reply}\r\n`)
      expect(errors[0]).toContain(message)
      // The only other line allowed is the one saying that updates have stopped
      expect(errors.slice(1).every(line => line.startsWith('No more updates will be sent'))).toBe(true)
    })

    it('still logs a reply it does not know', async () => {
      expect(await refreshWith('<html>down for maintenance</html>'))
        .toEqual(['error: <html>down for maintenance</html>'])
    })

    it.each([
      ['nohost', 1],
      ['badauth', 1],
      ['badagent', 1],
      ['!donator', 1],
      ['abuse', 1],
      // A fault at No-IP's end, so this one is tried again
      ['911', 3],
      ['nochg 192.168.1.100', 3],
    ])('after a %s reply, sends %i request(s) over three refreshes', async (reply, sent) => {
      const { request } = await import('undici')
      ;(request as any).mockResolvedValue({
        statusCode: 200,
        body: {
          text: () => Promise.resolve(reply),
        },
      })
      vi.useFakeTimers()
      try {
        mockDevice.refreshRate = 1800
        contactSensor = new ContactSensor(mockPlatform, mockAccessory, mockDevice)
        await vi.advanceTimersByTimeAsync(2 * 1800 * 1000 + 1000)
        expect(request).toHaveBeenCalledTimes(sent)
      } finally {
        contactSensor.shutdown()
        vi.useRealTimers()
      }
    })

    it('stops the automatic renewal as well', async () => {
      const { request } = await import('undici')
      ;(request as any).mockResolvedValue({
        statusCode: 200,
        body: {
          text: () => Promise.resolve('badauth'),
        },
      })
      vi.useFakeTimers()
      try {
        mockDevice.renewalInterval = 1
        contactSensor = new ContactSensor(mockPlatform, mockAccessory, mockDevice)
        await vi.advanceTimersByTimeAsync(3 * 24 * 60 * 60 * 1000)
        expect(request).toHaveBeenCalledTimes(1)
      } finally {
        contactSensor.shutdown()
        vi.useRealTimers()
      }
    })

    it('does not log an error for a good reply', async () => {
      expect(await refreshWith('good 192.168.1.100')).toEqual([])
    })
  })
})
