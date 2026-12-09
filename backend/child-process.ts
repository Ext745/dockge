import childProcessAsync from "promisify-child-process";
import type { ChildProcessPromise, PromisifySpawnOptions } from "promisify-child-process";

/**
 * Output limit for child processes whose output is captured. The library's
 * default is 200 KB, which `docker compose ls --all`, `docker ps -a` or
 * `docker image ls` can pass on a busy host ("maxBuffer exceeded").
 */
export const DEFAULT_MAX_BUFFER = 64 * 1024 * 1024;

/**
 * promisify-child-process's spawn, with a 64 MB output limit by default when
 * the output is captured (encoding set). A caller's own maxBuffer is kept.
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
    return childProcessAsync.spawn(command, args, opts);
}

export default { spawn };
