import { DockgeServer } from "./dockge-server";
import fs, { promises as fsAsync } from "fs";
import { log } from "./log";
import { isSelfContainer, selfContainerId } from "./self-container";
import yaml from "yaml";
import dotenv from "dotenv";
import { stackComposePorts } from "../common/compose-ports";
import { DockgeSocket, fileExists, ValidationError } from "./util-server";
import path from "path";
import os from "os";
import {
    acceptedComposeFileNames,
    acceptedComposeOverrideFileNames,
    COMBINED_TERMINAL_COLS,
    COMBINED_TERMINAL_ROWS,
    CREATED_FILE,
    CREATED_STACK,
    EXITED, getCombinedTerminalName,
    getComposeTerminalName, getContainerExecTerminalName,
    PROGRESS_TERMINAL_ROWS,
    RUNNING, RUNNING_AND_EXITED, UNHEALTHY, TERMINAL_ROWS,
    UNKNOWN
} from "../common/util-common";
import { InteractiveTerminal, Terminal } from "./terminal";
import childProcessAsync, { TIMEOUT_PRUNE } from "./child-process";
import { Settings } from "./settings";
import { ServiceData } from "../common/types";
import { LABEL_STATUS_IGNORE } from "../common/compose-labels";
import { ImageUpdateChecker } from "./image-update-checker";
import { applyStackOwner, createBindMountDirs, permissionError, STACK_DIR_MODE, writeSecretFile } from "./stack-permissions";
import { emptyDirAsRoot, needsRootHelper } from "./root-helper";
import { refusedRegistry } from "./registry-login";
import { StackBackup, StackFiles } from "./stack-backup";
import {
    binfmtInstallArgs, buildOverrideYAML, EmulationStatus, getEmulationStatus, getHostPlatform, getPlatformSettings,
    getStackPlatformMode, normalizePlatform, PLATFORM_OVERRIDE_FILE, PlatformMode, PreparedPlatform,
    resolvePlatforms, writeOverride,
} from "./platform";

/**
 * The error of a failed compose command. When a registry refused the pull, say so and point to the
 * registry logins page.
 * @param message The usual error message
 * @param output The terminal output of the command
 * @returns The error to throw
 */
function composeFailure(message : string, output : string) : Error {
    const registry = refusedRegistry(output);
    if (registry === null) {
        return new Error(message);
    }
    const name = registry === "" ? "The registry" : registry;
    return new Error(message + " " + name + " refused access. If the image is private, add a login under Settings > Registry logins.");
}

/**
 * Which of these containers, which all exited with code 0, are finished one-time jobs (a migration, an init
 * step) rather than services someone stopped. A service with a restart policy only stays exited when it was
 * stopped, and many exit with code 0 then, so it doesn't count.
 * @param containerIds Containers that exited with code 0
 * @returns The IDs of the finished one-time jobs; none when Docker can't tell
 */
async function finishedOneShots(containerIds : string[]) : Promise<string[]> {
    try {
        const res = await childProcessAsync.spawn("docker", [
            "inspect", "--type", "container", "--format", "{{.HostConfig.RestartPolicy.Name}}", ...containerIds,
        ], {
            encoding: "utf-8",
        });
        const policies = res.stdout?.toString().trim().split("\n") ?? [];
        // Docker reports "no" (or nothing, on old versions) without a restart policy
        return policies.length === containerIds.length
            ? containerIds.filter((_, i) => [ "no", "", "on-failure" ].includes(policies[i].trim()))
            : [];
    } catch (e) {
        log.debug("stack", `Could not read restart policies: ${e}`);
        return [];
    }
}

export class Stack {

    name: string;
    protected _status: number = UNKNOWN;
    protected _composeYAML?: string;
    protected _composeENV?: string;
    protected _composeOverrideYAML?: string;
    protected _configFilePath?: string;
    protected _composeFileName: string = "compose.yaml";
    protected _composeOverrideFileName: string = "compose.override.yaml";
    protected server: DockgeServer;

    protected combinedTerminal? : Terminal;

    protected static managedStackList: Map<string, Stack> = new Map();
    protected static globalENVCache? : { at : number, vars : Record<string, string> };
    /** Last status error logged per stack, so a broken stack is logged once rather than on every poll */
    protected static statusErrors : Map<string, string> = new Map();

    protected _services: Map<string, ServiceData> = new Map();
    protected _recreateNecessary: boolean = false;

    get services(): Map<string, ServiceData> {
        return this._services;
    }

    constructor(server : DockgeServer, name : string, composeYAML? : string, composeENV? : string, composeOverrideYAML? : string, skipFSOperations = false) {
        this.name = name;
        this.server = server;
        this._composeYAML = composeYAML;
        this._composeENV = composeENV;
        this._composeOverrideYAML = composeOverrideYAML;

        if (!skipFSOperations) {
            // Check if compose file name is different from compose.yaml
            for (const filename of acceptedComposeFileNames) {
                if (fs.existsSync(path.join(this.path, filename))) {
                    this._composeFileName = filename;
                    break;
                }
            }

            // Check if override file exists and determine its name
            for (const filename of acceptedComposeOverrideFileNames) {
                if (fs.existsSync(path.join(this.path, filename))) {
                    this._composeOverrideFileName = filename;
                    break;
                }
            }
        }
    }

    async toJSON(endpoint : string) : Promise<object> {

        // Since we have multiple agents now, embed primary hostname in the stack object too.
        let primaryHostname = await Settings.get("primaryHostname");
        if (!primaryHostname) {
            if (!endpoint) {
                primaryHostname = "localhost";
            } else {
                // Use the endpoint as the primary hostname
                try {
                    primaryHostname = (new URL("https://" + endpoint).hostname);
                } catch (e) {
                    // Just in case if the endpoint is in a incorrect format
                    primaryHostname = "localhost";
                }
            }
        }

        let obj = this.toSimpleJSON(endpoint);
        return {
            ...obj,
            composeYAML: this.composeYAML,
            composeENV: this.composeENV,
            composeOverrideYAML: this.composeOverrideYAML,
            primaryHostname,
        };
    }

