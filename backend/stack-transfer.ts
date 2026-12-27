/*
 * Node-to-node stack transfer: what goes into the archive and how it is restored.
 *
 * Ported from NekoSuneProjectsForks/dockge (commit b232b56), adapted to this fork: this fork moves
 * a stack through the base64 exportStack/importStack handlers + the server-side transferStack
 * orchestration (see agent-proxy-socket-handler.ts), not NekoSune's chunked streaming protocol, and
 * it has no docker-cli/WSL abstraction - Docker is driven through childProcessAsync.spawn, and the
 * host path a `docker run -v` needs is read from Dockge's own container mounts (root-helper's
 * hostPathOf), not assumed equal to the in-container path.
 *
 * Archive format v2 (.tar.gz, ownership + permissions + symlinks + empty dirs preserved):
 *
 *   <everything in the stack folder>
 *   .dockge-transfer/manifest.json
 *   .dockge-transfer/volumes/<n>.tar     named volumes used by the stack
 *   .dockge-transfer/external/<n>.tar    bind mounts that live OUTSIDE the stack folder
 *
 * Volumes and outside bind mounts are read/written through a small helper container (alpine +
 * busybox tar) so it works whether Dockge runs natively or in a container that can't see those host
 * paths itself. Older Dockge nodes send a .zip of the stack folder only; importStack still accepts
 * those (see archiveFormat).
 */
import fs, { promises as fsAsync } from "fs";
import path from "path";
import * as tar from "tar";
import { fileURLToPath } from "url";
import childProcessAsync from "./child-process";
import { DockgeServer } from "./dockge-server";
import { Stack } from "./stack";
import { log } from "./log";
import { acceptedComposeFileNames, acceptedComposeOverrideFileNames } from "../common/util-common";
import { extractTarGzAsRoot, hostPathOf, tarGzDirAsRoot } from "./root-helper";

export const TRANSFER_DIR = ".dockge-transfer";
const HELPER_IMAGE = "alpine:latest";
const UNPACK_SCRIPT = fileURLToPath(new URL("../extra/unpack-transfer.mjs", import.meta.url));
const HELPER_TIMEOUT = 6 * 60 * 60 * 1000;
const STACK_OP_TIMEOUT = 10 * 60 * 1000;

/** Host paths we never copy (sockets, devices, system config, the whole disk...) */
const SKIP_BIND_PREFIXES = [ "/var/run/docker.sock", "/run/docker.sock", "/dev", "/proc", "/sys", "/run", "/var/run", "/etc/localtime", "/etc/timezone", "/etc/hosts", "/etc/resolv.conf", "/lib/modules", "/usr", "/bin", "/sbin", "/lib", "/boot" ];

export interface TransferManifest {
    version : 2;
    stackName : string;
    project : string;
    volumes : { file : string, name : string, key : string }[];
    external : { file : string, source : string, isFile : boolean }[];
    skipped : string[];
}

interface ComposeConfig {
    name? : string;
    services? : Record<string, { volumes? : { type? : string, source? : string, target? : string }[] }>;
    volumes? : Record<string, { name? : string, external? : boolean | object }>;
}

/** Run docker, collecting stdout as a string. Untrusted values go in `env`, never in the script. */
async function docker(args : string[], cwd? : string, opts : Record<string, unknown> = {}) {
    return childProcessAsync.spawn("docker", args, {
        encoding: "utf-8",
        ...(cwd ? { cwd } : {}),
        ...opts,
    });
}

/** The path the Docker daemon sees for a path on Dockge's side. */
async function daemonPath(p : string) : Promise<string> {
    const host = await hostPathOf(p);
    return host ?? path.resolve(p);
}

/**
 * Run a busybox script in a throwaway container. Untrusted values (paths from compose files) go in
 * `env` and are referenced as "$NAME" in the script, never interpolated into it.
 */
async function helper(mounts : string[], script : string, env : Record<string, string> = {}) : Promise<string> {
    const args = [ "run", "--rm", "--pull", "missing", "--network", "none", "--security-opt", "no-new-privileges:true", "--label", "dockge.root-helper=true" ];
    for (const m of mounts) {
        args.push("-v", m);
    }
    for (const [ k, v ] of Object.entries(env)) {
        args.push("-e", `${k}=${v}`);
    }
    args.push(HELPER_IMAGE, "sh", "-c", script);
    const res = await docker(args, undefined, {
        timeout: HELPER_TIMEOUT,
        maxBuffer: 16 * 1024 * 1024,
    });
    return (res.stdout?.toString() || "").trim();
}

