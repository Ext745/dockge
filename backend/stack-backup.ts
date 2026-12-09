import { R } from "redbean-node";
import { log } from "./log";
import { ValidationError } from "./util-server";
import { encryptCredential, decryptCredential } from "./services/agent-crypto";

/*
 * Copies of a stack's files, taken before Dockge changes them (Save, Deploy,
 * Compose Drift Sync and its revert, a restore), so a change can be undone.
 * The last KEEP copies of each stack are kept, and a copy identical to the one
 * before it is not made. The .env copy is encrypted like agent passwords.
 * Ported from ethanpil/dockge-mod (stack-backup.ts, 5cba2e9).
 */

/** The files of a stack. null: the stack has no such file. */
export interface StackFiles {
    composeYAML : string;
    composeENV : string | null;
    composeOverrideYAML : string | null;
}

/** A backup in the list, without the files */
export interface StackBackupInfo {
    id : number;
    reason : string;
    createdAt : string;
}

interface StackBackupRow {
    id : number;
    stack_name : string;
    reason : string;
    compose_yaml : string;
    compose_env : string | null;
    compose_override_yaml : string | null;
    created_at : string;
}

export class StackBackup {

    /** Copies kept per stack */
    static readonly KEEP = 20;

    /**
     * Make a copy of the files, unless they are the same as the last copy.
     * Errors are only logged: a failed backup never blocks the change.
     * @param stackName The stack
     * @param reason Why: save, deploy, sync, revert or restore
     * @param files The files as they are before the change
     */
    static async create(stackName : string, reason : string, files : StackFiles) : Promise<void> {
        try {
            const last = await R.knex("stack_backup").where({ stack_name: stackName }).orderBy("id", "desc").first() as StackBackupRow | undefined;
            if (last && StackBackup.same(StackBackup.filesOf(last), files)) {
                return;
            }
            await R.knex("stack_backup").insert({
                stack_name: stackName,
                reason,
                compose_yaml: files.composeYAML,
                compose_env: files.composeENV === null ? null : encryptCredential(files.composeENV),
                compose_override_yaml: files.composeOverrideYAML,
                created_at: new Date().toISOString(),
            });
            await StackBackup.prune(stackName);
        } catch (e) {
            log.warn("stack-backup", `Cannot back up ${stackName}: ${e instanceof Error ? e.message : e}`);
        }
    }

    /**
     * Delete the copies beyond KEEP.
     * @param stackName The stack
     */
    static async prune(stackName : string) : Promise<void> {
        const rows = await R.knex("stack_backup").where({ stack_name: stackName }).orderBy("id", "desc").select("id") as { id : number }[];
        const old = rows.slice(StackBackup.KEEP).map((row) => row.id);
        if (old.length > 0) {
            await R.knex("stack_backup").whereIn("id", old).del();
        }
    }

    /**
     * The copies of a stack, newest first.
     * @param stackName The stack
     * @returns The list, without the files
     */
    static async list(stackName : string) : Promise<StackBackupInfo[]> {
        const rows = await R.knex("stack_backup").where({ stack_name: stackName }).orderBy("id", "desc").select("id", "reason", "created_at") as StackBackupRow[];
        return rows.map((row) => ({
            id: row.id,
            reason: row.reason,
            createdAt: row.created_at,
        }));
    }

    /**
     * The files of one copy.
     * @param stackName The stack (a copy of another stack is not found)
     * @param id The copy
     * @returns The files
     */
    static async get(stackName : string, id : number) : Promise<StackFiles> {
        const row = await R.knex("stack_backup").where({ stack_name: stackName,
            id }).first() as StackBackupRow | undefined;
        if (!row) {
            throw new ValidationError("backupNotFound");
        }
        return StackBackup.filesOf(row);
    }

    /**
     * Delete every copy of a stack, when the stack is deleted.
     * @param stackName The stack
     */
    static async removeAll(stackName : string) : Promise<void> {
        try {
            await R.knex("stack_backup").where({ stack_name: stackName }).del();
        } catch (e) {
            log.warn("stack-backup", `Cannot delete the backups of ${stackName}: ${e instanceof Error ? e.message : e}`);
        }
    }

    private static filesOf(row : StackBackupRow) : StackFiles {
        return {
            composeYAML: row.compose_yaml,
            composeENV: row.compose_env === null ? null : decryptCredential(row.compose_env),
            composeOverrideYAML: row.compose_override_yaml,
        };
    }

    private static same(a : StackFiles, b : StackFiles) : boolean {
        return a.composeYAML === b.composeYAML && a.composeENV === b.composeENV && a.composeOverrideYAML === b.composeOverrideYAML;
    }
}
