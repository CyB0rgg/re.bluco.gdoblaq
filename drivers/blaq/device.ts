'use strict';

import * as Konnected from '../../lib/Konnected';
import { KonnectedDevice } from '../KonnectedDevice';
import Capabilities, { RetiredCapabilities } from './Capabilities';
import * as FirmwareCheck from '../../lib/Konnected/FirmwareCheck';
import { RepeatFilter } from '../../lib/Konnected/RepeatFilter';

type FirmwareInfo = { projectName: string, projectVersion: string, esphomeVersion: string };
const FIRMWARE_CHECK_MS = 24 * 60 * 60 * 1000;

class Device extends KonnectedDevice {

  private firmware: FirmwareInfo | null = null;
  private firmwareTimer: NodeJS.Timeout | null = null;
  private readonly doorCommands = new RepeatFilter();

  /**
   * onInit is called when the device is initialized.
   */
  async onInit() {
    this.log(`${this.getName()} is initializing...`);

    await this.migrateCapabilities();

    // Transport: ESPHome native API, with the web server as fallback (see connectTransport).
    [this.api] = this.createApis();

    // Logging
    this.bindApi(() => this.api.on(Konnected.Events.Log, (message: string) => this.log(message)));
    this.bindApi(() => this.api.on(Konnected.Events.Error, (error: Error) => this.log(error?.message || 'An error occurred.')));

    // Firmware: compare what the device runs with Konnected's latest build, on every connect and once a day.
    this.bindApi(() => this.api.on(Konnected.Events.Firmware, async (info: FirmwareInfo) => {
      this.firmware = info;
      await this.checkFirmware();
    }));
    this.watchConnection();
    this.checkIdentity();
    this.firmwareTimer = this.homey.setInterval(() => { this.checkFirmware().catch(() => undefined); }, FIRMWARE_CHECK_MS);

    // Check if this is a manual device that needs connection triggering
    const deviceData = this.getData();
    if (deviceData.id.startsWith('manual_')) {
      // Trigger connection after a short delay to allow device initialization to complete
      this.homey.setTimeout(async () => {
        try {
          await this.triggerManualConnection();
          // Query sync status after manual connection is established
          this.homey.setTimeout(async () => {
            try {
              const syncStatus = await this.api.isSynced();
              await this.setCapabilityValue(Capabilities.Synced, syncStatus);
              this.log('Manual device sync status set:', { synced: syncStatus });
            } catch (error) {
              this.log('Failed to query sync status for manual device:', error);
            }
          }, 3000); // Additional delay after connection
          
        } catch (error) {
          this.log('Failed to trigger manual connection:', error);
        }
      }, 2000);
    } else {
      this.connectWithoutDiscovery();
    }

    // Garage Door
    this.registerGarageDoorSync();

    // Security Protocol
    this.registerCustomSync(Capabilities.GarageDoor.SecurityProtocol, Konnected.Events.SecurityProtocol, async (newValue: string) => {
      await this.api.setSecurityProtocol(newValue as Konnected.Models.SecurityProtocols);
    });

    // Switches
    this.registerSwitchSync(Capabilities.Light.OnOff, Konnected.Switches.Light);
    this.registerSwitchSync(Capabilities.GarageDoor.ToggleOnly, Konnected.Switches.ToggleOnly);
    this.registerSwitchSync(Capabilities.Remote.Lock, Konnected.Switches.RemoteLock);
    this.registerSwitchSync(Capabilities.Remote.Learn, Konnected.Switches.Learn);

    // Buttons
    this.registerButtonTrigger(Capabilities.Button.PlaySound, Konnected.Models.Buttons.PlaySound);
    this.registerButtonTrigger(Capabilities.Button.PreCloseWarning, Konnected.Models.Buttons.PreCloseWarning);
    this.registerButtonTrigger(Capabilities.Button.ReSync, Konnected.Models.Buttons.ReSync);
    this.registerButtonTrigger(Capabilities.Button.ResetDoorTimings, Konnected.Models.Buttons.ResetDoorTimings);
    this.registerButtonTrigger(Capabilities.Button.Restart, Konnected.Models.Buttons.Restart);

    // Measures
    this.registerMeasureListener(Capabilities.Measures.WifiSignalStrength, Konnected.Events.WifiStrength);

    // Alarms
    this.registerAlarmListener(Capabilities.Alarm.MotorRunning, Konnected.Alarms.Motor);
    this.registerAlarmListener(Capabilities.Alarm.Motion, Konnected.Alarms.MotionDetected);
    this.registerAlarmListener(Capabilities.Synced, Konnected.Alarms.Synced);
    this.registerAlarmListener(Capabilities.Alarm.Obstruction, Konnected.Alarms.ObstructionDetected);
    this.registerAlarmListener(Capabilities.Alarm.WallButton, Konnected.Alarms.WallButtonPressed);

    this.log(`${this.getName()} has been initialized.`);
  }

