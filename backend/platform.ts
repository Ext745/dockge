/*
 * CPU platform (architecture) of a stack's containers, with QEMU emulation.
 * Ported from NekoSuneProjectsForks/dockge 693fea9 + 1ab976a, opt-in here.
 *
 * Modes, per stack (`x-dockge: { platform: … }` in compose.yaml) or as the
 * node default (Settings → Platform):
 *   - "native"  : Docker picks the host's platform, as before (the default)
 *   - "auto"    : the host's platform when the image has it, else another one
 *                 (e.g. linux/amd64 on an ARM64 host), run under QEMU
 *   - "linux/amd64", "linux/arm64", "linux/arm/v7" : every service on that one
 *
 * compose.yaml is not rewritten for this: Dockge writes .dockge.platform.yaml
 * next to it and adds it with -f. A service with its own `platform:` is left
 * alone. QEMU goes on the host only from Settings → Platform → Install, or on
 * Deploy when "Install emulation when a stack needs it" is on (off by default):
 * it registers binfmt handlers in the host kernel (until reboot) through a
 * privileged tonistiigi/binfmt container.
 */
import fs, { promises as fsAsync } from "fs";
import path from "path";
import yaml from "yaml";
import childProcessAsync from "./child-process";
import { Settings } from "./settings";
import { log } from "./log";
import { applyStackOwner } from "./stack-permissions";

export const PLATFORM_OVERRIDE_FILE = ".dockge.platform.yaml";
export const BINFMT_IMAGE = "tonistiigi/binfmt:latest";
export const TEST_IMAGE = "alpine:latest";

export const PLATFORM_MODES = [ "native", "auto", "linux/amd64", "linux/arm64", "linux/arm/v7" ] as const;
export type PlatformMode = typeof PLATFORM_MODES[number];

const SETTING_DEFAULT_MODE = "defaultStackPlatform";
const SETTING_AUTO_INSTALL = "autoInstallEmulation";

/** Docker arch name -> tonistiigi/binfmt --install name */
const BINFMT_ARCH : Record<string, string> = {
    amd64: "amd64",
    arm64: "arm64",
    arm: "arm",
    "386": "386",
    riscv64: "riscv64",
    ppc64le: "ppc64le",
    s390x: "s390x",
};

/**
 * binfmt handlers of other CPU emulators. Other handlers (python3.x for .pyc
 * files, Wine, Java…) run files, not another CPU's programs, so they don't
 * compete with QEMU.
 */
const CPU_EMULATOR = /^(box64|box86|fex|rosetta)/i;

export interface PlatformSettings {
    defaultMode : PlatformMode;
    autoInstallEmulation : boolean;
}

export interface EmulationStatus {
    hostPlatform : string;
    supported : string[];
    emulators : string[];
    /** Other CPU emulators (box64, FEX…): installing QEMU next to them changes which one runs x86_64 binaries */
    foreignHandlers : string[];
}

export interface PlatformDecision {
    service : string;
    image? : string;
    platform : string;
    reason : string;
}

export interface PreparedPlatform {
    mode : PlatformMode;
    hostPlatform : string;
    decisions : PlatformDecision[];
    /** Platforms other than the host's that this stack needs emulation for */
    foreignPlatforms : string[];
}

export function isPlatformMode(value : unknown) : value is PlatformMode {
    return typeof value === "string" && (PLATFORM_MODES as readonly string[]).includes(value);
}

export async function getPlatformSettings() : Promise<PlatformSettings> {
    const mode = await Settings.get(SETTING_DEFAULT_MODE);
    const autoInstall = await Settings.get(SETTING_AUTO_INSTALL);
    return {
        defaultMode: isPlatformMode(mode) ? mode : "native",
        autoInstallEmulation: autoInstall === true,
    };
}

export async function setPlatformSettings(input : Partial<PlatformSettings>) {
    if (input.defaultMode !== undefined) {
        if (!isPlatformMode(input.defaultMode)) {
            throw new Error("Invalid platform mode");
        }
        await Settings.set(SETTING_DEFAULT_MODE, input.defaultMode, "platform");
    }
    if (input.autoInstallEmulation !== undefined) {
        await Settings.set(SETTING_AUTO_INSTALL, Boolean(input.autoInstallEmulation), "platform");
    }
}

/**
 * "linux/arm64/v8" -> "linux/arm64", "x86_64" -> "linux/amd64", …
 * @param p A platform or an arch
 * @returns The platform in Docker's form
 */
export function normalizePlatform(p : string) : string {
    let [ os, arch, variant ] = p.trim().toLowerCase().split("/");
    if (!arch) {
        arch = os;
        os = "linux";
    }
    const archMap : Record<string, string> = {
        x86_64: "amd64",
        x64: "amd64",
        aarch64: "arm64",
        armv7l: "arm",
        armhf: "arm",
        i386: "386",
        i686: "386",
    };
    const raw = arch;
    arch = archMap[arch] || arch;
    if (arch === "arm64" && variant === "v8") {
        variant = "";
    }
    if (arch === "arm" && !variant && /armv7|armhf/.test(raw)) {
        variant = "v7";
    }
    return [ os, arch, variant ].filter(Boolean).join("/");
}