    toSimpleJSON(endpoint : string) : object {
        return {
            name: this.name,
            status: this._status,
            tags: [],
            isManagedByDockge: this.isManagedByDockge,
            composeFileName: this._composeFileName,
            composeOverrideFileName: this._composeOverrideFileName,
            endpoint,
            ports: this.extractPorts(),
            imageUpdatesAvailable: ImageUpdateChecker.INSTANCE.stackHasUpdate(this.name),
        };
    }

    extractPorts() : string[] {
        return stackComposePorts(this.composeYAML, this.composeOverrideYAML, this.composeVariables());
    }

    /**
     * global.env, parsed. The stack list asks once per stack, so it is read at most once a second.
     * @param {DockgeServer} server Server
     * @returns {Record<string, string>} Variables
     */
    protected static globalVariables(server : DockgeServer) : Record<string, string> {
        const now = Date.now();
        if (Stack.globalENVCache && now - Stack.globalENVCache.at < 1000) {
            return Stack.globalENVCache.vars;
        }
        let text = "";
        try {
            text = fs.readFileSync(path.join(server.stacksDir, "global.env"), "utf-8");
        } catch (e) {
            // No global.env
        }
        Stack.globalENVCache = { at: now, vars: dotenv.parse(text) };
        return Stack.globalENVCache.vars;
    }

    /**
     * Variables docker compose substitutes into this stack: global.env, then the stack's .env on top.
     * @param {string} composeENV .env contents to use instead of the saved file
     * @returns {Record<string, string>} Variables
     */
    composeVariables(composeENV? : string) : Record<string, string> {
        return {
            ...Stack.globalVariables(this.server),
            ...dotenv.parse(composeENV ?? this.composeENV),
        };
    }

    /**
     * Get the status of the stack from `docker compose ps --format json`
     */
    async ps() : Promise<object> {
        let res = await childProcessAsync.spawn("docker", this.getComposeOptions("ps", "--format", "json"), {
            cwd: this.path,
            encoding: "utf-8",
        });
        if (!res.stdout) {
            return {};
        }
        return JSON.parse(res.stdout.toString());
    }

    get isManagedByDockge() : boolean {
        return fs.existsSync(this.path) && fs.statSync(this.path).isDirectory();
    }

    get status() : number {
        return this._status;
    }

    get isStarted(): boolean {
        return this._status == RUNNING || this._status == RUNNING_AND_EXITED || this._status == UNHEALTHY;
    }

    get composeArgs(): string[] {
        let options = [ "compose", "-f", path.join(this.path, this._composeFileName), "--project-directory", this.path ];
        return options;
    }

    async isSelfStack(): Promise<boolean> {
        if (!await selfContainerId()) {
            return false;
        }
        try {
            const result = await childProcessAsync.spawn("docker", [ ...this.composeArgs, "ps", "-q" ], {
                cwd: this.path,
                encoding: "utf-8",
            });
            const containerIds = result.stdout?.toString().trim().split("\n").filter(Boolean) || [];
            for (const id of containerIds) {
                if (await isSelfContainer(id)) {
                    return true;
                }
            }
            return false;
        } catch {
            return false;
        }
    }

    async updateData() {
        const services = new Map<string, ServiceData>();

        try {
            const res = await childProcessAsync.spawn("docker", [ ...this.composeArgs, "ps", "--all", "--format", "json" ], {
                cwd: this.path,
                encoding: "utf-8",
            });

            if (!res.stdout) {
                return;
            }

            const lines = res.stdout?.toString().split("\n");

            let runningCount = 0;
            let exitedCount = 0;
            let createdCount = 0;
            let notStartedCount = 0;
            let ignoredRunningCount = 0;
            let ignoredExitedCount = 0;
            let unhealthy = false;
            const cleanExits : string[] = [];
            this._recreateNecessary = false;

            for (let line of lines) {
                if (line !== "") {
                    const serviceInfo = JSON.parse(line);

                    services.set(
                        serviceInfo.Service,
                        {
                            name: serviceInfo.Service,
                            containerName: serviceInfo.Name,
                            image: serviceInfo.Image,
                            state: serviceInfo.State,
                            status: serviceInfo.Status,
                            health: serviceInfo.Health,
                            recreateNecessary: false,
                        }
                    );

                    // Labels is a comma-separated "key=value,key2=value2" string of the
                    // container's actual runtime labels, which includes any custom
                    // `labels:` set on the compose service.
                    const ignoreStatus = String(serviceInfo.Labels ?? "")
                        .split(",")
                        .includes(`${LABEL_STATUS_IGNORE}=true`);

                    if (serviceInfo.State === "running") {
                        if (ignoreStatus) {
                            ignoredRunningCount++;
                        } else {
                            runningCount++;
                        }
                    } else if (serviceInfo.State === "exited") {
                        if (ignoreStatus) {
                            ignoredExitedCount++;
                        } else {
                            exitedCount++;
                            if (serviceInfo.ExitCode === 0) {
                                cleanExits.push(serviceInfo.ID);
                            }
                        }
                    } else if (serviceInfo.State === "created") {
                        createdCount++;
                        if (!ignoreStatus) {
                            notStartedCount++;
                        }
                    }

                    // A stopped container keeps its last health result
                    if (serviceInfo.Health === "unhealthy" && serviceInfo.State === "running" && !ignoreStatus) {
                        unhealthy = true;
                    }
                }
            }

            if (runningCount > 0 && cleanExits.length > 0) {
                exitedCount -= (await finishedOneShots(cleanExits)).length;
            }

            if (runningCount > 0 && exitedCount + notStartedCount > 0) {
                this._status = RUNNING_AND_EXITED;
            } else if (runningCount > 0) {
                this._status = RUNNING;
            } else if (exitedCount > 0) {
                this._status = EXITED;
            } else if (createdCount > 0) {
                this._status = CREATED_STACK;
            } else if (ignoredRunningCount > 0) {
                this._status = RUNNING;
            } else if (ignoredExitedCount > 0) {
                this._status = EXITED;
            } else {
                this._status = UNKNOWN;
            }

            if (unhealthy) {
                this._status = UNHEALTHY;
            }

            this._services = services;
        } catch (e) {
            log.error("updateStackData", e);
        }
    }

