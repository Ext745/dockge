/*
 * Network details and the network map for Agent Maintenance: each docker
 * network with its subnets, the containers on it with their addresses, and
 * the stacks that use it.
 *
 * Ported from ethanpil/dockge-mod 97aa1a8 ("Add network details, a network
 * map, and a shared proxy network"); the stack side is rewritten for this
 * fork's Stack class.
 */
import yaml from "yaml";
import childProcessAsync from "./child-process";
import { interpolate } from "../common/compose-ports";
import { Stack } from "./stack";
import { DockgeServer } from "./dockge-server";

/** Label that docker compose puts on its containers and networks */
const PROJECT_LABEL = "com.docker.compose.project";

/** Label that docker compose puts on the containers of a service */
const SERVICE_LABEL = "com.docker.compose.service";

/** Docker's own networks */
const BUILT_IN_NETWORKS = new Set([ "bridge", "host", "none" ]);

/** A container on a network */
export interface NetworkContainer {
    name : string;
    /** Address without the prefix length; "" for a stopped container */
    ipv4 : string;
    ipv6 : string;
    /** Compose project and service, or null for a container of no project */
    project : string | null;
    service : string | null;
    running : boolean;
}

/** A stack (or another compose project) that uses a network */
export interface NetworkStack {
    name : string;
    /** True for a stack of this server, false for a compose project started elsewhere */
    managed : boolean;
}

/** One network with its addresses, containers and stacks */
export interface NetworkInfo {
    name : string;
    driver : string;
    scope : string;
    internal : boolean;
    attachable : boolean;
    /** bridge, host or none */
    builtIn : boolean;
    subnets : { subnet : string, gateway : string }[];
    /** Compose project that made the network, or null */
    project : string | null;
    containers : NetworkContainer[];
    stacks : NetworkStack[];
}

/** One container from `docker ps -a` */
export interface ContainerRow {
    id : string;
    name : string;
    project : string | null;
    service : string | null;
    running : boolean;
    networks : string[];
}

/** What a stack's compose files say about networks */
export interface StackNetworkUse {
    stack : string;
    /** The compose project name: top-level `name:`, else the folder name */
    project : string;
    /** Docker names of the external networks the stack joins */
    externalNetworks : string[];
}

/**
 * Value of a label in docker's `k=v,k=v` label column, or in a label object.
 * @param labels The labels
 * @param key The label key
 * @returns The value, or null
 */
export function labelValue(labels : unknown, key : string) : string | null {
    if (labels && typeof labels === "object") {
        const value = (labels as Record<string, unknown>)[key];
        return typeof value === "string" && value !== "" ? value : null;
    }
    if (typeof labels === "string") {
        for (const pair of labels.split(",")) {
            const at = pair.indexOf("=");
            if (at > 0 && pair.slice(0, at) === key) {
                return pair.slice(at + 1) || null;
            }
        }
    }
    return null;
}

/**
 * Read the output of `docker ps -a --no-trunc --format json`.
 * @param output The output, one JSON object per line
 * @returns One row per container
 */
export function parseContainerRows(output : string) : ContainerRow[] {
    const rows : ContainerRow[] = [];
    for (const line of output.split("\n")) {
        if (line.trim() === "") {
            continue;
        }
        let row : Record<string, unknown>;
        try {
            row = JSON.parse(line);
        } catch {
            continue;
        }
        rows.push({
            id: String(row.ID ?? ""),
            name: String(row.Names ?? ""),
            project: labelValue(row.Labels, PROJECT_LABEL),
            service: labelValue(row.Labels, SERVICE_LABEL),
            running: String(row.State ?? "") === "running",
            networks: String(row.Networks ?? "").split(",").map((name) => name.trim()).filter(Boolean),
        });
    }
    return rows;
}

/**
 * The compose project and external networks of a stack.
 * @param stack Stack name (its folder name)
 * @param composeYAML compose.yaml
 * @param overrideYAML compose.override.yaml, or ""
 * @param env Variables for `${...}` in names
 * @returns What the stack uses
 */
export function stackNetworkUse(stack : string, composeYAML : string, overrideYAML : string, env : Record<string, string>) : StackNetworkUse {
    let project = stack;
    const external = new Set<string>();

    for (const text of [ composeYAML, overrideYAML ]) {
        let doc : Record<string, unknown> | null = null;
        try {
            doc = text ? yaml.parse(text) : null;
        } catch {
            // An unparseable file names nothing
        }
        if (!doc || typeof doc !== "object") {
            continue;
        }
        if (typeof doc.name === "string" && doc.name.trim() !== "") {
            project = interpolate(doc.name.trim(), env);
        }
        const networks = doc.networks;
        if (!networks || typeof networks !== "object") {
            continue;
        }
        for (const [ key, def ] of Object.entries(networks as Record<string, unknown>)) {
            if (!def || typeof def !== "object") {
                continue;
            }
            const network = def as Record<string, unknown>;
            if (!network.external) {
                continue;
            }
            // `external: { name: x }` is the old way to name it
            let name = key;
            if (typeof network.name === "string" && network.name !== "") {
                name = network.name;
            } else if (typeof network.external === "object" && typeof (network.external as Record<string, unknown>).name === "string") {
                name = (network.external as Record<string, string>).name;
            }
            external.add(interpolate(name, env));
        }
    }

    return {
        stack,
        project,
        externalNetworks: [ ...external ].sort(),
    };
}