  /**
   * Brings devices paired with an older app version in line with the current driver manifest:
   * removes capabilities that were replaced (1.1.1: "Sync issue" alarm -> "Synced",
   * wall button contact alarm -> pressed alarm), adds missing ones, and re-applies the
   * manifest's capability options (titles, hidden UI components, maintenance actions),
   * which Homey otherwise only copies at pairing time.
   */
  private async migrateCapabilities(): Promise<void> {
    for (const capability of RetiredCapabilities) {
      if (this.hasCapability(capability)) {
        await this.removeCapability(capability).catch((error) => this.log(`Could not remove ${capability}:`, error));
      }
    }

    const manifest = this.driver.manifest as { capabilities?: string[], capabilitiesOptions?: Record<string, object> };
    for (const capability of manifest.capabilities || []) {
      if (!this.hasCapability(capability)) {
        await this.addCapability(capability).catch((error) => this.log(`Could not add ${capability}:`, error));
      }
    }

    for (const [capability, options] of Object.entries(manifest.capabilitiesOptions || {})) {
      if (this.hasCapability(capability)) {
        await this.setCapabilityOptions(capability, options).catch((error) => this.log(`Could not set options for ${capability}:`, error));
      }
    }
  }

  /**
   * Registers listeners and handlers for garage door synchronization.
   *
   * This method sets up capability listeners for the garage door's closed state and position,
   * and also listens for device updates from the API to synchronize the garage door state.
   *
   * Listeners:
   * - `Capabilities.GarageDoor.Closed`: Opens or closes the garage door based on the boolean value.
   * - `Capabilities.GarageDoor.Position`: Sets the garage door position based on the numeric value.
   *
   * Device Updates:
   * - Listens for `Konnected.Events.Door` events to update the garage door's closed state and position.
   *
   * @private
   */
  private registerGarageDoorSync() {
    // OnOff capability
    this.registerCapabilityListener(Capabilities.OnOff, async (value: boolean) => {
      if (value) {
        this.log('Use the "OnOff" capability to open the garage door');
        await this.moveDoor(1, () => this.api.openGarageDoor());
      } else {
        this.log('Use the "OnOff" capability to close the garage door');
        await this.moveDoor(0, () => this.api.closeGarageDoor());
      }
    });

    // Closed capability
    this.registerCapabilityListener(Capabilities.GarageDoor.Closed, async (value: boolean) => {
      if (!value) {
        this.log('Use the "GarageDoor.Closed" capability to open the garage door');
        await this.moveDoor(1, () => this.api.openGarageDoor());
      } else {
        this.log('Use the "GarageDoor.Closed" capability to close the garage door');
        await this.moveDoor(0, () => this.api.closeGarageDoor());
      }
    });

    // Window covering position capability
    this.registerCapabilityListener(Capabilities.GarageDoor.Position, async (value: number) => {
      this.log('Use the "GarageDoor.Position" capability to set the garage door position.', value);
      await this.moveDoor(value, () => this.api.setGarageDoorPosition(value));
    });

    // Device updates
    this.bindApi(() => this.api.on(Konnected.Events.Door, async (isClosed: boolean, position: number) => {
      await this.setCapabilityValue(Capabilities.GarageDoor.Closed, isClosed);
      await this.setCapabilityValue(Capabilities.OnOff, !isClosed);
      await this.setCapabilityValue(Capabilities.GarageDoor.Position, position);
    }));
  }


  /** Sends a door command (1 = open, 0 = closed) unless it repeats the previous one. */
  private async moveDoor(position: number, send: () => Promise<void>): Promise<void> {
    if (!await this.doorCommands.run(position, send)) {
      this.log('Ignored a repeated garage door command.', position);
    }
  }

  /** Shows installed and latest firmware in the device settings; notifies once per new version. */
  private async checkFirmware(): Promise<void> {
    const fw = this.firmware;
    if (!fw?.projectVersion) return;
    let latest: FirmwareCheck.Firmware | null = null;
    try {
      latest = FirmwareCheck.latestFor(await FirmwareCheck.fetchReleases(), fw.projectName);
    } catch (error) {
      this.log('Firmware check failed:', (error as Error)?.message);
    }
    await this.setSettings({
      firmware_installed: `${fw.projectVersion} (ESPHome ${fw.esphomeVersion || '?'})`,
      firmware_latest: latest ? latest.version : this.homey.__('firmware.notKnown'),
    }).catch((error: Error) => this.log('Could not show firmware versions:', error.message));
    if (!latest || FirmwareCheck.compareVersions(latest.version, fw.projectVersion) <= 0) return;
    if (this.getStoreValue('firmware_notified') === latest.version) return;
    await this.setStoreValue('firmware_notified', latest.version);
    this.log(`Firmware ${latest.version} available, device runs ${fw.projectVersion}`);
    await this.homey.notifications.createNotification({
      excerpt: this.homey.__('firmware.available', { name: this.getName(), latest: latest.version, installed: fw.projectVersion }),
    }).catch((error: Error) => this.log('Notification failed:', error.message));
    await this.homey.flow.getDeviceTriggerCard('firmware_update_available')
      .trigger(this, { installed: fw.projectVersion, latest: latest.version })
      .catch((error: Error) => this.log('Flow trigger failed:', error.message));
  }

  async onDeleted() {
    if (this.firmwareTimer) this.homey.clearInterval(this.firmwareTimer);
    await super.onDeleted();
  }
}

export default Device;

module.exports = Device;