    validate() {
        // Check name, allows [a-z][0-9] _ - only
        if (!this.name.match(/^[a-z0-9_-]+$/)) {
            throw new ValidationError("Stack name can only contain [a-z][0-9] _ - only");
        }

        // Check YAML format
        yaml.parse(this.composeYAML);

        // Check override YAML format if it exists
        if (this.composeOverrideYAML && this.composeOverrideYAML.trim() !== "") {
            yaml.parse(this.composeOverrideYAML);
        }

        let lines = this.composeENV.split("\n");

        // Check if the .env is able to pass docker-compose
        // Prevent "setenv: The parameter is incorrect"
        // It only happens when there is one line and it doesn't contain "="
        if (lines.length === 1 && !lines[0].includes("=") && lines[0].length > 0) {
            throw new ValidationError("Invalid .env format");
        }
    }

    get composeYAML() : string {
        if (this._composeYAML === undefined) {
            try {
                this._composeYAML = fs.readFileSync(path.join(this.path, this._composeFileName), "utf-8");
            } catch (e) {
                this._composeYAML = "";
            }
        }
        return this._composeYAML;
    }

    get composeENV() : string {
        if (this._composeENV === undefined) {
            try {
                this._composeENV = fs.readFileSync(path.join(this.path, ".env"), "utf-8");
            } catch (e) {
                this._composeENV = "";
            }
        }
        return this._composeENV;
    }

    get composeOverrideYAML() : string {
        if (this._composeOverrideYAML === undefined) {
            try {
                this._composeOverrideYAML = fs.readFileSync(path.join(this.path, this._composeOverrideFileName), "utf-8");
            } catch (e) {
                this._composeOverrideYAML = "";
            }
        }
        return this._composeOverrideYAML;
    }

    // Expose the chosen override file name to any server-side consumer if needed
    get composeOverrideFileName() : string {
        return this._composeOverrideFileName;
    }

    /**
     * The stack folder. Checked here, where every stack path is built, so a name that is not a plain
     * folder name (`..`, `/`) can't point outside the stacks folder before validate() runs
     * @returns Absolute path inside the stacks folder
     * @throws ValidationError for a name that would leave the stacks folder
     */
    get path() : string {
        const root = path.resolve(this.server.stacksDir);
        const dir = path.resolve(root, this.name);
        if (!dir.startsWith(root + path.sep)) {
            throw new ValidationError("Invalid stack name");
        }
        return dir;
    }

    get fullPath() : string {
        let dir = this.path;

        // Compose up via node-pty
        let fullPathDir;

        // if dir is relative, make it absolute
        if (!path.isAbsolute(dir)) {
            fullPathDir = path.join(process.cwd(), dir);
        } else {
            fullPathDir = dir;
        }
        return fullPathDir;
    }

    /**
     * The stack's files as they are on the disk now (not this object's
     * unsaved content). null: the stack folder or compose file is missing.
     * @returns The files
     */
    async currentFiles() : Promise<StackFiles | null> {
        const read = async (name : string) : Promise<string | null> => {
            try {
                return await fsAsync.readFile(path.join(this.path, name), "utf-8");
            } catch {
                return null;
            }
        };
        const composeYAML = await read(this._composeFileName);
        if (composeYAML === null) {
            return null;
        }
        return {
            composeYAML,
            composeENV: await read(".env"),
            composeOverrideYAML: await read(this._composeOverrideFileName),
        };
    }

    /**
     * Keep a copy of the files on the disk before they change (StackBackup).
     * @param reason Why they change: save, deploy, sync, revert or restore
     * @param skipIfUnchanged No copy when this object's files are the same as the disk's
     */
    async backup(reason : string, skipIfUnchanged = false) : Promise<void> {
        if (!this.isManagedByDockge) {
            return;
        }
        const files = await this.currentFiles();
        if (!files) {
            return;
        }
        // A save that writes the same files changes nothing worth a copy
        if (skipIfUnchanged && files.composeYAML === this.composeYAML
            && (files.composeOverrideYAML ?? "") === this.composeOverrideYAML
            && (this._composeENV === undefined || (files.composeENV ?? "") === this._composeENV)) {
            return;
        }
        await StackBackup.create(this.name, reason, files);
    }

    /**
     * Write a backup's files back. The containers keep running as they are
     * until the next Deploy.
     * @param files The backup's files
     */
    async restoreFiles(files : StackFiles) : Promise<void> {
        this._composeYAML = files.composeYAML;
        this._composeOverrideYAML = files.composeOverrideYAML ?? "";
        this._composeENV = files.composeENV ?? undefined;
        await this.save(false, "restore");
        if (files.composeENV === null) {
            // The backup had no .env: the restored stack has none either
            await fsAsync.rm(path.join(this.path, ".env"), { force: true });
            this._composeENV = undefined;
        }
    }

