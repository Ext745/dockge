import childProcessAsync from "promisify-child-process";
import type { ChildProcessPromise, PromisifySpawnOptions } from "promisify-child-process";

/**
 * Output limit for child processes whose output is captured. The library's
 * default is 200 KB, which `docker compose ls --all`, `docker ps -a` or
 * `docker image ls` can pass on a busy host ("maxBuffer exceeded").
 */
export const DEFAULT_MAX_BUFFER = 64 * 1024 * 1024;

/**
 * Time limit for a command that sets none, so a Docker daemon that stops
 * answering can't leave a request (and the UI's spinner) waiting forever.
 * DOCKGE_DOCKER_TIMEOUT_MS changes it; 0 turns it off. Long operations set
 * their own (pulls, prunes, helper containers); the terminal's Deploy, Pull
 * and Update don't come through here. From NekoSuneProjectsForks/dockge f997a29.
 */
export const DEFAULT_TIMEOUT = (() => {
    const raw = process.env.DOCKGE_DOCKER_TIMEOUT_MS?.trim();
    const value = raw ? Number(raw) : NaN;
    return Number.isFinite(value) && value >= 0 ? value : 2 * 60 * 1000;
})();

/** Options that take a value, skipped when naming a command in an error */
const VALUE_OPTIONS = new Set([ "--env-file", "-f", "--file", "-p", "--project-name", "--format", "--filter", "-v", "--volume" ]);

/**
 * "docker compose ps" for `docker compose --env-file ../global.env ps --format json`.
 * @param command The program
 * @param args Its arguments
 * @returns A short name for errors
 */
function commandName(command : string, args : string[]) : string {
    const words = [ command ];
    for (let i = 0; i < args.length && words.length < 3; i++) {
        if (VALUE_OPTIONS.has(args[i])) {
            i++;
        } else if (!args[i].startsWith("-")) {
            words.push(args[i]);
        }
    }
    return words.join(" ");
}

/** Long operations, for callers' `timeout` */
export const TIMEOUT_PULL = 60 * 60 * 1000;
export const TIMEOUT_PRUNE = 15 * 60 * 1000;
export const TIMEOUT_HELPER = 10 * 60 * 1000;

/**
 * promisify-child-process's spawn, with:
 * - a 64 MB output limit when the output is captured (a caller's own
 *   maxBuffer is kept);
 * - a time limit (DEFAULT_TIMEOUT unless the caller sets `timeout`; 0 = none),
 *   after which the process gets SIGKILL and the promise rejects with
 *   "<command> timed out after N s".
 * @param command The program to run
 * @param args Its arguments
 * @param options Spawn options
 * @returns The child process, also a promise of its output
 */
function spawn(command : string, args : string[], options? : PromisifySpawnOptions) : ChildProcessPromise {
    const opts : PromisifySpawnOptions = { ...options };
    if (opts.encoding != null && opts.maxBuffer == null) {
        opts.maxBuffer = DEFAULT_MAX_BUFFER;
    }
    const timeout = opts.timeout ?? DEFAULT_TIMEOUT;
    // Our own timer, not Node's: Node's would send SIGTERM, which a hung docker CLI can ignore
    delete opts.timeout;

    const child = childProcessAsync.spawn(command, args, opts);
    if (!timeout) {
        return child;
    }

    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
    }, timeout);
    timer.unref();

    const name = commandName(command, args);
    const result = child.then((value) => {
        clearTimeout(timer);
        return value;
    }, (e) => {
        clearTimeout(timer);
        if (timedOut && e instanceof Error) {
            e.message = `${name} timed out after ${Math.round(timeout / 1000)} s`;
        }
        throw e;
    });

    // Same shape as the library's: the ChildProcess, with the promise methods
    return Object.create(child, {
        then: { value: result.then.bind(result) },
        catch: { value: result.catch.bind(result) },
        finally: { value: result.finally.bind(result) },
    });
}

export default { spawn };
