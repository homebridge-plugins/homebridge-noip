import type { Sample } from '@bwp91/plugin-ui-kit/testing'

/** Made-up data for the tests and for `npm run ui:preview`. */
export default {
  config: {
    name: 'NoIP',
    devices: [
      {
        configDeviceName: 'Home',
        username: 'me@example.com',
        password: 'secret',
        ipv4or6: 'ipv4',
        ipProvider: 'ipify',
        logging: 'standard',
        hostname: 'home.example.com',
      },
    ],
  },
  accessories: [
    {
      UUID: '1',
      displayName: 'Home',
      context: { serialNumber: 'home.example.com', model: 'DUC', firmwareRevision: '4.2.10' },
    },
  ],
} satisfies Sample
