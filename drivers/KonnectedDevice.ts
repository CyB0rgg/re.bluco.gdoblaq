'use strict';

import Homey from 'homey';
import * as Konnected from '../lib/Konnected';
import { KonnectedApp } from '../app';

/** Device events that carry a value (all but the connection events). */
type ValueEvents = Exclude<Konnected.Events, Konnected.Events.Connected | Konnected.Events.Disconnected>;

export class KonnectedDevice extends Homey.Device {

  app: KonnectedApp = this.homey.app as KonnectedApp;
  api: Konnected.Api = new Konnected.Api();

  /**
   * Every `this.api.on(...)` registration, kept so it can be re-applied when the transport
   * changes (web server <-> ESPHome native API) without re-registering capability listeners,
   * which call `this.api` at invocation time and so follow the switch automatically.
   */
  private readonly apiBindings: Array<() => void> = [];

  protected bindApi(binding: () => void): void {
    this.apiBindings.push(binding);
    binding();
  }

  private reconnectTimer: NodeJS.Timeout | null = null;
  private lostTimer: NodeJS.Timeout | null = null;
  private startTimer: NodeJS.Timeout | null = null;
  private preferredTimer: NodeJS.Timeout | null = null;
  private attempt: { target: string, done: Promise<void> } | null = null;
  private deleted = false;

  /**
   * Transports to try, in order. With an API encryption key only the native API is used: a wrong key must
   * show as an error instead of quietly falling back. Without a key the native API comes first, because
   * Konnected's firmware restarts every 15 minutes when no native API client is connected; the web server
   * is the fallback for devices whose native API needs a key we do not have.
   */
  protected createApis(): Konnected.Api[] {
    const key = String(this.getSetting('api_encryption_key') || '').trim();
    return key ? [new Konnected.NativeApi(key)] : [new Konnected.NativeApi(''), new Konnected.Api()];
  }

  /** Makes `next` the current transport and re-applies the event bindings to it. */
  private useApi(next: Konnected.Api): void {
    this.api.disconnect();
    this.api.removeAllListeners();
    this.api.on(Konnected.Events.Error, () => undefined); // a late error of the old transport must not end the app
    this.api = next;
    for (const binding of this.apiBindings) {
      binding();
    }
  }

  /**
   * Connects over the first transport that answers, one attempt at a time. A device that restarts is discovered
   * several times in a row; overlapping attempts would replace each other's transport and end on the fallback.
   */
  protected async connectTransport(details: { ipAddress: string, port: number }): Promise<void> {
    const options = {
      ...details,
      username: this.getSetting('username') || '',
      password: this.getSetting('password') || '',
    };
    const target = JSON.stringify([options, this.getSetting('api_encryption_key') || '']);
    if (this.attempt?.target === target) {
      await this.attempt.done;
      return;
    }

    const previous = this.attempt?.done;
    const attempt = {
      target,
      done: (async () => {
        await previous?.catch(() => undefined);
        await this.tryTransports(options);
      })(),
    };
    this.attempt = attempt;
    try {
      await attempt.done;
    } finally {
      if (this.attempt === attempt) this.attempt = null;
    }
  }

  private async tryTransports(options: { ipAddress: string, port: number, username: string, password: string }): Promise<void> {
    if (this.deleted) return;
    if (this.preferredTimer) this.homey.clearTimeout(this.preferredTimer);
    this.preferredTimer = null;
    let lastError: Error = new Error('No connection');
    for (const [index, api] of this.createApis().entries()) {
      this.useApi(api);
      try {
        await api.connect(options);
        if (index > 0) this.schedulePreferredTransport(options);
        return;
      } catch (error) {
        lastError = error as Error;
        this.log(`${api instanceof Konnected.NativeApi ? 'Native API' : 'Web server'} not used:`, lastError?.message);
        api.disconnect();
      }
    }
    throw lastError;
  }