    /**
     * Save the stack to the disk
     * @param isAdd
     * @param reason Why, for the backup of the files it replaces
     */
    async save(isAdd : boolean, reason = "save") {
        this.validate();

        let dir = this.path;

        // Check if the name is used if isAdd
        if (isAdd) {
            if (await fileExists(dir)) {
                throw new ValidationError("Stack name already exists");
            }

            // Create the stack folder
            try {
                await fsAsync.mkdir(dir, { mode: STACK_DIR_MODE });
            } catch (e) {
                throw permissionError(e, "create the stack folder", dir);
            }
            applyStackOwner(dir);
        } else {
            if (!await fileExists(dir)) {
                throw new ValidationError("Stack not found");
            }
            await this.backup(reason, true);
        }

        // No compose check here: the editor runs "docker compose config" first (compose-validate.ts),
        // blocking Deploy and asking before Save, so "Save anyway" can keep a work-in-progress file

        // Write or overwrite the compose.yaml
        const composePath = path.join(dir, this._composeFileName);
        try {
            fs.writeFileSync(composePath, this.composeYAML);
        } catch (e) {
            throw permissionError(e, "write", composePath);
        }
        applyStackOwner(composePath);

        const overridePath = path.join(dir, this._composeOverrideFileName);

        // Write or overwrite the compose override file
        // If override file is not existing and the composeOverrideYAML is empty, we don't need to write it
        if (await fileExists(overridePath) || this.composeOverrideYAML.trim() !== "") {
            try {
                await fsAsync.writeFile(overridePath, this.composeOverrideYAML);
            } catch (e) {
                throw permissionError(e, "write", overridePath);
            }
            applyStackOwner(overridePath);
        }

        // Write .env file only when the user explicitly provided env content
        if (this._composeENV !== undefined) {
            writeSecretFile(path.join(dir, ".env"), this._composeENV);
        }

        // The images (or their tags) may have changed
        ImageUpdateChecker.INSTANCE.recheckInBackground(this.server, this);
    }

    /**
     * Create missing bind-mount folders before `compose up` (relative ones, and absolute ones under
     * DOCKGE_BIND_ROOTS or the stacks folder), so they belong to
     * Dockge's user (or PUID/PGID) instead of being created as root by the Docker daemon.
     * @param socket When given, each warning is sent to the UI as a toast
     * @returns Warnings for folders that could not be prepared
     */
    prepareBindMounts(socket? : DockgeSocket) : string[] {
        if (!this.isManagedByDockge) {
            return [];
        }
        const warnings = createBindMountDirs(this.path, [ this.composeYAML, this.composeOverrideYAML ],
            this.composeVariables(), this.server.bindRoots);
        for (const msg of warnings) {
            socket?.emitAgent("permissionWarning", { stackName: this.name,
                msg });
        }
        return warnings;
    }

    async deploy(socket : DockgeSocket, forceRecreate = false) : Promise<number> {
        const terminalName = getComposeTerminalName(socket.endpoint, this.name);
        this.prepareBindMounts(socket);
        await this.preparePlatform(socket);
        const extra = forceRecreate ? [ "--force-recreate" ] : [];
        const { exitCode, output } = await Terminal.execWithOutput(this.server, socket, terminalName, "docker", this.getComposeOptions("up", "-d", "--remove-orphans", ...extra), this.path);
        if (exitCode !== 0) {
            throw composeFailure("Failed to deploy, please check the terminal output for more information.", output);
        }
        // Deploy pulls images that weren't present yet
        ImageUpdateChecker.INSTANCE.recheckInBackground(this.server, this);
        return exitCode;
    }

    /**
     * Deploy a transferred stack the way it ran on its source: every container is created (so images are pulled and
     * problems show before the source is removed), but only the given services start.
     * @param socket Client socket
     * @param services Services to start, may be empty
     */
    async deployServices(socket : DockgeSocket, services : string[]) : Promise<void> {
        const terminalName = getComposeTerminalName(socket.endpoint, this.name);
        this.prepareBindMounts(socket);
        await this.preparePlatform(socket);
        const commands = [[ "create" ]];
        if (services.length > 0) {
            commands.push([ "up", "-d", "--no-deps", ...services ]);
        }
        for (const [ command, ...args ] of commands) {
            const { exitCode, output } = await Terminal.execWithOutput(this.server, socket, terminalName, "docker", this.getComposeOptions(command, ...args), this.path);
            if (exitCode !== 0) {
                throw composeFailure("Failed to deploy, please check the terminal output for more information.", output);
            }
        }
        ImageUpdateChecker.INSTANCE.recheckInBackground(this.server, this);
    }

    async delete(socket: DockgeSocket) : Promise<number> {
        const terminalName = getComposeTerminalName(socket.endpoint, this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("down", "--remove-orphans"), this.path);
        if (exitCode !== 0) {
            // "compose down" parses the compose file first, so an invalid file (e.g. a typo saved from
            // the editor) made the stack impossible to delete. Fall back to removing the project's
            // containers and networks by project name, from an empty folder so the broken file is
            // never read.
            exitCode = await this.downByProjectName(socket, terminalName);
            if (exitCode !== 0) {
                throw new Error("Failed to delete, please check the terminal output for more information.");
            }
        }

        // Remove the stack folder
        try {
            await fsAsync.rm(this.path, {
                recursive: true,
                force: true
            });
        } catch (e) {
            // Running as PUID/PGID: app data a container wrote as root (./data) can't be removed by
            // this user, and the containers are already gone, so finish the job as root
            if (!needsRootHelper(e)) {
                throw e;
            }
            try {
                await emptyDirAsRoot(this.path);
                await fsAsync.rm(this.path, {
                    recursive: true,
                    force: true
                });
            } catch (helperError) {
                log.error("stack", `${this.name}: root helper failed: ${helperError}`);
                throw permissionError(e, "remove", this.path);
            }
        }
        ImageUpdateChecker.INSTANCE.forgetStack(this.name);
        await StackBackup.removeAll(this.name);

        return exitCode;
    }

