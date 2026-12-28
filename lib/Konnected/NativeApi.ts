'use strict';

/* eslint-disable @typescript-eslint/no-explicit-any */
import { Client } from '@2colors/esphome-native-api';
import { Api } from './Api';
import { objectIdFromName } from './EntityIds';
import { ApiEvents } from './Models/ApiEvents';
import { Buttons } from './Models/Buttons';
import { SecurityProtocols } from './Models/SecurityProtocols';
import { Switches } from './Models/Switches';

export const NATIVE_API_PORT = 6053;

/** Long enough for a busy device on weak Wi-Fi, short enough to fall back to the web server during pairing. */
const CONNECT_TIMEOUT_MS = 12000;

/** ESPHome native API entity type -> web server domain. */
const DOMAINS: Record<string, string> = {
  BinarySensor: 'binary_sensor',
  Button: 'button',
  Cover: 'cover',
  Light: 'light',
  Lock: 'lock',
  Select: 'select',
  Sensor: 'sensor',
  Switch: 'switch',
  TextSensor: 'text_sensor',
};

/** Native lock states (LockState enum) -> web server lock state strings. */
const LOCK_STATES: Record<number, string> = { 1: 'LOCKED', 2: 'UNLOCKED', 3: 'JAMMED', 4: 'LOCKING', 5: 'UNLOCKING' };
const LOCK_COMMAND = { UNLOCK: 0, LOCK: 1 };

/** Buttons -> `domain-object_id` key of the device entity. */
const BUTTON_KEYS: Record<Buttons, string> = {
  [Buttons.PlaySound]: 'button-play_sound',
  [Buttons.PreCloseWarning]: 'button-pre-close_warning',
  [Buttons.ReSync]: 'button-re-sync',
  [Buttons.ResetDoorTimings]: 'button-reset_door_timings',
  [Buttons.Restart]: 'button-restart',
  [Buttons.FactoryReset]: 'button-factory_reset',
};

/**
 * Talks to the GDO blaQ over the ESPHome native API (TCP 6053) instead of the web server. Konnected's
 * firmware offers it without encryption; adopting the device in ESPHome builds a key in. Pass that key
 * to connect with Noise encryption, or an empty string to connect without. This is the interface Home Assistant uses: it keeps a persistent API connection, which
 * also satisfies ESPHome's API reboot watchdog (the device restarts when no API client is connected),
 * and it does not depend on the web server's URL or entity id format.
 *
 * Entity states are translated into the same payloads the web server sends, then handed to the
 * existing `onStateUpdate` dispatcher, so every event the rest of the app listens to is unchanged.
 */
export class NativeApi extends Api {

  private client: any = null;
  private readonly entities = new Map<string, any>();
  private readonly lastValues = new Map<string, any>();

  constructor(private readonly encryptionKey: string, private readonly nativePort: number = NATIVE_API_PORT) {
    super();
  }

  public override async connect(options?: { ipAddress: string, port: number, username?: string, password?: string, maxRetries?: number }): Promise<void> {
    if (options) {
      this._ipAddress = options.ipAddress;
    }
    this.disconnect();

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.disconnect(); // the client would keep reconnecting in the background
        reject(error);
      };
      const timer = setTimeout(() => fail(new Error(`No answer from ${this.ipAddress}:${this.nativePort}`)), CONNECT_TIMEOUT_MS);
      // The package's typings omit events and methods the runtime has (newEntity, initialized, connect...).
      const client: any = new (Client as any)({
        host: this.ipAddress,
        port: this.nativePort,
        encryptionKey: this.encryptionKey,
        reconnect: true,
        reconnectInterval: 15000,
        clearSession: true,
        initializeDeviceInfo: true,
        initializeListEntities: true,
        initializeSubscribeStates: true,
        initializeSubscribeLogs: false,
      });
      this.client = client;

      client.on('newEntity', (entity: any) => this.onNewEntity(entity));
      client.on('deviceInfo', (info: any) => this.emit(ApiEvents.Firmware, {
        projectName: String(info?.projectName || ''),
        projectVersion: String(info?.projectVersion || ''),
        esphomeVersion: String(info?.esphomeVersion || ''),
      }));
      client.on('initialized', () => {
        this.emit(ApiEvents.Log, `Native API connected to ${this.ipAddress}:${this.nativePort}`);
        this.emit(ApiEvents.Connected);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
      });
      client.on('disconnected', () => {
        if (!settled) return;
        this.emit(ApiEvents.Log, 'Native API disconnected, reconnecting...');
        this.emit(ApiEvents.Disconnected);
      });
      client.on('error', (error: Error) => {
        if (settled) this.emit(ApiEvents.Error, error);
        else fail(error);
      });