  /**
   * On the fallback, tries the preferred transport again every few minutes: Konnected's firmware restarts
   * after 15 minutes without a native API client. The fallback stays in use until the other one answers.
   */
  private schedulePreferredTransport(options: { ipAddress: string, port: number, username: string, password: string }): void {
    const fallback = this.api;
    this.preferredTimer = this.homey.setTimeout(async () => {
      this.preferredTimer = null;
      const [probe] = this.createApis();
      probe.on(Konnected.Events.Error, () => undefined);
      try {
        await probe.connect(options);
      } catch (error) {
        probe.disconnect();
        this.log('Staying on the fallback connection:', (error as Error)?.message);
        // Also while the device is away: the fallback reconnects by itself and would otherwise stay in use.
        if (this.api === fallback && !this.preferredTimer && !this.attempt) this.schedulePreferredTransport(options);
        return;
      }
      probe.disconnect();
      await this.reconnect().catch(async (error: Error) => {
        this.log('Lost the device while changing connection:', error?.message);
        this.scheduleReconnect();
        await this.setUnavailable(this.reason(error)).catch(this.error);
      });
    }, 5 * 60 * 1000);
  }

  /** Reconnects with the current settings, at the address used last. */
  protected async reconnect(): Promise<void> {
    const data = this.getData();
    await this.connectTransport({ ipAddress: this.api.ipAddress || data.address, port: data.port || 80 });
    await this.setAvailable();
  }

  /** What the user reads when a connection fails; the technical message goes to the log. */
  private reason(error: unknown): string {
    if (error instanceof Konnected.Errors.UnauthorizedError) return this.app.locale.UNAUTHORISED;
    return this.homey.__('device.unreachable');
  }