    /**
     * "docker compose -p <project> down --remove-orphans" without reading the stack's compose file.
     * The project is the file's top-level `name:` when it can still be parsed, else the folder name
     * (compose's default).
     * @param socket Socket that receives the terminal output
     * @param terminalName Terminal to stream the output to
     * @returns Exit code of the command
     */
    async downByProjectName(socket : DockgeSocket, terminalName : string) : Promise<number> {
        let projectName = this.name;
        try {
            const name = yaml.parse(this.composeYAML)?.name;
            if (typeof name === "string" && name.trim() !== "") {
                projectName = name.trim();
            }
        } catch (e) {
            // Unparseable file: keep the folder name
        }

        const emptyDir = await fsAsync.mkdtemp(path.join(os.tmpdir(), "dockge-down-"));
        try {
            return await Terminal.exec(this.server, socket, terminalName, "docker", [ "compose", "-p", projectName, "down", "--remove-orphans" ], emptyDir);
        } finally {
            await fsAsync.rm(emptyDir, {
                recursive: true,
                force: true,
            });
        }
    }

    async updateStatus() {
        let statusList = await Stack.getStatusList();
        let status = statusList.get(this.name);

        if (status === EXITED) {
            // At least one container exited. Look closer, as the stack list does: finished one-time containers and
            // services labelled dockge.status.ignore=true don't make a running stack "exited"
            this._status = status;
            await this.updateData();
        } else if (status) {
            this._status = status;
        } else {
            this._status = UNKNOWN;
        }
    }

    /**
     * Checks if a compose file exists in the specified directory.
     * @async
     * @static
     * @param {string} stacksDir - The directory of the stack.
     * @param {string} filename - The name of the directory to check for the compose file.
     * @returns {Promise<boolean>} A promise that resolves to a boolean indicating whether any compose file exists.
     */
    static async composeFileExists(stacksDir : string, filename : string) : Promise<boolean> {
        let filenamePath = path.join(stacksDir, filename);
        // Check if any compose file exists
        for (const filename of acceptedComposeFileNames) {
            let composeFile = path.join(filenamePath, filename);
            if (await fileExists(composeFile)) {
                return true;
            }
        }
        return false;
    }

    static async getStackList(server : DockgeServer, useCacheForManaged = false) : Promise<Map<string, Stack>> {
        let stacksDir = server.stacksDir;
        let stackList : Map<string, Stack>;

        // Use cached stack list?
        if (useCacheForManaged && this.managedStackList.size > 0) {
            stackList = this.managedStackList;
        } else {
            stackList = new Map<string, Stack>();

            // Scan the stacks directory, and get the stack list
            let filenameList = await fsAsync.readdir(stacksDir);

            for (let filename of filenameList) {
                try {
                    // Check if it is a directory
                    let stat = await fsAsync.stat(path.join(stacksDir, filename));
                    if (!stat.isDirectory()) {
                        continue;
                    }
                    // If no compose file exists, skip it
                    if (!await Stack.composeFileExists(stacksDir, filename)) {
                        continue;
                    }
                    let stack = await this.getStack(server, filename);
                    stack._status = CREATED_FILE;
                    stackList.set(filename, stack);
                } catch (e) {
                    if (e instanceof Error) {
                        log.warn("getStackList", `Failed to get stack ${filename}, error: ${e.message}`);
                    }
                }
            }

            // Cache by copying
            this.managedStackList = new Map(stackList);
        }

        // Get status from docker compose ls
        let res = await childProcessAsync.spawn("docker", [ "compose", "ls", "--all", "--format", "json" ], {
            encoding: "utf-8",
        });

        if (!res.stdout) {
            return stackList;
        }

        let composeList = JSON.parse(res.stdout.toString());
        const unhealthyProjects = await this.getUnhealthyProjects();

        for (let composeStack of composeList) {
            let stack = stackList.get(composeStack.Name);

            // This stack probably is not managed by Dockge, but we still want to show it
            if (!stack) {
                // Skip the dockge stack if it is not managed by Dockge
                if (composeStack.Name === "dockge") {
                    continue;
                }
                stack = new Stack(server, composeStack.Name);
                stackList.set(composeStack.Name, stack);
            }

            stack._configFilePath = composeStack.ConfigFiles;

            if (composeStack.Status.startsWith("running")) {
                // No exited containers at all, only the health is left to check ("compose ls" doesn't tell).
                stack._status = unhealthyProjects.has(composeStack.Name) ? UNHEALTHY : RUNNING;
            } else {
                // Fall back to the slower, per-service check so that services labelled
                // dockge.status.ignore=true don't drag the stack's status down (see updateData()).
                await stack.updateData();
            }
        }

        return stackList;
    }

    /**
     * Compose projects with a running container whose health check fails, except services labelled
     * dockge.status.ignore=true. One docker call for all stacks.
     * @returns Project names; none when Docker can't tell
     */
    protected static async getUnhealthyProjects() : Promise<Set<string>> {
        try {
            const res = await childProcessAsync.spawn("docker", [
                "ps", "--filter", "health=unhealthy",
                "--format", `{{.Label "com.docker.compose.project"}}\t{{.Label "${LABEL_STATUS_IGNORE}"}}`,
            ], {
                encoding: "utf-8",
            });
            const rows = (res.stdout?.toString() ?? "").split("\n").map((line) => line.split("\t"));
            return new Set(rows.filter(([ project, ignore ]) => project && ignore?.trim() !== "true").map(([ project ]) => project));
        } catch (e) {
            log.debug("stack", `Could not read unhealthy containers: ${e}`);
            return new Set();
        }
    }

    /**
     * Get the status list, it will be used to update the status of the stacks
     * Not all status will be returned, only the stack that is deployed or created to `docker compose` will be returned
     */
    static async getStatusList() : Promise<Map<string, number>> {
        let statusList = new Map<string, number>();

        let res = await childProcessAsync.spawn("docker", [ "compose", "ls", "--all", "--format", "json" ], {
            encoding: "utf-8",
        });

        if (!res.stdout) {
            return statusList;
        }

        let composeList = JSON.parse(res.stdout.toString());

        for (let composeStack of composeList) {
            statusList.set(composeStack.Name, this.statusConvert(composeStack.Status));
        }

        return statusList;
    }

