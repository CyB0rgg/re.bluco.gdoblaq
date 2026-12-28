'use strict';

import Homey from 'homey';
import { DiscoveryResult } from '../DiscoveryResult';
import * as Konnected from '../../lib/Konnected';

module.exports = class BlaqDriver extends Homey.Driver {

  /**
   * onInit is called when the driver is initialized.
   */
  async onInit() {
    this.log('Konnected GDO Blaq driver has been initialized');
  }

  async onPair(session: Homey.Driver.PairSession): Promise<void> {
    let device: { name: string, data: { id: string, address: string; port: number; isManual?: boolean; }, settings: { username: string, password: string; } };
    let discoveryMethod: 'auto' | 'manual' = 'auto';
    let manualDeviceData: { ipAddress: string, port: number, deviceName?: string } | null = null;

    // Handle discovery method selection
    session.setHandler('discovery_method_selected', async (method: 'auto' | 'manual') => {
      discoveryMethod = method;
      if (method === 'auto') {
        await session.showView('list_devices');
      } else {
        await session.showView('manual_ip_input');
      }
    });

    // Handle manual IP input
    session.setHandler('manual_ip_input', async (data: { ipAddress: string, port: number, deviceName?: string }) => {
      manualDeviceData = data;
      
      // Create device object for manual entry - always create it first
      device = {
        name: data.deviceName || `blaQ Device (${data.ipAddress})`,
        data: {
          id: `manual_${data.ipAddress.replace(/\./g, '_')}_${data.port}`,
          address: data.ipAddress,
          port: data.port,
        },
        settings: {
          username: '',
          password: '',
        },
      };
      
      // Always go to loading view for consistent authentication flow
      await session.showView('loading');
    });

    // Handle back navigation from manual IP input
    session.setHandler('back_to_discovery_method', async () => {
      await session.showView('discovery_method');
    });

    session.setHandler('list_devices', async () => this.onPairListDevices());

    session.setHandler('showView', async (view) => {
      if (view === 'loading') {
        if (await Konnected.NativeApi.acceptsPlaintext(device.data.address)) {
          await session.showView('add_device');
          return;
        }
        const result = await Konnected.Api.verifyConnection(device.data.address, device.data.port);
        if (result === Konnected.Models.ApiVerificationResponses.Success) {
          await session.showView('add_device');
        } else {
          await session.showView('login_credentials');
        }
      }
    });

    session.setHandler('list_devices_selection', async (data) => {
      device = data[0];
    });

    session.setHandler('add_device', async () => {
      // For manual devices, mark them for post-creation connection
      if (device.data.id.startsWith('manual_')) {
        device.data.isManual = true;
      }
      return device;
    });

    session.setHandler('login', async (data) => {
      device.settings.username = data.username;
      device.settings.password = data.password;

      const result = await Konnected.Api.verifyConnection(device.data.address, device.data.port, data.username, data.password).catch(this.error);

      return (result === Konnected.Models.ApiVerificationResponses.Success);
    });
  }

  /**
   * onPairListDevices is called when a user is adding a device and the 'list_devices' view is called.
   * This should return an array with the data of devices that are available for pairing.
   */
  async onPairListDevices() {
    const discoveryStrategy = this.getDiscoveryStrategy();
    const discoveryResults = discoveryStrategy.getDiscoveryResults();

    const devices = Object.values(discoveryResults).map((discoveryResult) => {
      const device = discoveryResult as DiscoveryResult;
      return {
        name: device.txt.friendly_name,
        data: {
          id: device.id,
          address: device.address,
          port: Number(device.port) || 80, // announced as 0 when the web server is off
        },
        settings: {
          username: '',
          password: '',
        },
      };
    });

    return devices;
  }

};