  /** Tries again in a minute, for as long as the device cannot be reached. */
  protected scheduleReconnect(): void {
    if (this.reconnectTimer || this.deleted) return;
    this.reconnectTimer = this.homey.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.api.connected) return;
      this.reconnect().catch((error: Error) => {
        this.log('Still not connected:', error?.message);
        this.scheduleReconnect();
      });
    }, 60 * 1000);
  }

  /**
   * Connects to the address known from pairing when discovery has not found the device soon after the app
   * started. Homey can take many minutes to report a device again after an app update or a reboot.
   */
  protected connectWithoutDiscovery(delayMs: number = 10 * 1000): void {
    if (!this.getData().address) return;
    this.startTimer = this.homey.setTimeout(() => {
      this.startTimer = null;
      if (this.api.connected || this.attempt) return; // discovery is ahead, maybe at a newer address
      this.reconnect().catch(async (error: Error) => {
        this.log('Not reachable at the known address:', error?.message);
        this.scheduleReconnect();
        await this.setUnavailable(this.reason(error)).catch(this.error);
      });
    }, delayMs);
  }

  /**
   * Lets go of the connection when another device answers at our address (two openers whose addresses were
   * swapped), so that a tile never moves the wrong door. Devices added by address have no MAC to compare.
   */
  protected checkIdentity(): void {
    const plain = (id: unknown) => String(id).replace(/[^0-9a-f]/gi, '').toLowerCase();
    const { id } = this.getData();
    if (!/^([0-9a-f]{2}[:-]?){5}[0-9a-f]{2}$/i.test(String(id))) return;
    this.bindApi(() => this.api.on(Konnected.Events.DeviceId, async (answered: string) => {
      if (plain(answered).length !== 12 || plain(answered) === plain(id)) return;
      this.log('Another device answers at this address:', answered);
      this.api.disconnect();
      this.scheduleReconnect();
      await this.setUnavailable(this.homey.__('device.unreachable')).catch(this.error);
    }));
  }

  /** Marks the device unavailable when its connection stays away for a minute, instead of showing an old state. */
  protected watchConnection(): void {
    this.bindApi(() => this.api.on(Konnected.Events.Disconnected, () => {
      if (this.lostTimer) return;
      this.lostTimer = this.homey.setTimeout(() => {
        this.lostTimer = null;
        if (this.api.connected) return;
        this.setUnavailable(this.homey.__('device.unreachable')).catch(this.error);
      }, 60 * 1000);
    }));
    this.bindApi(() => this.api.on(Konnected.Events.Connected, () => {
      if (this.lostTimer) this.homey.clearTimeout(this.lostTimer);
      this.lostTimer = null;
      this.setAvailable().catch(this.error);
    }));
  }

  /**
   * Registers synchronization for a switch capability between Homey and the device.
   *
   * This method sets up listeners to synchronize the state of a switch capability
   * between Homey and the physical device. It listens for changes in Homey and updates
   * the device state accordingly, and vice versa.
   *
   * @param capability - The capability to be synchronized (e.g., 'onoff').
   * @param sw - The switch object representing the physical switch on the device.
   *
   * @returns void
   */
  protected registerSwitchSync(capability: string, sw: Konnected.Switches): void {
    if (!this.hasCapability(capability)) {
      return;
    }

    // Listen for changes in Homey
    this.registerCapabilityListener(capability, async (value: boolean) => {
      await this.api.setSwitchState(sw, value);
    });

    // Listen for changes from device
    this.bindApi(() => this.api.on(sw, async (value: boolean) => {
      await this.setCapabilityValue(capability, value);
    }));
  }

  /**
   * Registers a custom synchronization for a specific capability.
   *
   * @template T - The type of the value to be synchronized. Can be a string, number, boolean, or object.
   * @param {string} capability - The capability to be synchronized.
   * @param {Konnected.Events} event - The event to listen for synchronization.
   * @param {(newValue: T) => void | Promise<void>} listener - The listener function to handle the new value.
   * @returns {void}
   */
  protected registerCustomSync<T extends string | number | boolean | object>(capability: string, event: ValueEvents, listener: (newValue: T) => void | Promise<void>): void {
    if (!this.hasCapability(capability)) {
      return;
    }

    this.bindApi(() => this.api.on(event, async (value: string | number | boolean | object) => {
      await this.setCapabilityValue(capability, value);
    }));

    this.registerCapabilityListener(capability, listener);
  }

  /**
   * Registers a button trigger for a specific capability.
   *
   * @param capability - The capability to check for and register the listener.
   * @param button - The button to be pressed when the capability is triggered.
   */
  protected registerButtonTrigger(capability: string, button: Konnected.Buttons): void {
    if (!this.hasCapability(capability)) {
      return;
    }

    this.registerCapabilityListener(capability, async () => {
      await this.api.pressButton(button);
    });
  }

  /**
   * Registers an alarm listener for a specific capability and event.
   *
   * @param capability - The capability to set the value for.
   * @param alarm - The event to listen for from the Konnected API.
   * @param invert - Optional. If true, the value will be inverted before setting the capability. Defaults to false.
   */
  protected registerAlarmListener(capability: string, alarm: Konnected.Alarms, invert: boolean = false): void {
    if (!this.hasCapability(capability)) {
      return;
    }

    this.bindApi(() => this.api.on(alarm, async (value: boolean) => {
      await this.setCapabilityValue(capability, invert ? !value : value);
    }));
  }

  /**
   * Registers a listener for a specific capability measurement event.
   *
   * @param capability - The capability to listen for.
   * @param event - The event to listen for, which triggers when the capability value changes.
   *
   * @remarks
   * This method checks if the device has the specified capability before registering the event listener.
   * When the event is triggered, the capability value is updated asynchronously.
   */
  protected registerMeasureListener(capability: string, event: ValueEvents): void {
    if (!this.hasCapability(capability)) {
      return;
    }

    this.bindApi(() => this.api.on(event, async (value: number | string | boolean | object) => {
      await this.setCapabilityValue(capability, value);
    }));
  }

  /**
   * onSettings is called when the user updates the device's settings.
   * @param {object} event the onSettings event data
   * @param {object} event.oldSettings The old settings object
   * @param {object} event.newSettings The new settings object
   * @param {string[]} event.changedKeys An array of keys changed since the previous version
   * @returns {Promise<string|void>} return a custom message that will be displayed
   */
  async onSettings({
    changedKeys,
  }: {
    oldSettings: { [key: string]: boolean | string | number | undefined | null };
    newSettings: { [key: string]: boolean | string | number | undefined | null };
    changedKeys: string[];
  }): Promise<string | void> {
    if (!['api_encryption_key', 'username', 'password'].some((key) => changedKeys.includes(key))) {
      return;
    }
    await this.setUnavailable(this.app.locale.DEVICE.SETTINGS_UPDATED);
    // Settings are stored after onSettings resolves, so reconnect once they are saved.
    this.homey.setTimeout(() => {
      this.reconnect().catch(async (error: Error) => {
        this.log('Reconnect with the new settings failed:', error?.message);
        await this.setUnavailable(this.reason(error));
        this.scheduleReconnect();
      });
    }, 500);
  }

  /**
   * onDeleted is called when the user deleted the device.
   */
  async onDeleted() {
    this.deleted = true;
    if (this.startTimer) this.homey.clearTimeout(this.startTimer);
    if (this.preferredTimer) this.homey.clearTimeout(this.preferredTimer);
    if (this.reconnectTimer) this.homey.clearTimeout(this.reconnectTimer);
    if (this.lostTimer) this.homey.clearTimeout(this.lostTimer);
    if (this.api) {
      this.api.disconnect();
    }
  }

  async onDiscoveryAvailable(discoveryResult: Homey.DiscoveryResult): Promise<void> {
    const { address } = discoveryResult as unknown as { address: string };
    if (this.api.connected && this.api.ipAddress === address) return; // the known address was right
    await this.setUnavailable(this.app.locale.DEVICE.FOUND);
    await this.connect(discoveryResult);
  }

  async onDiscoveryAddressChanged(discoveryResult: Homey.DiscoveryResult): Promise<void> {
    await this.setUnavailable(this.app.locale.DEVICE.ADDRESS_CHANGED);
    await this.connect(discoveryResult);
  }

  async onDiscoveryLastSeenChanged(discoveryResult: Homey.DiscoveryResult): Promise<void> {
    if (this.api.connected) return; // seen again while connected: nothing to do
    await this.setUnavailable(this.app.locale.DEVICE.LAST_SEEN_CHANGED);
    await this.connect(discoveryResult);
  }

  async connect(discoveryResult?: Homey.DiscoveryResult): Promise<void> {
    let details: { address: string, port: number, id: string };
    
    if (discoveryResult) {
      // Discovery-based connection
      if (discoveryResult.id !== this.getData().id) {
        this.log('Discovery result does not match device id, ignoring.');
        return;
      }
      details = discoveryResult as unknown as { address: string, port: number, id: string };
    } else {
      // Manual connection using stored device data
      const deviceData = this.getData();
      details = {
        address: deviceData.address,
        port: deviceData.port,
        id: deviceData.id
      };
    }

    this.log('Connecting:', { ipAddress: details.address, port: details.port, id: details.id });

    await this.connectTransport({ ipAddress: details.address, port: Number(details.port) || 80 }).catch(async (error) => {
      this.scheduleReconnect();
      await this.setUnavailable(this.reason(error));
      throw error;
    });

    this.log('Connected:', { ipAddress: details.address, port: details.port, id: details.id });
    
    await this.setAvailable();
  }

  /**
   * Connect to manually configured device on initialization
   */
  async connectManual(): Promise<void> {
    await this.connect();
  }

  /**
   * Trigger manual device connection by simulating discovery
   */
  async triggerManualConnection(): Promise<void> {
    const deviceData = this.getData();
    if (deviceData.id.startsWith('manual_')) {
      this.log('Triggering manual device connection...');
      // Simulate discovery result for manual device
      const mockDiscoveryResult = {
        id: deviceData.id,
        address: deviceData.address,
        port: deviceData.port,
        lastSeen: new Date(),
        host: deviceData.address,
        name: `manual_${deviceData.address}`,
        fullname: `manual_${deviceData.address}._tcp.local`,
        txt: {
          friendly_name: this.getName(),
          mac: deviceData.id.replace('manual_', ''),
          platform: 'manual',
          project_name: 'konnected.garage-door-gdov2-q',
        }
      };
      
      try {
        await this.connect(mockDiscoveryResult as any);
      } catch (error) {
        this.log('Manual device connection failed:', error);
      }
    }
  }

}

export default KonnectedDevice;