    /**
     * Convert the status string from `docker compose ls` to the status number
     * Input Example: "exited(1), running(1)"
     * @param status
     */
    static statusConvert(status : string) : number {
        if (status.startsWith("created")) {
            return CREATED_STACK;
        } else if (status.includes("exited")) {
            // If one of the service is exited, we consider the stack is exited
            return EXITED;
        } else if (status.startsWith("running")) {
            // If there is no exited services, there should be only running services
            return RUNNING;
        } else {
            return UNKNOWN;
        }
    }

    static async getStack(server: DockgeServer, stackName: string, skipFSOperations = false) : Promise<Stack> {
        if (!/^[a-z0-9][a-z0-9_-]*$/.test(stackName)) {
            throw new ValidationError("Invalid stack name");
        }
        const root = path.resolve(server.stacksDir);
        const dir = path.resolve(root, stackName);
        if (!dir.startsWith(root + path.sep)) {
            throw new ValidationError("Invalid stack name");
        }

        if (!skipFSOperations) {
            if (!await fileExists(dir) || !(await fsAsync.stat(dir)).isDirectory()) {
                // Maybe it is a stack managed by docker compose directly
                let stackList = await this.getStackList(server, true);
                let stack = stackList.get(stackName);

                if (stack) {
                    return stack;
                } else {
                    // Really not found
                    throw new ValidationError("Stack not found");
                }
            }
        } else {
            //log.debug("getStack", "Skip FS operations");
        }

        let stack : Stack;

        if (!skipFSOperations) {
            stack = new Stack(server, stackName);
        } else {
            stack = new Stack(server, stackName, undefined, undefined, undefined, true);
        }

        stack._status = UNKNOWN;
        stack._configFilePath = path.resolve(dir);
        return stack;
    }

    getComposeOptions(command : string, ...extraOptions : string[]) {
        return [ "compose", ...this.composeGlobalOptions(), command, ...extraOptions ];
    }

    /**
     * `docker compose` options before the command: the env files, and the
     * generated platform file (platform.ts) when there is one.
     * @param withPlatformFile Add .dockge.platform.yaml if it exists
     * @returns The options
     */
    composeGlobalOptions(withPlatformFile = true) : string[] {
        //--env-file ./../global.env --env-file .env
        const options : string[] = [];
        if (fs.existsSync(path.join(this.server.stacksDir, "global.env"))) {
            options.push("--env-file", "../global.env");
            if (fs.existsSync(path.join(this.path, ".env"))) {
                options.push("--env-file", "./.env");
            }
        }
        if (withPlatformFile && fs.existsSync(path.join(this.path, PLATFORM_OVERRIDE_FILE))) {
            // -f turns off compose's own loading of the override file: name it too
            options.push("-f", this._composeFileName);
            if (fs.existsSync(path.join(this.path, this._composeOverrideFileName))) {
                options.push("-f", this._composeOverrideFileName);
            }
            options.push("-f", PLATFORM_OVERRIDE_FILE);
        }
        return options;
    }

    /** @returns The stack's platform mode: x-dockge.platform, else the node default */
    async getPlatformMode() : Promise<PlatformMode> {
        return getStackPlatformMode(this.composeYAML) ?? (await getPlatformSettings()).defaultMode;
    }

    /**
     * Decide each service's platform and write (or remove) .dockge.platform.yaml.
     * When a platform needs emulation the host lacks, install it if the node
     * allows that, else warn. Never blocks the action: compose reports real errors.
     * @param socket Gets the install output in the stack's terminal, and warnings
     * @param dryRun Only work it out (Check platforms): write nothing, install nothing
     * @returns What was decided
     */
    async preparePlatform(socket? : DockgeSocket, dryRun = false) : Promise<PreparedPlatform> {
        const mode = await this.getPlatformMode();
        const result : PreparedPlatform = {
            mode,
            hostPlatform: "",
            decisions: [],
            foreignPlatforms: [],
        };
        if (!this.isManagedByDockge) {
            return result;
        }
        try {
            result.hostPlatform = await getHostPlatform();
            if (mode === "native") {
                if (!dryRun) {
                    await writeOverride(this.path, null);
                }
                return result;
            }

            // The resolved services (variables filled in), without the old platform file
            const res = await childProcessAsync.spawn("docker", [ "compose", ...this.composeGlobalOptions(false), "config", "--format", "json" ], {
                cwd: this.path,
                encoding: "utf-8",
                timeout: 60000,
            });
            const config = JSON.parse(res.stdout?.toString() || "{}");

            // Services with their own platform: (in compose.yaml or the override file)
            const userPlatforms = new Set<string>();
            for (const text of [ this.composeYAML, this.composeOverrideYAML ]) {
                try {
                    for (const [ name, svc ] of Object.entries(yaml.parse(text)?.services || {})) {
                        if (svc && typeof svc === "object" && "platform" in svc) {
                            userPlatforms.add(name);
                        }
                    }
                } catch {
                    // compose config above already read it
                }
            }

            result.decisions = await resolvePlatforms(config.services || {}, mode, result.hostPlatform, userPlatforms);
            const hostArch = result.hostPlatform.split("/")[1];
            result.foreignPlatforms = [ ...new Set(result.decisions.map((d) => normalizePlatform(d.platform))) ]
                .filter((p) => p.split("/")[1] !== hostArch);
            if (dryRun) {
                return result;
            }

            await writeOverride(this.path, result.decisions.length === 0 ? null : buildOverrideYAML(mode, result.hostPlatform, result.decisions));
            for (const d of result.decisions) {
                log.info("platform", `[${this.name}] ${d.service}: ${d.platform} (${d.reason})`);
            }
            if (result.foreignPlatforms.length > 0) {
                await this.ensureEmulation(result.foreignPlatforms, socket);
            }
        } catch (e) {
            log.warn("platform", `[${this.name}] cannot prepare platforms: ${e instanceof Error ? e.message : e}`);
            if (dryRun) {
                throw e;
            }
        }
        return result;
    }