function isInside(child : string, parent : string) : boolean {
    const rel = path.relative(parent, child);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function shouldSkipBind(source : string, stackDir : string, stacksDir : string) : string {
    const posix = source.replace(/\\/g, "/");
    if (posix === "/" || SKIP_BIND_PREFIXES.some((p) => posix === p || posix.startsWith(p + "/"))) {
        return "system path";
    }
    if (isInside(stackDir, source) || isInside(stacksDir, source)) {
        return "contains the stacks folder";
    }
    return "";
}

async function resolvedConfig(stack : Stack) : Promise<ComposeConfig> {
    try {
        const res = await docker(stack.getComposeOptions("config", "--format", "json"), stack.fullPath, { timeout: 60000 });
        return JSON.parse(res.stdout?.toString() || "{}");
    } catch (e) {
        log.warn("transfer", `[${stack.name}] could not resolve compose config, only the stack folder will be copied: ${e instanceof Error ? e.message : e}`);
        return {};
    }
}

export async function removeTransferDir(stackDir : string) : Promise<void> {
    const dir = path.join(stackDir, TRANSFER_DIR);
    if (!fs.existsSync(dir)) {
        return;
    }
    try {
        await fsAsync.rm(dir, {
            recursive: true,
            force: true,
        });
    } catch {
        // Files were written by the root helper container; let a root container clean up.
        await helper([ `${await daemonPath(stackDir)}:/s` ], `rm -rf "/s/${TRANSFER_DIR}"`);
    }
}

interface RunningContainer {
    id : string;
    service : string;
}

/**
 * @param stack The stack
 * @returns Its containers that are up now (running, restarting or paused), whatever its other services do
 */
async function runningContainers(stack : Stack) : Promise<RunningContainer[]> {
    const res = await docker(stack.getComposeOptions("ps", "--format", "json"), stack.fullPath, { timeout: 60000 });
    return (res.stdout?.toString() || "").split("\n").filter((line) => line.trim()).map((line) => {
        const container = JSON.parse(line);
        return {
            id: container.ID,
            service: container.Service,
        };
    });
}

/** Restart a stack's containers that the transfer stopped for a consistent copy. */
async function restartContainers(stack : Stack, containers : RunningContainer[]) : Promise<void> {
    try {
        await docker([ "start", ...containers.map((c) => c.id) ], undefined, { timeout: STACK_OP_TIMEOUT });
    } catch (e) {
        log.warn("transfer", `[${stack.name}] failed to restart source stack: ${e instanceof Error ? e.message : e}`);
    }
}

/**
 * Pack the stack folder (including the staged .dockge-transfer dir) into a .tar.gz buffer, keeping
 * uid/gid. When Dockge runs as root (the default) tar reads everything directly; when it has dropped
 * to PUID/PGID it can't read root-owned app data or the root-owned volume dumps, so it packs through
 * a root helper container instead (falling back to in-process best-effort if there's no container).
 */
async function packFolder(stackDir : string) : Promise<Buffer> {
    const isRoot = process.getuid?.() === 0;
    if (!isRoot) {
        try {
            return await tarGzDirAsRoot(stackDir);
        } catch (e) {
            log.warn("transfer", `root helper pack failed (${e instanceof Error ? e.message : e}); packing in-process (best effort)`);
        }
    }
    const stream = tar.create({
        gzip: { level: 6 },
        cwd: stackDir,
        portable: false, // keep uid/gid
        preservePaths: true, // keep the "/" of absolute links; the entries themselves are all relative
    }, [ "." ]);
    return Buffer.from(await new Response(stream).arrayBuffer());
}

/**
 * Source side: stop the stack (consistent data), dump named volumes and bind mounts outside the
 * stack folder, then pack everything into a .tar.gz buffer.
 * @returns the archive buffer, the services that were running (so a failed transfer can restart them),
 *          and the manifest (what was copied / skipped)
 */
export async function createStackArchive(server : DockgeServer, stack : Stack) : Promise<{ contentBuffer : Buffer, runningServices : string[], manifest : TransferManifest }> {
    const stackDir = stack.fullPath;
    const stacksDir = path.resolve(server.stacksDir);

    // Any running container can be writing to the data, so stop them all even when the stack as a whole isn't
    // "running" (one of its services is stopped or unhealthy)
    const running = await runningContainers(stack);
    try {
        if (running.length > 0) {
            await docker(stack.getComposeOptions("stop"), stackDir, { timeout: STACK_OP_TIMEOUT });
        }

        const config = await resolvedConfig(stack);
        const manifest : TransferManifest = {
            version: 2,
            stackName: stack.name,
            project: config.name || stack.name,
            volumes: [],
            external: [],
            skipped: [],
        };

        await removeTransferDir(stackDir);
        const workDir = path.join(stackDir, TRANSFER_DIR);
        await fsAsync.mkdir(path.join(workDir, "volumes"), { recursive: true });
        await fsAsync.mkdir(path.join(workDir, "external"), { recursive: true });
        const workDaemon = await daemonPath(workDir);

        // Named volumes declared by this stack (external ones belong to someone else)
        const volumeDefs = Object.entries(config.volumes || {}).filter(([ , v ]) => !v?.external);
        const binds = new Set<string>();
        for (const svc of Object.values(config.services || {})) {
            for (const v of svc.volumes || []) {
                if (v.type === "bind" && v.source && path.isAbsolute(v.source) && !isInside(path.resolve(v.source), stackDir)) {
                    const reason = shouldSkipBind(v.source, stackDir, stacksDir);
                    if (reason) {
                        manifest.skipped.push(`${v.source} (${reason})`);
                    } else {
                        binds.add(v.source);
                    }
                }
            }
        }

        for (const [ key, def ] of volumeDefs) {
            const name = def?.name || `${manifest.project}_${key}`;
            const file = `${manifest.volumes.length}.tar`;
            try {
                // Don't let `docker run -v` silently create an empty volume that never existed
                await docker([ "volume", "inspect", name ]);
                await helper([ `${name}:/from:ro`, `${workDaemon}/volumes:/to` ], "tar cf \"/to/$FILE\" -C /from .", { FILE: file });
                manifest.volumes.push({ file,
                    name,
                    key });
            } catch (e) {
                // Volume was never created (stack not deployed yet) - nothing to copy
                manifest.skipped.push(`volume ${name} (${e instanceof Error ? e.message.split("\n")[0] : "error"})`);
            }
        }

        for (const source of binds) {
            const file = `${manifest.external.length}.tar`;
            try {
                // Works for both directories and single files: archive the entry from its parent.
                const parent = path.posix.dirname(source.replace(/\\/g, "/"));
                const base = path.posix.basename(source.replace(/\\/g, "/"));
                const out = await helper([ `${parent}:/from:ro`, `${workDaemon}/external:/to` ],
                    "if [ -e \"/from/$BASE\" ]; then if [ -d \"/from/$BASE\" ]; then echo dir; else echo file; fi; tar cf \"/to/$FILE\" -C /from \"$BASE\"; else echo missing; fi",
                    { BASE: base,
                        FILE: file });
                if (out.startsWith("missing")) {
                    manifest.skipped.push(`${source} (does not exist)`);
                } else {
                    manifest.external.push({ file,
                        source,
                        isFile: out.startsWith("file") });
                }
            } catch (e) {
                manifest.skipped.push(`${source} (${e instanceof Error ? e.message.split("\n")[0] : "error"})`);
            }
        }

        await fsAsync.writeFile(path.join(workDir, "manifest.json"), JSON.stringify(manifest, null, 2));

        const contentBuffer = await packFolder(stackDir);
        await removeTransferDir(stackDir);
        return { contentBuffer,
            runningServices: [ ...new Set(running.map((c) => c.service)) ],
            manifest };
    } catch (e) {
        await removeTransferDir(stackDir).catch(() => {});
        if (running.length > 0) {
            await restartContainers(stack, running);
        }
        throw e;
    }
}

/** Detect archive type by magic bytes: "tar.gz" (v2) or "zip" (older Dockge nodes). */
export function archiveFormat(buf : Buffer) : "tar.gz" | "zip" | "unknown" {
    if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
        return "tar.gz";
    }
    if (buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4b) {
        return "zip";
    }
    return "unknown";
}