      client.connect();
    });
  }

  public override disconnect(): void {
    const { client } = this;
    this.client = null;
    this.entities.clear();
    if (!client) {
      return;
    }
    client.removeAllListeners();
    try {
      client.disconnect();
    } catch {
      // already closed
    }
    // The library may still report an error seconds later (a request that timed out). Without a listener
    // that would end the whole app.
    client.on('error', () => undefined);
    client.connection.on('error', () => undefined);
    client.connection.frameHelper?.on('error', () => undefined);
  }

  public override get connected(): boolean {
    return this.client?.connected === true;
  }

  /** Whether the device accepts a native API connection without a key (used while pairing). */
  public static async acceptsPlaintext(ipAddress: string): Promise<boolean> {
    const api = new NativeApi('');
    try {
      await api.connect({ ipAddress, port: 0 });
      return true;
    } catch {
      return false;
    } finally {
      api.disconnect();
    }
  }

  private onNewEntity(entity: any): void {
    const domain = DOMAINS[entity.type];
    if (!domain) {
      return;
    }
    const name: string = entity.name || entity.config?.name || '';
    const key = `${domain}-${objectIdFromName(name)}`;
    this.entities.set(key, entity);
    entity.on('state', (state: any) => this.onEntityState(domain, name, key, state));
  }

  private onEntityState(domain: string, name: string, key: string, state: any): void {
    const id = `${domain}/${name}`;
    let payload: Record<string, unknown>;

    switch (domain) {
      case 'cover': {
        const position = typeof state.position === 'number' ? state.position : 0;
        const operation = ['IDLE', 'OPENING', 'CLOSING'][state.currentOperation] || 'IDLE';
        payload = { id, value: position, position, state: position > 0 ? 'OPEN' : 'CLOSED', current_operation: operation };
        break;
      }
      case 'light':
        payload = { id, value: state.state ? 'ON' : 'OFF', state: state.state ? 'ON' : 'OFF' };
        break;
      case 'lock': {
        const text = LOCK_STATES[state.state] || 'UNKNOWN';
        payload = { id, value: state.state, state: text };
        break;
      }
      case 'binary_sensor':
      case 'switch':
        payload = { id, value: Boolean(state.state), state: state.state ? 'ON' : 'OFF' };
        break;
      default:
        payload = { id, value: state.state, state: state.state };
    }

    this.lastValues.set(key, payload);
    this.onStateUpdate({ data: JSON.stringify(payload) } as MessageEvent);
  }

  private entity(key: string): any {
    const entity = this.entities.get(key);
    if (!entity) {
      throw new Error(`Device entity ${key} not available (not connected yet, or not offered by this firmware).`);
    }
    return entity;
  }

  public override async isSynced(): Promise<boolean> {
    return this.lastValues.get('binary_sensor-synced')?.value === true;
  }

  public override async isGarageDoorOpen(): Promise<boolean> {
    return this.lastValues.get('cover-garage_door')?.state === 'OPEN';
  }

  public override async openGarageDoor(): Promise<void> {
    this.entity('cover-garage_door').command({ position: 1 });
  }

  public override async closeGarageDoor(): Promise<void> {
    this.entity('cover-garage_door').command({ position: 0 });
  }

  public override async stopGarageDoor(): Promise<void> {
    this.entity('cover-garage_door').command({ stop: true });
  }

  public override async toggleGarageDoor(): Promise<void> {
    if (await this.isGarageDoorOpen()) {
      await this.closeGarageDoor();
    } else {
      await this.openGarageDoor();
    }
  }

  public override async setGarageDoorPosition(position: number): Promise<void> {
    this.entity('cover-garage_door').command({ position });
  }

  public override async setSwitchState(sw: Switches, state: boolean): Promise<void> {
    switch (sw) {
      case Switches.Light:
        this.entity('light-garage_light').command({ state });
        break;
      case Switches.RemoteLock:
        this.entity('lock-lock').command({ command: state ? LOCK_COMMAND.LOCK : LOCK_COMMAND.UNLOCK });
        break;
      case Switches.ToggleOnly:
        this.entity('switch-toggle_only').command({ state });
        break;
      case Switches.Learn:
        this.entity('switch-learn').command({ state });
        break;
      default:
        throw new Error(`Unknown switch ${sw}`);
    }
  }

  public override async pressButton(button: Buttons): Promise<void> {
    this.entity(BUTTON_KEYS[button]).command();
  }

  public override async setSecurityProtocol(protocol: SecurityProtocols): Promise<void> {
    this.entity('select-security__protocol').command({ state: protocol });
  }

}

export default NativeApi;