    /**
     * Make sure the host can run these platforms (QEMU via tonistiigi/binfmt).
     * @param platforms Platforms other than the host's
     * @param socket For the terminal output and warnings
     */
    protected async ensureEmulation(platforms : string[], socket? : DockgeSocket) {
        const warn = (msg : string) => {
            log.warn("platform", `[${this.name}] ${msg}`);
            socket?.emitAgent("permissionWarning", { stackName: this.name,
                msg });
        };
        let status : EmulationStatus;
        try {
            status = await getEmulationStatus();
        } catch (e) {
            warn(`Cannot check emulation for ${platforms.join(", ")}: ${e instanceof Error ? e.message : e}`);
            return;
        }
        const missing = platforms.filter((p) => !status.supported.some((s) => s.split("/")[1] === p.split("/")[1]));
        if (missing.length === 0) {
            return;
        }
        if (!(await getPlatformSettings()).autoInstallEmulation) {
            warn(`Needs emulation for ${missing.join(", ")}, which this host lacks. Install it in Settings → Platform.`);
            return;
        }
        if (status.foreignHandlers.length > 0) {
            warn(`Needs emulation for ${missing.join(", ")}, but the host has other binfmt handlers (${status.foreignHandlers.join(", ")}), so QEMU is not installed automatically. Install it in Settings → Platform if you want it.`);
            return;
        }
        log.info("platform", `[${this.name}] installing QEMU emulation for ${missing.join(", ")}`);
        if (socket) {
            await Terminal.exec(this.server, socket, getComposeTerminalName(socket.endpoint, this.name), "docker", binfmtInstallArgs(missing), this.path);
        } else {
            await childProcessAsync.spawn("docker", binfmtInstallArgs(missing), { encoding: "utf-8",
                timeout: 300000 });
        }
    }

    async update(socket: DockgeSocket) {
        const terminalName = getComposeTerminalName(socket.endpoint, this.name);
        // Before the pull, so it pulls each service's chosen platform
        await this.preparePlatform(socket);
        const pull = await Terminal.execWithOutput(this.server, socket, terminalName, "docker", this.getComposeOptions("pull"), this.path);
        let exitCode = pull.exitCode;
        if (exitCode !== 0) {
            throw composeFailure("Failed to pull, please check the terminal output for more information.", pull.output);
        }
        // The pulled images are now the registry's: clear the stack's "update available"
        ImageUpdateChecker.INSTANCE.recheckInBackground(this.server, this);

        await this.updateStatus();
        log.debug("update", "Status: " + this.status);
        let upArgs = [ "--remove-orphans" ];
        if (this.status !== RUNNING) {
            const services = (await this.servicesByUse()).inUse;
            // If the stack is not running, we don't need to restart it
            if (services.length === 0) {
                return exitCode;
            }
            // Partly stopped: a stopped service stays stopped, also when a running one depends on it
            upArgs = [ "--no-deps", ...services ];
        }

        this.prepareBindMounts(socket);
        const up = await Terminal.execWithOutput(this.server, socket, terminalName, "docker", this.getComposeOptions("up", "-d", ...upArgs), this.path);
        exitCode = up.exitCode;
        if (exitCode !== 0) {
            throw composeFailure("Failed to restart, please check the terminal output for more information.", up.output);
        }

        // After a successful pull + up, the previous image becomes dangling
        // (untagged). Remove those leftovers so old versions don't pile up.
        await this.pruneDanglingImages();

        return exitCode;
    }

