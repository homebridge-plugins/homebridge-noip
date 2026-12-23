/* Copyright(C) 2021-2024, donavanbecker (https://github.com/donavanbecker). All rights reserved.
 *
 * utils.ts: @homebridge-plugins/homebridge-noip.
 */
import type { PlatformConfig } from 'homebridge'

/**
 * The largest delay a Node timer can hold, because it is stored in a signed
 * 32-bit integer. Roughly 24.85 days.
 */
export const MAX_TIMER_MS = 2147483647

/**
 * Keep a computed delay inside the range a Node timer can represent.
 *
 * Going over the limit does not throw. Node prints a TimeoutOverflowWarning and
 * quietly sets the delay to 1 ms, so a timer meant to fire in weeks fires a
 * thousand times a second instead. The renewal timer hit this with its own
 * default: 25 days is 2,160,000,000 ms, just past the limit, so auto-renewal
 * hammered the No-IP endpoint rather than running once a month.
 *
 * Clamping means a delay longer than 24.85 days simply fires at 24.85 days,
 * which for every setting here is early rather than wrong.
 */
export function safeTimerMs(ms: number): number {
  if (!Number.isFinite(ms) || ms <= 0) {
    return 1
  }
  return Math.min(Math.floor(ms), MAX_TIMER_MS)
}

/**
 * What No-IP means by each refusal. `stop` marks the ones that will not change
 * until the owner fixes something: No-IP asks clients to stop sending updates
 * after those, and blocks accounts that carry on.
 */
const noipRefusals: Record<string, { message: string, stop: boolean }> = {
  'nohost': {
    message: 'Hostname supplied does not exist under specified account, client exit and require user to enter new login credentials before performing an additional request.',
    stop: true,
  },
  'badauth': {
    message: 'Invalid username password combination.',
    stop: true,
  },
  'badagent': {
    message: 'Client disabled. Client should exit and not perform any more updates without user intervention.',
    stop: true,
  },
  '!donator': {
    message: 'An update request was sent, including a feature that is not available to that particular user such as offline options.',
    stop: true,
  },
  'abuse': {
    message: 'Username is blocked due to abuse. Either for not following our update specifications or disabled due to violation of the No-IP terms of service. Our terms of service can be viewed [here](https://www.noip.com/legal/tos). Client should stop sending updates.',
    stop: true,
  },
  '911': {
    message: 'A fatal error on our side such as a database outage. Retry the update no sooner than 30 minutes.',
    stop: false,
  },
}

/** Explains a reply from No-IP, or returns undefined if it is not a refusal. */
export function noipRefusal(reply: string): { message: string, stop: boolean } | undefined {
  return noipRefusals[reply.trim().split(/\s/)[0]]
}

export function updatesStopped(hostname: string): string {
  return `No more updates will be sent for ${hostname} until Homebridge is restarted.`
}

/**
 * Factory function that returns a proxy constructor which selects between the
 * HAP and Matter platform implementations based on the plugin config and
 * whether the Homebridge Matter API is available.
 *
 * @param HAPPlatform  - The standard HAP platform class.
 * @param MatterPlatform - The Matter platform class.
 * @returns A constructor that instantiates the correct platform.
 */
export function createPlatformProxy(HAPPlatform: any, MatterPlatform: any): any {
  return class NoIPPlatformProxy {
    /** The instantiated platform implementation (HAP or Matter) */
    private impl: any

    constructor(log: any, config: PlatformConfig, api: any) {
      const preferMatter = (config?.options as any)?.preferMatter ?? true
      const enableMatter = (config?.options as any)?.enableMatter ?? true
      const matterAvailable = !!(api?.isMatterAvailable?.() && api?.isMatterEnabled?.())

      if (enableMatter && preferMatter && MatterPlatform && matterAvailable) {
        this.impl = new MatterPlatform(log, config, api)
        return this.impl
      }

      // Fallback to HAP
      this.impl = new HAPPlatform(log, config, api)
      return this.impl
    }
  }
}
