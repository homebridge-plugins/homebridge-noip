import { basicFields, definePluginUi, devicesTab, settingsTab, supportTab } from '@bwp91/plugin-ui-kit'

import logo from '../branding/Homebridge_x_No-IP.svg'
import Intro from './Intro.vue'

export default definePluginUi({
  name: 'homebridge-noip',
  logo: { src: logo, width: '60%' },
  firstConfig: { name: 'NoIP' },
  intro: Intro,
  tabs: [
    settingsTab(),
    devicesTab({
      fields: basicFields,
    }),
    supportTab(),
  ],
})