    /**
     * Splits the stack's services by whether they are in use: those with a container that is up, plus (in a stack that
     * has any up) finished one-time jobs, so that a migration also runs on an update or a transfer
     * @returns Service names. "stopped" has the other services that have a container; both are empty without containers
     */
    async servicesByUse() : Promise<{ inUse : string[], stopped : string[] }> {
        const res = await childProcessAsync.spawn("docker", this.getComposeOptions("ps", "--all", "--format", "json"), {
            cwd: this.path,
            encoding: "utf-8",
        });
        const containers = (res.stdout?.toString() ?? "").split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line));
        const up = containers.filter((c) => [ "running", "restarting", "paused" ].includes(c.State));
        const cleanExits = up.length === 0 ? [] : containers.filter((c) => c.State === "exited" && c.ExitCode === 0).map((c) => c.ID);
        const finished = cleanExits.length > 0 ? await finishedOneShots(cleanExits) : [];
        const inUse = new Set<string>(containers.filter((c) => up.includes(c) || finished.includes(c.ID)).map((c) => c.Service));
        const stopped = new Set<string>(containers.map((c) => c.Service).filter((service) => !inUse.has(service)));
        return {
            inUse: [ ...inUse ],
            stopped: [ ...stopped ],
        };
    }

    /**
     * Remove dangling (untagged) images left behind after pulling a newer
     * version of an image. This only removes images that are no longer
     * referenced by any tag or container, so running stacks are never affected.
     */
    async pruneDanglingImages() {
        try {
            await childProcessAsync.spawn("docker", [ "image", "prune", "-f" ], {
                encoding: "utf-8",
                timeout: TIMEOUT_PRUNE,
            });
        } catch (e) {
            log.warn("pruneDanglingImages", `Failed to prune dangling images: ${e instanceof Error ? e.message : "unknown error"}`);
        }
    }

    async start(socket: DockgeSocket) {
        const terminalName = getComposeTerminalName(socket.endpoint, this.name);
        this.prepareBindMounts(socket);
        await this.preparePlatform(socket);
        const { exitCode, output } = await Terminal.execWithOutput(this.server, socket, terminalName, "docker", this.getComposeOptions("up", "-d", "--remove-orphans"), this.path);
        if (exitCode !== 0) {
            throw composeFailure("Failed to start, please check the terminal output for more information.", output);
        }
        return exitCode;
    }

    async stop(socket: DockgeSocket) : Promise<number> {
        const terminalName = getComposeTerminalName(socket.endpoint, this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("stop"), this.path);
        if (exitCode !== 0) {
            throw new Error("Failed to stop, please check the terminal output for more information.");
        }
        return exitCode;
    }

    async restart(socket: DockgeSocket) : Promise<number> {
        const terminalName = getComposeTerminalName(socket.endpoint, this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("restart"), this.path);
        if (exitCode !== 0) {
            throw new Error("Failed to restart, please check the terminal output for more information.");
        }
        return exitCode;
    }

    async down(socket: DockgeSocket) : Promise<number> {
        const terminalName = getComposeTerminalName(socket.endpoint, this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", this.getComposeOptions("down"), this.path);
        if (exitCode !== 0) {
            throw new Error("Failed to down, please check the terminal output for more information.");
        }
        return exitCode;
    }

    async joinCombinedTerminal(socket: DockgeSocket) {
        const terminalName = getCombinedTerminalName(socket.endpoint, this.name);
        const terminal = Terminal.getOrCreateTerminal(this.server, terminalName, "docker", this.getComposeOptions("logs", "-f", "--tail", "100"), this.path);
        terminal.enableKeepAlive = true;
        terminal.rows = COMBINED_TERMINAL_ROWS;
        terminal.cols = COMBINED_TERMINAL_COLS;
        terminal.join(socket);
        terminal.start();
    }

    async leaveCombinedTerminal(socket: DockgeSocket) {
        const terminalName = getCombinedTerminalName(socket.endpoint, this.name);
        const terminal = Terminal.getTerminal(terminalName);
        if (terminal) {
            terminal.leave(socket);
        }
    }

    async joinContainerTerminal(socket: DockgeSocket, serviceName: string, shell : string = "sh", index: number = 0) {
        const terminalName = getContainerExecTerminalName(socket.endpoint, this.name, serviceName, shell, index);
        let terminal = Terminal.getTerminal(terminalName);

        if (!terminal) {
            terminal = new InteractiveTerminal(this.server, terminalName, "docker", this.getComposeOptions("exec", serviceName, shell), this.path);
            terminal.rows = TERMINAL_ROWS;
            log.debug("joinContainerTerminal", "Terminal created");
        }

        terminal.join(socket);
        terminal.start();
    }

    async getServiceStatusList() {
        let statusList = new Map<string, Array<object>>();

        try {
            // A stack not managed by Dockge (e.g. one listed by `docker compose ls` from another
            // Dockge instance on the same host) has no folder under stacksDir, and spawning with a
            // missing cwd fails with ENOENT. Query it by project name instead.
            // --all keeps stopped services in the list, so a stopped service
            // shows "exited" rather than "N/A".
            let res = this.isManagedByDockge
                ? await childProcessAsync.spawn("docker", this.getComposeOptions("ps", "--all", "--format", "json"), {
                    cwd: this.path,
                    encoding: "utf-8",
                })
                : await childProcessAsync.spawn("docker", [ "compose", "-p", this.name, "ps", "--all", "--format", "json" ], {
                    encoding: "utf-8",
                });

            if (Stack.statusErrors.delete(this.name)) {
                log.info("getServiceStatusList", `${this.name}: status available again`);
            }

            if (!res.stdout) {
                return statusList;
            }

            let lines = res.stdout?.toString().split("\n");

            const addLine = (obj: { Service: string, State: string, Name: string, Health: string, Labels?: string }) => {
                // --all also lists one-off `docker compose run` containers
                // under the service's name; they are not the service.
                if (/(^|,)com\.docker\.compose\.oneoff=True(,|$)/.test(obj.Labels ?? "")) {
                    return;
                }
                if (!statusList.has(obj.Service)) {
                    statusList.set(obj.Service, []);
                }
                statusList.get(obj.Service)?.push({
                    status: obj.Health || obj.State,
                    name: obj.Name
                });
            };

            for (let line of lines) {
                try {
                    let obj = JSON.parse(line);
                    if (obj instanceof Array) {
                        obj.forEach(addLine);
                    } else {
                        addLine(obj);
                    }
                } catch (e) {
                }
            }

            return statusList;
        } catch (e) {
            // The UI polls this every few seconds: log a broken stack once, and again only when the
            // error changes, as one readable line instead of a stack trace per poll
            const stderr = ((e as { stderr?: string | Buffer }).stderr ?? "").toString().trim();
            const message = stderr || (e instanceof Error ? e.message : String(e));
            if (Stack.statusErrors.get(this.name) !== message) {
                Stack.statusErrors.set(this.name, message);
                log.error("getServiceStatusList", `${this.name}: ${message}`);
            }
            return statusList;
        }
    }

    async startService(socket: DockgeSocket, serviceName: string) {
        const terminalName = getComposeTerminalName(socket.endpoint, this.name);
        this.prepareBindMounts(socket);
        const { exitCode, output } = await Terminal.execWithOutput(this.server, socket, terminalName, "docker", this.getComposeOptions("up", "-d", serviceName), this.path);
        if (exitCode !== 0) {
            throw composeFailure(`Failed to start service ${serviceName}, please check logs for more information.`, output);
        }

        return exitCode;
    }

    async stopService(socket: DockgeSocket, serviceName: string): Promise<number> {
        const terminalName = getComposeTerminalName(socket.endpoint, this.name);
        const exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", [ "compose", "stop", serviceName ], this.path);
        if (exitCode !== 0) {
            throw new Error(`Failed to stop service ${serviceName}, please check logs for more information.`);
        }

        return exitCode;
    }

    async restartService(socket: DockgeSocket, serviceName: string): Promise<number> {
        const terminalName = getComposeTerminalName(socket.endpoint, this.name);
        const exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", [ "compose", "restart", serviceName ], this.path);
        if (exitCode !== 0) {
            throw new Error(`Failed to restart service ${serviceName}, please check logs for more information.`);
        }

        return exitCode;
    }
}
