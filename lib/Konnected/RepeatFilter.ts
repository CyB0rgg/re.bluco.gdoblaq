'use strict';

/**
 * Drops door commands that repeat the previous one within a short time.
 *
 * The device exposes three capabilities that move the door (`garagedoor_closed`, `onoff` and
 * `windowcoverings_set`). Some integrations, such as HomeKit bridges, set more than one of them for a
 * single tap, so the same command arrives several times within a second. On Security+ 1.0 openers a
 * repeated command can act as another button press and stop or reverse the door.
 *
 * Only an identical target is dropped: a command for another position always goes through.
 */
export class RepeatFilter {

  private last: { position: number, at: number, done: Promise<void> } | null = null;

  constructor(
    private readonly windowMs: number = 2000,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /**
   * Runs `send` unless it repeats the last command. Returns false when the command was dropped; a dropped
   * command fails together with the one it repeats, so a failed tap never looks successful.
   */
  public async run(position: number, send: () => Promise<void>): Promise<boolean> {
    const at = this.now();
    if (this.last && this.last.position === position && at - this.last.at < this.windowMs) {
      await this.last.done;
      return false;
    }
    const command = { position, at, done: send() };
    this.last = command;
    try {
      await command.done;
    } catch (error) {
      // Nothing reached the door, so trying again right away must work.
      if (this.last === command) this.last = null;
      throw error;
    }
    return true;
  }
}
