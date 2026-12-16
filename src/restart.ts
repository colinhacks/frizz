import { errorText, findInstalledService, waitForService, type ServiceDeps, type ServiceWait } from "./service.ts";

export interface RestartOptions<Board> {
  /** Run the board in this terminal whatever is installed: `--foreground`, or a flag the service would drop. */
  here: boolean;
  /** `--foreground` itself, which is the one way to ask for a board in a shell with no terminal. */
  foreground: boolean;
  /** What a login service that runs this launcher names in its definition (service.ts). */
  launches: readonly string[];
  service: ServiceDeps;
  /** How this person runs the launcher, for the lines that name a command. */
  command: string;
  /** Whether a terminal is attached. */
  terminal: boolean;
  /** Stop the board that is running, if there is one. Whatever may fail (a build, a taken port) goes in here, ahead of it. */
  stop: () => Promise<void>;
  onServiceStart?: () => void;
  /** The board the service started, once it ANSWERS: its address is published before its server is up. */
  find: () => Promise<Board | undefined>;
  /** For a test to drive the wait without the real clock. */
  wait?: Omit<ServiceWait, "again">;
}

export type Restarted<Board> =
  | { by: "service"; service: string; board: Board }
  /** Stopped, and this process should go on to start the board. `warning` says why, when a service was to. */
  | { by: "terminal"; warning?: string };

/**
 * `restart`, for both launchers: stop all of Frizz and start it again, the launcher and the phone
 * connection it holds included, where the board's own Restart replaces only the server.
 *
 * Once the board is stopped, whoever typed this may have no other way back to the machine, so nothing
 * that can be refused is refused after that, and a service that does not bring the board back leaves it to
 * this process rather than to nobody.
 */
export async function restartFrizz<Board>(options: RestartOptions<Board>): Promise<Restarted<Board>> {
  const service = options.here ? undefined : findInstalledService(options.launches, options.service);
  // An agent asked to restart Frizz runs this in a shell of its own. The board would leave the terminal or
  // the service it was in for that shell, and go down with it.
  if (!options.terminal && !options.foreground) {
    const refuse = (why: string, how: string): Error =>
      new Error(`${why}, and there is no terminal here, so a board this shell started would stop when the shell does. Run ${options.command} restart in a terminal${how} (--foreground starts it here anyway)`);
    if (!service)
      throw refuse("no login service would run the board", `, or let a login service run it: ${options.command} install-service, then ${options.command} restart with no other options`);
    await service.reach().catch((error: unknown) => {
      throw refuse(`the login service cannot be reached from here (${errorText(error)})`, "");
    });
  }
  await options.stop();
  if (!service) return { by: "terminal" };
  options.onServiceStart?.();
  try {
    await service.start();
    return { by: "service", service: service.name, board: await waitForService(options.find, { again: service.again, ...options.wait }) };
  } catch (error) {
    // A service that comes up after all joins this board and exits.
    return { by: "terminal", warning: `The login service could not start Frizz (${errorText(error)}), so it runs in this terminal and stops when the terminal closes.` };
  }
}