/**
 * Extract a .tar.gz buffer into targetDir, keeping ownership. tar refuses absolute paths and ".." entries (no zip-slip).
 * @returns human readable notes
 */
export async function extractTarGz(buf : Buffer, targetDir : string) : Promise<string[]> {
    await fsAsync.mkdir(targetDir, { recursive: true });
    const archive = `.incoming-${Date.now()}.tar.gz`;
    const tmp = path.join(targetDir, archive);
    await fsAsync.writeFile(tmp, buf);
    const isRoot = process.getuid?.() === 0;
    try {
        if (!isRoot && await hostPathOf(targetDir)) {
            // No fallback: without the owners a database couldn't read its own files on this node
            await extractTarGzAsRoot(targetDir, archive, [ ...acceptedComposeFileNames, ...acceptedComposeOverrideFileNames, ".env" ], TRANSFER_DIR);
            return [];
        }
        // In a process of its own: the umask would take write access for the group and others off the app's files, and
        // clearing it here would also change files the server writes meanwhile
        const options = JSON.stringify({
            dir: targetDir,
            archive,
            // Only root can give files to another user
            keepOwner: isRoot,
            stagedDir: TRANSFER_DIR,
        });
        await childProcessAsync.spawn(process.execPath, [ UNPACK_SCRIPT, options ], {
            encoding: "utf-8",
            timeout: HELPER_TIMEOUT,
        });
        return isRoot ? [] : [ "File ownership was not kept: Dockge on this node isn't root and doesn't run in a container" ];
    } finally {
        await fsAsync.rm(tmp, { force: true });
    }
}

