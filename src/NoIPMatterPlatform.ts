/* Copyright(C) 2021-2024, donavanbecker (https://github.com/donavanbecker). All rights reserved.
 *
 * NoIPMatterPlatform.ts: @homebridge-plugins/homebridge-noip.
 */
import type { Subscription } from 'rxjs'

import type { devicesConfig } from './settings.js'

import { Buffer } from 'node:buffer'

import { interval } from 'rxjs'
import { request } from 'undici'

import { NoIPPlatform } from './platform.js'
import { noip, PLATFORM_NAME, PLUGIN_NAME } from './settings.js'
import { noipRefusal, safeTimerMs, updatesStopped } from './utils.js'

/**
 * NoIPMatterPlatform
 * Matter-aware platform that extends NoIPPlatform.  When the Homebridge Matter
 * API is available the devices are registered through it; otherwise it falls
 * back to the standard HAP accessory registration so the plugin always works.
 */
export class NoIPMatterPlatform extends NoIPPlatform {
  protected override shutdownDevices(): void {
    super.shutdownDevices()
    this.matterPollers.forEach(poller => poller.unsubscribe())
    this.matterPollers.clear()
  }

  // Track cached Matter accessories (keyed by UUID)
  public readonly matterAccessories: Map<string, any> = new Map()

  // Track the polling subscription for each Matter accessory (keyed by UUID)
  private readonly matterPollers: Map<string, Subscription> = new Map()

  /**
   * Called when Homebridge restores cached Matter accessories from disk at startup.
   */
  configureMatterAccessory(accessory: any): void {
    this.log.debug(`Loading cached Matter accessory: ${accessory.displayName}`)
    this.matterAccessories.set(accessory.UUID, accessory)
  }

  /**
   * Matter's BridgedDeviceBasicInformation.NodeLabel is constrained to 32 characters.
   * Homebridge sets the nodeLabel from the accessory displayName, so longer names make
   * the whole endpoint fail to register with "Behaviors have errors".
   */
  private clampMatterDisplayName(displayName: string): string {
    if (displayName.length <= 32) {
      return displayName
    }
    const clamped = displayName.slice(0, 32).trim()
    this.debugLog(`Display name "${displayName}" exceeds Matter's 32 character limit, using "${clamped}"`)
    return clamped
  }

  /**
   * Discovers devices and registers them.
   * Uses the Matter API when available, otherwise delegates to the HAP path
   * supplied by the parent class.
   */
  override async discoverDevices(): Promise<void> {
    const matterApi = (this.api as any)?.matter

    if (!matterApi || typeof matterApi.registerPlatformAccessories !== 'function') {
      // Matter API not available – fall back to normal HAP registration
      await this.debugLog('Matter API not available, falling back to HAP registration')
      return super.discoverDevices()
    }

    if ((this.api as any).isMatterExternalsOnly?.()) {
      // Homebridge drops our accessories without an error in this mode
      await this.infoLog('Matter is on for external accessories only on this bridge, using HomeKit instead')
      return super.discoverDevices()
    }

    const devices = await this.devicesToSetUp()
    let allPublished = devices.length > 0
    for (const device of devices) {
      await this.infoLog(`Discovered (Matter) ${device.hostname}`)
      if (await this.setUpOverMatter(device, matterApi)) {
        this.removeHapAccessories([
          this.api.hap.uuid.generate(device.hostname),
        ])
      } else {
        allPublished = false
        await this.warnLog(`Homebridge did not publish ${device.hostname} over Matter, using HomeKit instead`)
        this.setUpContactSensor(device)
      }
    }

    // Left over from a hostname which is no longer in the settings
    if (allPublished) {
      this.removeHapAccessories(this.accessories.map(accessory => accessory.UUID))
    }
  }

  /**
   * Gives whether the device is really published over Matter. Matter can be on and
   * still not work, for example when its server did not start.
   */
  private async setUpOverMatter(device: devicesConfig, matterApi: any): Promise<boolean> {
    const uuid = matterApi.uuid.generate(device.hostname)
    try {
      await this.createMatterContactSensor(device, matterApi)
      if (device.delete) {
        return true
      }
      // Homebridge accepts a registration that then fails, so read the sensor back
      for (let tries = 0; tries < 10; tries++) {
        if (tries) {
          await new Promise(resolve => setTimeout(resolve, 500))
        }
        if (await matterApi.getAccessoryState(uuid, 'booleanState')) {
          return true
        }
      }
    } catch (e: any) {
      await this.errorLog(`Failed to set up ${device.hostname} over Matter: ${e.message ?? e}`)
    }
    this.matterPollers.get(uuid)?.unsubscribe()
    this.matterPollers.delete(uuid)
    return false
  }