/**
 * Join `docker network inspect` with the containers and the stacks. A
 * running container comes with its addresses; a stopped one only by name,
 * because docker gives it no address until it starts.
 * @param networks The objects of `docker network inspect`
 * @param containers The containers of `docker ps -a`
 * @param stacks What each stack of this server uses
 * @returns The networks, sorted by name
 */
export function buildNetworkOverview(networks : Record<string, unknown>[], containers : ContainerRow[], stacks : StackNetworkUse[]) : NetworkInfo[] {
    const byId = new Map(containers.map((container) => [ container.id, container ]));
    const stripPrefix = (address : unknown) => String(address ?? "").split("/")[0];

    const projectStack = new Map<string, string>();
    const externalUsers = new Map<string, Set<string>>();
    for (const use of stacks) {
        projectStack.set(use.project, use.stack);
        for (const network of use.externalNetworks) {
            if (!externalUsers.has(network)) {
                externalUsers.set(network, new Set());
            }
            externalUsers.get(network)?.add(use.stack);
        }
    }

    const list = networks.map((network) => {
        const name = String(network.Name ?? "");
        const ipam = network.IPAM as { Config? : unknown } | undefined;
        const config = Array.isArray(ipam?.Config) ? ipam?.Config as Record<string, unknown>[] : [];

        const attached : NetworkContainer[] = [];
        const seen = new Set<string>();
        const endpoints = network.Containers && typeof network.Containers === "object" ? network.Containers as Record<string, Record<string, unknown>> : {};
        for (const [ id, endpoint ] of Object.entries(endpoints)) {
            const row = byId.get(id);
            const containerName = row?.name ?? String(endpoint?.Name ?? "");
            seen.add(containerName);
            attached.push({
                name: containerName,
                ipv4: stripPrefix(endpoint?.IPv4Address),
                ipv6: stripPrefix(endpoint?.IPv6Address),
                project: row?.project ?? null,
                service: row?.service ?? null,
                running: row?.running ?? true,
            });
        }
        for (const row of containers) {
            if (row.networks.includes(name) && !seen.has(row.name)) {
                attached.push({
                    name: row.name,
                    ipv4: "",
                    ipv6: "",
                    project: row.project,
                    service: row.service,
                    running: row.running,
                });
            }
        }
        attached.sort((a, b) => a.name.localeCompare(b.name));

        // A project of this server is a stack; any other is a compose
        // project started elsewhere
        const users = new Map<string, boolean>();
        const addProject = (project : string | null) => {
            if (project) {
                const stackName = projectStack.get(project);
                users.set(stackName ?? project, stackName !== undefined);
            }
        };
        const project = labelValue(network.Labels, PROJECT_LABEL);
        addProject(project);
        attached.forEach((container) => addProject(container.project));
        externalUsers.get(name)?.forEach((stackName) => users.set(stackName, true));

        return {
            name,
            driver: String(network.Driver ?? ""),
            scope: String(network.Scope ?? ""),
            internal: network.Internal === true,
            attachable: network.Attachable === true,
            builtIn: BUILT_IN_NETWORKS.has(name),
            subnets: config.map((entry) => ({
                subnet: String(entry.Subnet ?? ""),
                gateway: String(entry.Gateway ?? ""),
            })).filter((entry) => entry.subnet !== ""),
            project,
            containers: attached,
            stacks: [ ...users ].map(([ stackName, managed ]) => ({
                name: stackName,
                managed,
            })).sort((a, b) => a.name.localeCompare(b.name)),
        };
    });

    return list.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * All networks of this node with their subnets, containers and stacks.
 * @param server The server, for the stack list
 * @returns The networks
 */
export async function networkOverview(server : DockgeServer) : Promise<NetworkInfo[]> {
    const ids = await childProcessAsync.spawn("docker", [ "network", "ls", "-q", "--no-trunc" ], { encoding: "utf-8" });
    const idList = String(ids.stdout ?? "").split("\n").map((id) => id.trim()).filter(Boolean);
    let networks : Record<string, unknown>[] = [];
    if (idList.length > 0) {
        let stdout : unknown;
        try {
            stdout = (await childProcessAsync.spawn("docker", [ "network", "inspect", ...idList ], { encoding: "utf-8" })).stdout;
        } catch (e) {
            // A network removed since `ls`: docker prints the others and
            // fails; keep what it printed
            stdout = (e as { stdout? : unknown }).stdout;
            if (!stdout) {
                throw e;
            }
        }
        networks = JSON.parse(String(stdout || "[]"));
    }

    const ps = await childProcessAsync.spawn("docker", [ "ps", "-a", "--no-trunc", "--format", "json" ], { encoding: "utf-8" });

    const uses : StackNetworkUse[] = [];
    for (const stack of (await Stack.getStackList(server, true)).values()) {
        if (!stack.isManagedByDockge) {
            continue;
        }
        uses.push(stackNetworkUse(stack.name, stack.composeYAML, stack.composeOverrideYAML, stack.composeVariables()));
    }

    return buildNetworkOverview(networks, parseContainerRows(String(ps.stdout ?? "")), uses);
}