/**
 * Target side, after extraction: recreate named volumes and outside bind mounts from the staged
 * .dockge-transfer dir. Never overwrites data that already exists on the target.
 * @returns human readable notes (skipped / left-unchanged items)
 */
export async function restoreStackData(server : DockgeServer, stackDir : string) : Promise<string[]> {
    const workDir = path.join(stackDir, TRANSFER_DIR);
    const manifestFile = path.join(workDir, "manifest.json");
    if (!fs.existsSync(manifestFile)) {
        return [];
    }
    const manifest : TransferManifest = JSON.parse(await fsAsync.readFile(manifestFile, "utf-8"));
    // The archive came from another node: only accept well-formed entries.
    const safeName = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
    const safeFile = /^\d+\.tar$/;
    manifest.volumes = (manifest.volumes || []).filter((v) => safeName.test(v.name) && safeName.test(v.key) && safeFile.test(v.file));
    manifest.external = (manifest.external || []).filter((e) => typeof e.source === "string" && e.source.startsWith("/") && !e.source.includes("..") && safeFile.test(e.file)
        && !shouldSkipBind(e.source, stackDir, path.resolve(server.stacksDir)));
    manifest.skipped = (manifest.skipped || []).map(String);
    if (!safeName.test(manifest.project || "")) {
        manifest.project = path.basename(stackDir).toLowerCase();
    }
    const notes : string[] = [ ...manifest.skipped.map((s) => `Not copied from source: ${s}`) ];
    const workDaemon = await daemonPath(workDir);

    for (const v of manifest.volumes) {
        // Labels make docker compose treat the volume as its own (no "not created by compose" warning)
        await docker([ "volume", "create",
            "--label", `com.docker.compose.project=${manifest.project}`,
            "--label", `com.docker.compose.volume=${v.key}`,
            v.name ]).catch(() => {});
        const out = await helper([ `${v.name}:/to`, `${workDaemon}/volumes:/from:ro` ],
            "if [ -z \"$(ls -A /to)\" ]; then tar xpf \"/from/$FILE\" -C /to && echo restored; else echo notempty; fi",
            { FILE: v.file });
        if (out.includes("notempty")) {
            notes.push(`Volume ${v.name} already has data on this node, left unchanged`);
        }
    }

    for (const e of manifest.external) {
        const parent = path.posix.dirname(e.source.replace(/\\/g, "/"));
        const base = path.posix.basename(e.source.replace(/\\/g, "/"));
        // Docker creates the parent folder on the host if it is missing.
        const out = await helper([ `${parent}:/to`, `${workDaemon}/external:/from:ro` ],
            "if [ ! -e \"/to/$BASE\" ] || { [ -d \"/to/$BASE\" ] && [ -z \"$(ls -A \"/to/$BASE\")\" ]; }; then tar xpf \"/from/$FILE\" -C /to && echo restored; else echo exists; fi",
            { BASE: base,
                FILE: e.file });
        if (out.includes("exists")) {
            notes.push(`${e.source} already exists on this node, left unchanged`);
        }
    }

    await removeTransferDir(stackDir);
    return notes;
}