function archOf(platform : string) {
    return normalizePlatform(platform).split("/")[1] || "";
}

/** Does an image platform fit the wanted one? ("linux/arm" fits any arm variant) */
function platformMatches(imagePlatform : string, wanted : string) {
    const a = normalizePlatform(imagePlatform).split("/");
    const b = normalizePlatform(wanted).split("/");
    if (a[0] !== b[0] || a[1] !== b[1]) {
        return false;
    }
    return !b[2] || !a[2] || a[2] === b[2];
}

async function docker(args : string[], timeout : number) {
    return childProcessAsync.spawn("docker", args, {
        encoding: "utf-8",
        timeout,
    });
}

let hostPlatformCache : string | undefined;

/** @returns The Docker daemon's platform, e.g. linux/arm64 */
export async function getHostPlatform() : Promise<string> {
    if (hostPlatformCache) {
        return hostPlatformCache;
    }
    try {
        const res = await docker([ "version", "--format", "{{.Server.Os}}/{{.Server.Arch}}" ], 15000);
        const out = res.stdout?.toString().trim();
        if (out && out.includes("/")) {
            hostPlatformCache = normalizePlatform(out);
            return hostPlatformCache;
        }
    } catch (e) {
        log.warn("platform", "Cannot read the Docker host's platform: " + (e instanceof Error ? e.message : e));
    }
    // The platform Dockge itself runs on
    return normalizePlatform(`linux/${process.arch === "x64" ? "amd64" : process.arch}`);
}

/**
 * Which platforms the host kernel can run, from tonistiigi/binfmt (a
 * privileged container on the Docker host, that only reads here).
 * @returns The status
 */
export async function getEmulationStatus() : Promise<EmulationStatus> {
    const hostPlatform = await getHostPlatform();
    const res = await docker([ "run", "--privileged", "--rm", BINFMT_IMAGE ], 180000);
    const out = res.stdout?.toString() || "";
    const start = out.indexOf("{");
    let parsed : { supported? : string[], emulators? : string[] } = {};
    if (start >= 0) {
        try {
            parsed = JSON.parse(out.substring(start));
        } catch {
            log.warn("platform", "Cannot read the binfmt output: " + out);
        }
    }
    const emulators = parsed.emulators || [];
    return {
        hostPlatform,
        supported: [ ...new Set((parsed.supported || []).map(normalizePlatform)) ],
        emulators,
        foreignHandlers: emulators.filter((name) => CPU_EMULATOR.test(name)),
    };
}

export function binfmtInstallArgs(platforms : string[]) {
    const names = platforms.map((p) => BINFMT_ARCH[archOf(p)] || archOf(p)).filter(Boolean);
    return [ "run", "--privileged", "--rm", BINFMT_IMAGE, "--install", [ ...new Set(names) ].join(",") ];
}

export async function installEmulation(platforms : string[]) {
    const res = await docker(binfmtInstallArgs(platforms), 300000);
    return `${res.stdout?.toString() || ""}\n${res.stderr?.toString() || ""}`.trim();
}

/**
 * Remove QEMU handlers (only qemu-*: box64/FEX and the like are not ours).
 * @param emulators e.g. [ "qemu-aarch64" ]
 * @returns The helper's output
 */
export async function uninstallEmulation(emulators : string[]) {
    const safe = emulators.filter((e) => /^qemu-[a-z0-9_]+$/.test(e));
    if (safe.length === 0) {
        throw new Error("Only qemu-* emulators can be removed here");
    }
    const res = await docker([ "run", "--privileged", "--rm", BINFMT_IMAGE, "--uninstall", safe.join(",") ], 300000);
    return `${res.stdout?.toString() || ""}\n${res.stderr?.toString() || ""}`.trim();
}

/**
 * Start a small container on a platform and report what `uname -m` says.
 * @param platform e.g. linux/arm64
 * @returns ok and the machine, or the error
 */
export async function testPlatform(platform : string) {
    try {
        const res = await docker([ "run", "--rm", "--pull", "missing", "--platform", normalizePlatform(platform), TEST_IMAGE, "uname", "-m" ], 300000);
        return {
            ok: true,
            machine: res.stdout?.toString().trim().split("\n").pop() || "",
        };
    } catch (e) {
        const err = e as { stderr? : string, message? : string };
        return {
            ok: false,
            machine: "",
            // The last line: docker run puts the pull progress before the real error
            error: (err.stderr?.toString() || err.message || "Unknown error").trim().split("\n").pop()?.trim() || "Unknown error",
        };
    }
}

const imagePlatformCache = new Map<string, { platforms : string[], time : number }>();
const IMAGE_CACHE_TTL = 10 * 60 * 1000;

/**
 * The platforms an image is published for, from the registry manifest
 * (`docker manifest inspect -v`, with the registry logins). A local copy
 * that already fits the host answers without asking the registry.
 * @param image The image reference
 * @param host The host platform
 * @returns The platforms, [] when unknown
 */