  /**
   * Remove HomeKit accessories which a Matter one has replaced. Not before that one
   * is published: a removed accessory loses its room and automations.
   */
  private removeHapAccessories(uuids: string[]): void {
    const replaced = this.accessories.filter(accessory => uuids.includes(accessory.UUID))
    if (replaced.length) {
      this.infoLog(`Removing ${replaced.length} cached HAP accessories as Matter mode is active`)
      this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, replaced)
      this.accessories = this.accessories.filter(accessory => !replaced.includes(accessory))
    }
  }

  /**
   * Registers a single NoIP device as a Matter contact sensor.
   * Called only when the Matter API is available; HAP fallback is handled by
   * {@link discoverDevices} when Matter support is unavailable.
   *
   * @param device - The device configuration entry.
   * @param matterApi - The Homebridge Matter API handle.
   */
  async createMatterContactSensor(device: devicesConfig, matterApi: any): Promise<void> {
    const uuid = matterApi.uuid.generate(device.hostname)
    const hostname = device.hostname.split('.')[0]

    const existingAccessory = this.matterAccessories.get(uuid)

    if (device.delete) {
      if (existingAccessory) {
        matterApi.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [existingAccessory])
        this.matterAccessories.delete(uuid)
        await this.warnLog(`Removing existing Matter accessory from cache: ${existingAccessory.displayName}`)
      } else {
        await this.debugErrorLog(`Unable to Register new Matter device: ${JSON.stringify(device.hostname)}`)
      }
      return
    }

    const displayName = this.clampMatterDisplayName(device.configDeviceName
      ? await this.validateAndCleanDisplayName(device.configDeviceName, 'configDeviceName', device.configDeviceName)
      : await this.validateAndCleanDisplayName(hostname, 'hostname', hostname)) || 'Unnamed Accessory'
    const serialNumber = device.ipv4or6 === 'ipv6'
      ? await this.publicIPv6(device)
      : await this.publicIPv4(device)
    const version = await this.getVersion()

    if (existingAccessory) {
      existingAccessory.displayName = displayName
      existingAccessory.context = existingAccessory.context || {}
      existingAccessory.context.device = device
      existingAccessory.context.serialNumber = serialNumber
      existingAccessory.context.model = 'DUC'
      existingAccessory.context.version = version
      await matterApi.updatePlatformAccessories([existingAccessory])
      await this.infoLog(`Restoring existing Matter accessory from cache: ${existingAccessory.displayName}`)
    } else {
      const accessory = {
        UUID: uuid,
        displayName,
        deviceType: matterApi.deviceTypes.ContactSensor,
        serialNumber: serialNumber || device.hostname,
        manufacturer: 'No-IP',
        model: 'DUC',
        firmwareRevision: version,
        context: {
          device,
          serialNumber,
          model: 'DUC',
          version,
        },
        clusters: {
          booleanState: {
            // Not known yet, which HomeKit mode shows in the same way
            stateValue: false,
          },
        },
      }

      this.matterAccessories.set(uuid, accessory)
      await matterApi.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory])
      await this.infoLog(`Adding new Matter accessory: ${device.hostname}`)
      await this.debugLog(`${device.hostname} uuid: ${uuid}`)
    }

    this.startMatterPolling(device, matterApi, uuid)
  }

  /**
   * Poll the No-IP update endpoint on the configured refresh rate and push the
   * hostname sync status into the Matter boolean state cluster.
   * stateValue true (contact detected) means the hostname is in sync.
   */
  private startMatterPolling(device: devicesConfig, matterApi: any, uuid: string): void {
    this.matterPollers.get(uuid)?.unsubscribe()

    const refreshRate = (device.refreshRate ?? this.platformRefreshRate ?? 1800) as number

    let reachable = true
    const showReachable = async (value: boolean): Promise<void> => {
      if (value === reachable) {
        return
      }
      try {
        await matterApi.updateAccessoryState(uuid, 'bridgedDeviceBasicInformation', { reachable: value })
        reachable = value
      } catch (e: any) {
        await this.debugLog(`Could not show ${device.hostname} as ${value ? 'reachable' : 'not reachable'}: ${e.message ?? e}`)
      }
    }

    const refresh = async (): Promise<void> => {
      try {
        const inSync = await this.checkHostnameSync(device, uuid)
        await matterApi.updateAccessoryState(uuid, 'booleanState', { stateValue: inSync })
        await showReachable(true)
      } catch (e: any) {
        await this.errorLog(`${device.hostname}: failed to update status, Error: ${e.message ?? e}`)
        await showReachable(false)
      }
    }

    refresh()
    this.matterPollers.set(uuid, interval(safeTimerMs(refreshRate * 1000)).subscribe(() => refresh()))
  }

  /**
   * Asks the No-IP update endpoint whether the hostname already points at the
   * current public IP. A 'nochg' response means the hostname is in sync,
   * mirroring the HAP contact sensor behaviour.
   */
  private async checkHostnameSync(device: devicesConfig, uuid: string): Promise<boolean> {
    const currentIP = device.ipv4or6 === 'ipv6'
      ? await this.publicIPv6(device)
      : await this.publicIPv4(device)
    const { body, statusCode } = await request(noip, {
      method: 'GET',
      headers: {
        'Authorization': `Basic ${Buffer.from(`${device.username}:${device.password}`).toString('base64')}`,
        'User-Agent': `Homebridge-NoIP/v${await this.getVersion()}`,
      },
      query: {
        hostname: device.hostname,
        myip: currentIP,
      },
    })
    const response = await body.text()
    await this.debugLog(`${device.hostname} statusCode: ${statusCode}, response: ${response}`)
    const refusal = noipRefusal(response)
    if (refusal) {
      await this.errorLog(`${device.hostname}: ${refusal.message}`)
      if (refusal.stop) {
        this.matterPollers.get(uuid)?.unsubscribe()
        await this.errorLog(updatesStopped(device.hostname))
      }
    }
    return response.includes('nochg')
  }
}
