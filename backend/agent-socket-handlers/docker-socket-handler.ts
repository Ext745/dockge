import { AgentSocketHandler } from "../agent-socket-handler";
import { DockgeServer } from "../dockge-server";
import { callbackError, callbackResult, checkLogin, DockgeSocket, fileExists, ValidationError } from "../util-server";
import { Stack } from "../stack";
import { AgentSocket } from "../../common/agent-socket";
import { scanStack, scanAllStacks, syncComposeFile } from "../compose-version-sync";
import { VersionSyncHistoryService } from "../version-sync-history-service";
import { promises as fsAsync } from "fs";
import path from "path";
import AdmZip from "adm-zip";
import { findPortConflicts } from "../port-conflicts";
import { validateCompose } from "../compose-validate";
import { archiveFormat, createStackArchive, extractTarGz, restoreStackData } from "../stack-transfer";
import { removeDir } from "../root-helper";
import { ImageUpdateChecker } from "../image-update-checker";
import { Settings } from "../settings";
import { RegistryLogins } from "../registry-login";
import { networkOverview } from "../network-overview";
import { StackBackup } from "../stack-backup";
import { getEmulationStatus, getHostPlatform, getPlatformSettings, installEmulation, isPlatformMode, setPlatformSettings, testPlatform, uninstallEmulation } from "../platform";

/**
 * Answer a failed registry login or logout. Docker's error text goes as plain text: the client would
 * read characters such as @ or { in it as translation syntax.
 * @param error The error
 * @param callback The callback of the event
 */
function registryLoginError(error : unknown, callback : unknown) {
    if (error instanceof ValidationError) {
        callbackError(error, callback);
    } else {
        callbackResult({
            ok: false,
            msg: error instanceof Error ? error.message : String(error),
        }, callback);
    }
}