export async function getImagePlatforms(image : string, host : string) : Promise<string[]> {
    const cached = imagePlatformCache.get(image);
    if (cached && Date.now() - cached.time < IMAGE_CACHE_TTL) {
        return cached.platforms;
    }

    let local = "";
    try {
        const res = await docker([ "image", "inspect", "--format", "{{.Os}}/{{.Architecture}}/{{.Variant}}", image ], 15000);
        local = normalizePlatform(res.stdout?.toString().trim().replace(/\/+$/, "") || "");
    } catch {
        // not pulled yet
    }
    if (local && platformMatches(local, host)) {
        return [ local ];
    }

    let platforms : string[] = [];
    try {
        const res = await docker([ "manifest", "inspect", "-v", image ], 30000);
        const data = JSON.parse(res.stdout?.toString() || "null");
        for (const item of Array.isArray(data) ? data : [ data ]) {
            const p = item?.Descriptor?.platform;
            if (p?.os && p?.architecture && p.os !== "unknown" && p.architecture !== "unknown") {
                platforms.push(normalizePlatform([ p.os, p.architecture, p.variant ].filter(Boolean).join("/")));
            }
        }
    } catch (e) {
        log.debug("platform", `manifest inspect failed for ${image}: ${e instanceof Error ? e.message : e}`);
    }
    if (platforms.length === 0 && local) {
        platforms.push(local);
    }

    platforms = [ ...new Set(platforms) ];
    if (platforms.length > 0) {
        imagePlatformCache.set(image, { platforms,
            time: Date.now() });
    }
    return platforms;
}

/** Platforms to try in auto mode, the host's first */
export function fallbackOrder(hostPlatform : string) : string[] {
    const host = normalizePlatform(hostPlatform);
    const arch = archOf(host);
    if (arch === "amd64") {
        return [ host, "linux/386", "linux/arm64", "linux/arm/v7" ];
    }
    if (arch === "arm64") {
        return [ host, "linux/amd64", "linux/arm/v7" ];
    }
    if (arch === "arm") {
        return [ host, "linux/amd64", "linux/arm64" ];
    }
    return [ host, "linux/amd64", "linux/arm64" ];
}

/** `x-dockge.platform` of a compose file, if valid */
export function getStackPlatformMode(composeYAML : string) : PlatformMode | undefined {
    try {
        const mode = yaml.parse(composeYAML)?.["x-dockge"]?.platform;
        return isPlatformMode(mode) ? mode : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Which services get a platform, and why.
 * @param services Services from `docker compose config --format json`
 * @param mode The stack's mode
 * @param host The host platform
 * @param userPlatforms Services with their own `platform:`, left alone
 * @returns The decisions
 */
export async function resolvePlatforms(services : Record<string, { image? : string, build? : unknown }>, mode : PlatformMode, host : string, userPlatforms : Set<string>) : Promise<PlatformDecision[]> {
    const decisions : PlatformDecision[] = [];
    if (mode === "native") {
        return decisions;
    }
    for (const [ name, service ] of Object.entries(services || {})) {
        if (userPlatforms.has(name)) {
            continue;
        }
        if (mode !== "auto") {
            decisions.push({ service: name,
                image: service.image,
                platform: mode,
                reason: `set to ${mode} for this stack` });
            continue;
        }
        if (!service.image || service.build) {
            // Built here, for the host
            continue;
        }
        const available = await getImagePlatforms(service.image, host);
        if (available.length === 0) {
            log.info("platform", `${name}: cannot read the platforms of ${service.image}; leaving it native`);
            continue;
        }
        const chosen = fallbackOrder(host).find((want) => available.some((have) => platformMatches(have, want)))
            || available.find((p) => p.startsWith("linux/"));
        if (!chosen || platformMatches(chosen, host)) {
            continue;
        }
        decisions.push({ service: name,
            image: service.image,
            platform: normalizePlatform(chosen),
            reason: `${service.image} has no ${host} build (only ${available.join(", ")})` });
    }
    return decisions;
}

export function buildOverrideYAML(mode : PlatformMode, host : string, decisions : PlatformDecision[]) {
    const services : Record<string, { platform : string }> = {};
    for (const d of decisions) {
        services[d.service] = { platform: d.platform };
    }
    const header = [
        "# Written by Dockge on Deploy, Start and Update. Do not edit: change the",
        "# stack's Platform in its editor (Extra), or the default in Settings → Platform.",
        `# Mode: ${mode} | Docker host: ${host}`,
        ...decisions.map((d) => `#  - ${d.service}: ${d.reason}`),
        "",
    ].join("\n");
    return header + yaml.stringify({ services });
}

/**
 * Write or remove the generated override file.
 * @param stackDir The stack folder
 * @param content The file, or null to remove it
 */
export async function writeOverride(stackDir : string, content : string | null) {
    const file = path.join(stackDir, PLATFORM_OVERRIDE_FILE);
    if (content === null) {
        if (fs.existsSync(file)) {
            await fsAsync.rm(file, { force: true });
        }
        return;
    }
    await fsAsync.writeFile(file, content);
    applyStackOwner(file);
}