export class DockerSocketHandler extends AgentSocketHandler {
    create(socket : DockgeSocket, server : DockgeServer, agentSocket : AgentSocket) {
        // Do not call super.create()

        agentSocket.on("deployStack", async (name : unknown, composeYAML : unknown, composeENV : unknown, composeOverrideYAML : unknown, isAdd : unknown, callback) => {
            try {
                checkLogin(socket);
                const stack = await this.saveStack(server, name, composeYAML, composeENV, composeOverrideYAML, isAdd, "deploy");
                await stack.deploy(socket);
                server.sendStackList();
                callbackResult({
                    ok: true,
                    msg: "Deployed",
                    msgi18n: true,
                }, callback);
                stack.joinCombinedTerminal(socket);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("saveStack", async (name : unknown, composeYAML : unknown, composeENV : unknown, composeOverrideYAML : unknown, isAdd : unknown, callback) => {
            try {
                checkLogin(socket);
                await this.saveStack(server, name, composeYAML, composeENV, composeOverrideYAML, isAdd);
                callbackResult({
                    ok: true,
                    msg: "Saved",
                    msgi18n: true,
                }, callback);
                server.sendStackList();
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Export a Dockge-managed stack folder as a zip (base64) so it can be
        // transferred to another node.
        agentSocket.on("exportStack", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);
                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                const stack = await Stack.getStack(server, stackName);
                if (!stack.isManagedByDockge) {
                    throw new ValidationError("Only Dockge-managed stacks can be transferred.");
                }

                // Stops the stack for a consistent copy, dumps named volumes and bind mounts outside
                // the stack folder, then packs it all (ownership kept) into a .tar.gz. The caller
                // (transferStack) restarts the source if the transfer later fails and it was running.
                // Before the export stops them
                const { inUse, stopped } = await stack.servicesByUse();
                const { contentBuffer, runningServices, manifest } = await createStackArchive(server, stack);

                callbackResult({
                    ok: true,
                    stackName: stack.name,
                    contentBase64: contentBuffer.toString("base64"),
                    wasRunning: runningServices.length > 0,
                    runningServices,
                    // Only when the target shouldn't simply start everything
                    ...(inUse.length === 0 || stopped.length > 0 ? { startServices: inUse } : {}),
                    volumes: manifest.volumes.length,
                    externalMounts: manifest.external.length,
                    skipped: manifest.skipped,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Import a stack zip (base64) onto this node, optionally deploying it.
        // Used as the receiving end of a node-to-node transfer.
        agentSocket.on("importStack", async (stackName : unknown, contentBase64 : unknown, deploy : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string" || typeof(contentBase64) !== "string") {
                    throw new ValidationError("Invalid import request");
                }
                if (!/^[a-z0-9][a-z0-9_-]*$/.test(stackName)) {
                    throw new ValidationError("Invalid stack name");
                }

                // "deploy" is true, or { startServices } to start only those (nodes on 2.14.0 or older take that as true)
                const startServices = typeof deploy === "object" && deploy !== null ? (deploy as { startServices? : unknown }).startServices : undefined;
                if (startServices !== undefined && !(Array.isArray(startServices)
                    && startServices.every((s) => typeof s === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(s)))) {
                    throw new ValidationError("Invalid list of services to start");
                }

                const targetDir = path.join(server.stacksDir, stackName);
                if (await fileExists(targetDir)) {
                    throw new ValidationError("A stack with this name already exists on the target node.");
                }

                const buf = Buffer.from(contentBase64, "base64");
                const root = path.resolve(targetDir);
                await fsAsync.mkdir(root, { recursive: true });

                let notes : string[] = [];
                try {
                    const format = archiveFormat(buf);
                    if (format === "tar.gz") {
                        // Current format: the stack folder plus its named volumes and bind mounts
                        // outside the folder. tar refuses absolute paths and ".." entries, so
                        // extraction stays inside root; restoreStackData then recreates the volumes
                        // and outside mounts, never overwriting data already on this node.
                        const extractNotes = await extractTarGz(buf, root);
                        notes = [ ...extractNotes, ...await restoreStackData(server, root) ];
                    } else if (format === "zip") {
                        // Archive from an older Dockge node (stack folder only). Extract each entry
                        // manually with zip-slip protection so a malicious archive cannot write
                        // outside the stack folder.
                        const zip = new AdmZip(buf);
                        for (const entry of zip.getEntries()) {
                            const entryPath = path.resolve(root, entry.entryName);
                            if (entryPath !== root && !entryPath.startsWith(root + path.sep)) {
                                throw new ValidationError(`Unsafe path in archive: ${entry.entryName}`);
                            }

                            if (entry.isDirectory) {
                                await fsAsync.mkdir(entryPath, { recursive: true });
                            } else {
                                await fsAsync.mkdir(path.dirname(entryPath), { recursive: true });
                                await fsAsync.writeFile(entryPath, entry.getData());
                            }
                        }
                    } else {
                        throw new ValidationError("Unknown transfer archive format");
                    }
                } catch (extractError) {
                    // A rejected (e.g. zip-slip) or otherwise failed
                    // extraction can leave a partial folder behind - remove
                    // it so it doesn't block a retry of this import via the
                    // "already exists on target node" check above.
                    await removeDir(root);
                    throw extractError;
                }

                server.sendStackList();

                if (Boolean(deploy)) {
                    const stack = await Stack.getStack(server, stackName);
                    try {
                        if (startServices) {
                            await stack.deployServices(socket, startServices);
                        } else {
                            await stack.deploy(socket);
                        }
                        server.sendStackList();
                        stack.joinCombinedTerminal(socket);
                    } catch (deployError) {
                        // Deploy failed after extraction: `docker compose up`
                        // may have already created containers/networks before
                        // failing to start them (e.g. a port clash with the
                        // target node), so tear those down with the same
                        // "compose down" path used by a normal stack delete
                        // before removing the folder - otherwise the target
                        // node is left with both an orphaned container and a
                        // stack folder blocking any retry of this import.
                        try {
                            await stack.delete(socket);
                        } catch {
                            // Best-effort: if compose down also fails, still
                            // fall back to removing the folder so a retry
                            // isn't blocked by the "already exists" check.
                            await removeDir(root);
                        }
                        server.sendStackList();
                        throw deployError;
                    }
                }

                callbackResult({
                    ok: true,
                    msg: "Stack imported.",
                    stackName,
                    notes,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Registry logins of this host, without their secrets
        agentSocket.on("getRegistryLogins", async (callback) => {
            try {
                checkLogin(socket);
                callbackResult({
                    ok: true,
                    logins: await RegistryLogins.list(),
                    configDir: RegistryLogins.configDir(),
                    source: RegistryLogins.source,
                    writable: await RegistryLogins.writable(),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("addRegistryLogin", async (registry : unknown, username : unknown, token : unknown, callback) => {
            try {
                checkLogin(socket);
                await RegistryLogins.login(registry, username, token);
                callbackResult({
                    ok: true,
                    msg: "registryLoginSaved",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                registryLoginError(e, callback);
            }
        });

        agentSocket.on("removeRegistryLogin", async (registry : unknown, callback) => {
            try {
                checkLogin(socket);
                await RegistryLogins.logout(registry);
                callbackResult({
                    ok: true,
                    msg: "registryLoginRemoved",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                registryLoginError(e, callback);
            }
        });

        // Ports the edited stack would publish that another stack or a running container already uses
        agentSocket.on("checkPortConflicts", async (name : unknown, composeYAML : unknown, composeENV : unknown, composeOverrideYAML : unknown, callback) => {
            try {
                checkLogin(socket);
                if (typeof(name) !== "string" || typeof(composeYAML) !== "string" || typeof(composeENV) !== "string" || typeof(composeOverrideYAML) !== "string") {
                    throw new ValidationError("Invalid arguments");
                }
                callbackResult({
                    ok: true,
                    conflicts: await findPortConflicts(server, name, composeYAML, composeENV, composeOverrideYAML),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Whether the edited (unsaved) compose files are valid, per "docker compose config"
        agentSocket.on("validateCompose", async (name : unknown, composeYAML : unknown, composeENV : unknown, composeOverrideYAML : unknown, callback) => {
            try {
                checkLogin(socket);
                if (typeof(name) !== "string" || typeof(composeYAML) !== "string" || typeof(composeENV) !== "string" || typeof(composeOverrideYAML) !== "string") {
                    throw new ValidationError("Invalid arguments");
                }
                callbackResult({
                    ok: true,
                    ...await validateCompose(server, name, composeYAML, composeENV, composeOverrideYAML),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("deleteStack", async (name : unknown, callback) => {
            try {
                checkLogin(socket);
                if (typeof(name) !== "string") {
                    throw new ValidationError("Name must be a string");
                }
                const stack = await Stack.getStack(server, name);

                try {
                    await stack.delete(socket);
                } catch (e) {
                    server.sendStackList();
                    throw e;
                }

                server.sendStackList();
                callbackResult({
                    ok: true,
                    msg: "Deleted",
                    msgi18n: true,
                }, callback);

            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("getStack", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                const stack = await Stack.getStack(server, stackName);

                if (stack.isManagedByDockge) {
                    stack.joinCombinedTerminal(socket);
                }

                callbackResult({
                    ok: true,
                    stack: await stack.toJSON(socket.endpoint),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // requestStackList
        agentSocket.on("requestStackList", async (callback) => {
            try {
                checkLogin(socket);
                server.sendStackList();
                callbackResult({
                    ok: true,
                    msg: "Updated",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // startStack
        agentSocket.on("startStack", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                const stack = await Stack.getStack(server, stackName);
                await stack.start(socket);
                callbackResult({
                    ok: true,
                    msg: "Started",
                    msgi18n: true,
                }, callback);
                server.sendStackList();

                stack.joinCombinedTerminal(socket);

            } catch (e) {
                callbackError(e, callback);
            }
        });

        // stopStack
        agentSocket.on("stopStack", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                const stack = await Stack.getStack(server, stackName);
                await stack.stop(socket);
                callbackResult({
                    ok: true,
                    msg: "Stopped",
                    msgi18n: true,
                }, callback);
                server.sendStackList();

                stack.leaveCombinedTerminal(socket);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // restartStack
        agentSocket.on("restartStack", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                const stack = await Stack.getStack(server, stackName);
                await stack.restart(socket);
                callbackResult({
                    ok: true,
                    msg: "Restarted",
                    msgi18n: true,
                }, callback);
                server.sendStackList();
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // updateStack
        agentSocket.on("updateStack", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                const stack = await Stack.getStack(server, stackName);
                await stack.update(socket);
                callbackResult({
                    ok: true,
                    msg: "Updated",
                    msgi18n: true,
                }, callback);
                server.sendStackList();
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // down stack
        agentSocket.on("downStack", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                const stack = await Stack.getStack(server, stackName);
                await stack.down(socket);
                callbackResult({
                    ok: true,
                    msg: "Downed",
                    msgi18n: true,
                }, callback);
                server.sendStackList();
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Services status
        agentSocket.on("serviceStatusList", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                const stack = await Stack.getStack(server, stackName, true);
                const serviceStatusList = Object.fromEntries(await stack.getServiceStatusList());
                callbackResult({
                    ok: true,
                    serviceStatusList,
                    imageUpdates: ImageUpdateChecker.INSTANCE.serviceUpdates(stackName),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // When this node last checked its stacks' images for updates, and whether it checks at all
        agentSocket.on("imageUpdateStatus", async (callback) => {
            try {
                checkLogin(socket);
                callbackResult({
                    ok: true,
                    enabled: await ImageUpdateChecker.isEnabled(),
                    intervalHours: await ImageUpdateChecker.intervalHours(),
                    lastCheckedAt: ImageUpdateChecker.INSTANCE.lastCheckedAt,
                    lastSummary: ImageUpdateChecker.INSTANCE.lastSummary,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Turn this node's image update checks on/off and set how often they run
        agentSocket.on("setImageUpdateSettings", async (enabled : unknown, intervalHours : unknown, callback) => {
            try {
                checkLogin(socket);
                if (typeof enabled !== "boolean") {
                    throw new ValidationError("enabled must be a boolean");
                }
                if (typeof intervalHours !== "number" || !Number.isInteger(intervalHours) || intervalHours < 1 || intervalHours > 168) {
                    throw new ValidationError("Check interval must be 1 to 168 hours");
                }
                await Settings.set("imageUpdateCheck", enabled, "imageUpdates");
                await Settings.set("imageUpdateCheckInterval", intervalHours, "imageUpdates");
                if (!enabled) {
                    ImageUpdateChecker.INSTANCE.clear();
                    await server.sendStackList(true);
                }
                callbackResult({
                    ok: true,
                    msg: "Saved",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Check every stack's images against their registries now
        agentSocket.on("checkImageUpdates", async (callback) => {
            try {
                checkLogin(socket);
                if (!await ImageUpdateChecker.isEnabled()) {
                    throw new ValidationError("Image update checks are turned off on this node");
                }
                const summary = await ImageUpdateChecker.INSTANCE.checkAll(server);
                await server.sendStackList(true);
                callbackResult({
                    ok: true,
                    ...summary,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Docker stats
        agentSocket.on("dockerStats", async (callback) => {
            try {
                checkLogin(socket);

                const dockerStats = Object.fromEntries(await server.getDockerStats());
                callbackResult({
                    ok: true,
                    dockerStats,
                }, callback);
                server.sendStackList();
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Start a service
        agentSocket.on("startService", async (stackName: unknown, serviceName: unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof (stackName) !== "string" || typeof (serviceName) !== "string") {
                    throw new ValidationError("Stack name and service name must be strings");
                }

                const stack = await Stack.getStack(server, stackName);
                await stack.startService(socket, serviceName);
                stack.joinCombinedTerminal(socket); // Ensure the combined terminal is joined
                callbackResult({
                    ok: true,
                    msg: "Service " + serviceName + " started"
                }, callback);
                server.sendStackList();
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Stop a service
        agentSocket.on("stopService", async (stackName: unknown, serviceName: unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof (stackName) !== "string" || typeof (serviceName) !== "string") {
                    throw new ValidationError("Stack name and service name must be strings");
                }

                const stack = await Stack.getStack(server, stackName);
                await stack.stopService(socket, serviceName);
                callbackResult({
                    ok: true,
                    msg: "Service " + serviceName + " stopped"
                }, callback);
                server.sendStackList();
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("restartService", async (stackName: unknown, serviceName: unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof stackName !== "string" || typeof serviceName !== "string") {
                    throw new Error("Invalid stackName or serviceName");
                }

                const stack = await Stack.getStack(server, stackName, true);
                await stack.restartService(socket, serviceName);
                callbackResult({
                    ok: true,
                    msg: "Service " + serviceName + " restarted"
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // CPU platform and QEMU emulation of this node (platform.ts)
        agentSocket.on("platformInfo", async (callback) => {
            try {
                checkLogin(socket);
                callbackResult({
                    ok: true,
                    hostPlatform: await getHostPlatform(),
                    settings: await getPlatformSettings(),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("platformEmulationStatus", async (callback) => {
            try {
                checkLogin(socket);
                callbackResult({
                    ok: true,
                    status: await getEmulationStatus(),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("platformSetSettings", async (input : unknown, callback) => {
            try {
                checkLogin(socket);
                if (typeof(input) !== "object" || input === null) {
                    throw new ValidationError("Invalid settings");
                }
                const data = input as Record<string, unknown>;
                await setPlatformSettings({
                    defaultMode: isPlatformMode(data.defaultMode) ? data.defaultMode : undefined,
                    autoInstallEmulation: typeof(data.autoInstallEmulation) === "boolean" ? data.autoInstallEmulation : undefined,
                });
                callbackResult({
                    ok: true,
                    msg: "Saved",
                    msgi18n: true,
                    settings: await getPlatformSettings(),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("platformInstallEmulation", async (platforms : unknown, callback) => {
            try {
                checkLogin(socket);
                if (!Array.isArray(platforms) || platforms.length === 0 || !platforms.every((p) => typeof(p) === "string" && /^[a-z0-9/]+$/.test(p))) {
                    throw new ValidationError("Invalid platform list");
                }
                const output = await installEmulation(platforms as string[]);
                callbackResult({
                    ok: true,
                    msg: "emulationInstalled",
                    msgi18n: true,
                    output,
                    status: await getEmulationStatus(),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("platformUninstallEmulation", async (emulators : unknown, callback) => {
            try {
                checkLogin(socket);
                if (!Array.isArray(emulators) || !emulators.every((e) => typeof(e) === "string")) {
                    throw new ValidationError("Invalid emulator list");
                }
                const output = await uninstallEmulation(emulators as string[]);
                callbackResult({
                    ok: true,
                    msg: "emulationRemoved",
                    msgi18n: true,
                    output,
                    status: await getEmulationStatus(),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("platformTest", async (platform : unknown, callback) => {
            try {
                checkLogin(socket);
                if (typeof(platform) !== "string" || !/^linux\/[a-z0-9]+(\/v[0-9])?$/.test(platform)) {
                    throw new ValidationError("Invalid platform");
                }
                callbackResult({
                    ok: true,
                    result: await testPlatform(platform),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // What Deploy would choose for each service; writes and installs nothing
        agentSocket.on("stackPlatformPreview", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);
                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }
                const stack = await Stack.getStack(server, stackName);
                callbackResult({
                    ok: true,
                    preview: await stack.preparePlatform(undefined, true),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // The backups of a stack's files (StackBackup), newest first
        agentSocket.on("getStackBackups", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);
                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }
                callbackResult({
                    ok: true,
                    backups: await StackBackup.list(stackName),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // The files of one backup
        agentSocket.on("getStackBackup", async (stackName : unknown, id : unknown, callback) => {
            try {
                checkLogin(socket);
                if (typeof(stackName) !== "string" || typeof(id) !== "number") {
                    throw new ValidationError("Stack name must be a string and id a number");
                }
                callbackResult({
                    ok: true,
                    backup: await StackBackup.get(stackName, id),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Write a backup's files back (the current files are backed up first).
        // The containers change only at the next Deploy.
        agentSocket.on("restoreStackBackup", async (stackName : unknown, id : unknown, callback) => {
            try {
                checkLogin(socket);
                if (typeof(stackName) !== "string" || typeof(id) !== "number") {
                    throw new ValidationError("Stack name must be a string and id a number");
                }
                const stack = await Stack.getStack(server, stackName);
                if (!stack.isManagedByDockge) {
                    throw new ValidationError("Stack not found");
                }
                await stack.restoreFiles(await StackBackup.get(stack.name, id));
                server.sendStackList();
                callbackResult({
                    ok: true,
                    msg: "backupRestored",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("scanVersionSync", async (stackName: unknown, callback) => {
            try {
                checkLogin(socket);

                let result;
                if (typeof stackName === "string" && stackName !== "") {
                    result = await scanStack(server.stacksDir, stackName);
                } else {
                    result = await scanAllStacks(server.stacksDir);
                }

                callbackResult({
                    ok: true,
                    data: result,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("syncVersion", async (stackName: unknown, serviceName: unknown, newImage: unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof stackName !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }
                if (typeof serviceName !== "string") {
                    throw new ValidationError("Service name must be a string");
                }
                if (typeof newImage !== "string") {
                    throw new ValidationError("New image must be a string");
                }

                const scanResult = await scanStack(server.stacksDir, stackName);
                const mismatch = scanResult.mismatches.find(m => m.service === serviceName);

                if (!mismatch) {
                    throw new ValidationError("No mismatch found for this service");
                }

                await new Stack(server, stackName).backup("sync");
                const { oldImage } = syncComposeFile(mismatch.composePath, serviceName, newImage, server.stacksDir);

                await VersionSyncHistoryService.recordSync(
                    stackName, socket.endpoint, serviceName, oldImage, newImage, mismatch.composePath, false
                );

                callbackResult({
                    ok: true,
                    msg: "versionSynced",
                    msgi18n: true,
                    data: {
                        stackName,
                        service: serviceName,
                        oldImage,
                        newImage,
                    },
                }, callback);

                server.sendStackList();
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("syncAllVersions", async (stackName: unknown, callback) => {
            try {
                checkLogin(socket);

                let scanResult;
                if (typeof stackName === "string" && stackName !== "") {
                    scanResult = await scanStack(server.stacksDir, stackName);
                } else {
                    scanResult = await scanAllStacks(server.stacksDir);
                }

                const synced: { stackName: string; service: string; oldImage: string; newImage: string }[] = [];

                // One backup per stack, before its first change
                for (const name of new Set(scanResult.mismatches.map((m) => m.stackName))) {
                    await new Stack(server, name).backup("sync");
                }

                for (const mismatch of scanResult.mismatches) {
                    const { oldImage } = syncComposeFile(
                        mismatch.composePath, mismatch.service, mismatch.runningImage, server.stacksDir
                    );

                    await VersionSyncHistoryService.recordSync(
                        mismatch.stackName, socket.endpoint, mismatch.service,
                        oldImage, mismatch.runningImage, mismatch.composePath, false
                    );

                    synced.push({
                        stackName: mismatch.stackName,
                        service: mismatch.service,
                        oldImage,
                        newImage: mismatch.runningImage,
                    });
                }

                callbackResult({
                    ok: true,
                    msg: "allVersionsSynced",
                    msgi18n: true,
                    data: {
                        synced,
                        count: synced.length,
                    },
                }, callback);

                server.sendStackList();
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("revertVersionSync", async (stackName: unknown, serviceName: unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof stackName !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }
                if (typeof serviceName !== "string") {
                    throw new ValidationError("Service name must be a string");
                }

                const revertable = await VersionSyncHistoryService.getRevertableEntries(stackName, serviceName);

                if (revertable.length === 0) {
                    throw new ValidationError("No revertable sync found for this service");
                }

                const entry = revertable[0];
                await new Stack(server, entry.stackName).backup("revert");
                syncComposeFile(entry.composePath, entry.service, entry.oldImage, server.stacksDir);

                await VersionSyncHistoryService.recordSync(
                    entry.stackName, socket.endpoint, entry.service,
                    entry.newImage, entry.oldImage, entry.composePath, true
                );

                callbackResult({
                    ok: true,
                    msg: "versionReverted",
                    msgi18n: true,
                    data: {
                        stackName,
                        service: serviceName,
                        revertedTo: entry.oldImage,
                    },
                }, callback);

                server.sendStackList();
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Networks with their subnets, containers and the stacks that use
        // them, for the network map. An agent older than this does not
        // answer; the page then shows only the plain network list.
        agentSocket.on("getNetworkOverview", async (callback) => {
            try {
                checkLogin(socket);
                callbackResult({
                    ok: true,
                    networks: await networkOverview(server),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // getExternalNetworkList
        agentSocket.on("getDockerNetworkList", async (callback) => {
            try {
                checkLogin(socket);
                const dockerNetworkList = await server.getDockerNetworkList();
                callbackResult({
                    ok: true,
                    dockerNetworkList,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });
    }

    async saveStack(server : DockgeServer, name : unknown, composeYAML : unknown, composeENV : unknown, composeOverrideYAML : unknown, isAdd : unknown, reason = "save") : Promise<Stack> {
        // Check types
        if (typeof(name) !== "string") {
            throw new ValidationError("Name must be a string");
        }
        if (typeof(composeYAML) !== "string") {
            throw new ValidationError("Compose YAML must be a string");
        }
        if (typeof(composeENV) !== "string") {
            throw new ValidationError("Compose ENV must be a string");
        }
        if (typeof(composeOverrideYAML) !== "string") {
            throw new ValidationError("Compose Override YAML must be a string");
        }
        if (typeof(isAdd) !== "boolean") {
            throw new ValidationError("isAdd must be a boolean");
        }

        const stack = new Stack(server, name, composeYAML, composeENV, composeOverrideYAML, false);
        await stack.save(isAdd, reason);
        return stack;
    }

}

