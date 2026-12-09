<template>
    <BModal v-model="visible" :title="$t('stackBackups')" size="lg" scrollable :okTitle="$t('close')" okOnly okVariant="normal" @show="open">
        <p class="form-text mt-0">{{ $t("stackBackupsHelp", [ keep ]) }}</p>

        <div v-if="loading" class="text-muted">
            <font-awesome-icon icon="spinner" spin class="me-1" />{{ $t("fetchingData") }}
        </div>
        <div v-else-if="error" class="text-danger">{{ error }}</div>

        <!-- One backup's files -->
        <template v-else-if="shown">
            <button class="btn btn-sm btn-normal mb-3" type="button" @click="shown = null">
                <font-awesome-icon icon="arrow-left" class="me-1" />{{ $t("stackBackups") }}
            </button>
            <div class="mb-2 small text-muted">{{ formatTime(shown.createdAt) }} · {{ reasonText(shown.reason) }}</div>
            <template v-for="file in shownFiles" :key="file.name">
                <div class="file-name">{{ file.name }}</div>
                <pre class="file-content">{{ file.content === "" ? $t("emptyFile") : file.content }}</pre>
            </template>
        </template>

        <div v-else-if="backups.length === 0" class="text-muted">{{ $t("noStackBackups") }}</div>

        <table v-else class="table table-dark table-sm mb-0 backups">
            <tbody>
                <template v-for="backup in backups" :key="backup.id">
                    <tr>
                        <td>
                            <div class="when">{{ formatTime(backup.createdAt) }}</div>
                            <div class="reason">{{ reasonText(backup.reason) }}</div>
                        </td>
                        <td class="text-end text-nowrap">
                            <button class="btn btn-sm btn-normal me-1" type="button" :disabled="busy" @click="show(backup)">{{ $t("showBackup") }}</button>
                            <button class="btn btn-sm btn-normal" type="button" :disabled="busy || disabled" @click="confirmId = confirmId === backup.id ? null : backup.id">{{ $t("restoreBackup") }}</button>
                        </td>
                    </tr>
                    <tr v-if="confirmId === backup.id" class="confirm-row">
                        <td colspan="2">
                            <div class="mb-2">{{ $t("restoreBackupMsg") }}</div>
                            <button class="btn btn-sm btn-danger me-2" type="button" :disabled="busy" @click="restore(backup.id)">
                                <font-awesome-icon v-if="busy" icon="spinner" spin class="me-1" />{{ $t("restoreBackup") }}
                            </button>
                            <button class="btn btn-sm btn-normal" type="button" :disabled="busy" @click="confirmId = null">{{ $t("cancel") }}</button>
                        </td>
                    </tr>
                </template>
            </tbody>
        </table>
    </BModal>
</template>

<script>
/*
 * The backups of a stack's files, taken before Dockge changed them, with
 * Show and Restore. Ported from ethanpil/dockge-mod (StackBackups.vue).
 */
import { BModal } from "bootstrap-vue-next";
import dayjs from "dayjs";

export default {
    components: {
        BModal,
    },

    props: {
        modelValue: {
            type: Boolean,
            default: false,
        },
        endpoint: {
            type: String,
            default: "",
        },
        stackName: {
            type: String,
            required: true,
        },
        composeFileName: {
            type: String,
            default: "compose.yaml",
        },
        overrideFileName: {
            type: String,
            default: "compose.override.yaml",
        },
        /** True while the page runs an action: Restore waits */
        disabled: {
            type: Boolean,
            default: false,
        },
    },

    emits: [ "update:modelValue", "restored" ],

    data() {
        return {
            backups: [],
            loading: false,
            busy: false,
            error: "",
            shown: null,
            confirmId: null,
            // StackBackup.KEEP
            keep: 20,
        };
    },

    computed: {
        visible: {
            get() {
                return this.modelValue;
            },
            set(value) {
                this.$emit("update:modelValue", value);
            },
        },

        /** @returns {object[]} The files of the backup on screen; a file it does not have is left out */
        shownFiles() {
            if (!this.shown) {
                return [];
            }
            return [
                { name: this.composeFileName,
                    content: this.shown.composeYAML },
                { name: ".env",
                    content: this.shown.composeENV },
                { name: this.overrideFileName,
                    content: this.shown.composeOverrideYAML },
            ].filter((file) => file.content !== null && file.content !== undefined);
        },
    },

    methods: {
        /** Load the list each time the dialog opens */
        open() {
            this.shown = null;
            this.confirmId = null;
            this.error = "";
            this.loading = true;
            this.$root.emitAgent(this.endpoint, "getStackBackups", this.stackName, (res) => {
                this.loading = false;
                if (res.ok) {
                    this.backups = res.backups;
                } else {
                    this.error = res.msgi18n ? this.$t(res.msg) : res.msg;
                }
            });
        },

        /**
         * Show the files of a backup.
         * @param {object} backup The list entry
         */
        show(backup) {
            this.busy = true;
            this.$root.emitAgent(this.endpoint, "getStackBackup", this.stackName, backup.id, (res) => {
                this.busy = false;
                if (res.ok) {
                    this.shown = { ...res.backup,
                        createdAt: backup.createdAt,
                        reason: backup.reason };
                } else {
                    this.$root.toastRes(res);
                }
            });
        },

        /**
         * Write a backup's files back.
         * @param {number} id The backup
         */
        restore(id) {
            this.busy = true;
            this.$root.emitAgent(this.endpoint, "restoreStackBackup", this.stackName, id, (res) => {
                this.busy = false;
                this.$root.toastRes(res);
                if (res.ok) {
                    this.confirmId = null;
                    this.visible = false;
                    this.$emit("restored");
                }
            });
        },

        /**
         * @param {string} time ISO time
         * @returns {string} Local date and time
         */
        formatTime(time) {
            return dayjs(time).format("YYYY-MM-DD HH:mm:ss");
        },

        /**
         * @param {string} reason save, deploy, sync, revert or restore
         * @returns {string} What changed the files after this copy
         */
        reasonText(reason) {
            const keys = {
                save: "backupReasonSave",
                deploy: "backupReasonDeploy",
                sync: "backupReasonSync",
                revert: "backupReasonRevert",
                restore: "backupReasonRestore",
            };
            return keys[reason] ? this.$t(keys[reason]) : reason;
        },
    },
};
</script>

<style lang="scss" scoped>
.when {
    font-family: "JetBrains Mono", monospace;
    font-size: 13px;
    white-space: nowrap;
}

.backups td {
    vertical-align: middle;
}

.reason {
    font-size: 13px;
    color: #9aa0a6;
}

.confirm-row > td {
    background: rgba(255, 255, 255, 0.03);
}

.file-name {
    font-weight: 600;
    margin-bottom: 4px;
}

.file-content {
    font-family: "JetBrains Mono", monospace;
    font-size: 13px;
    background: rgba(0, 0, 0, 0.25);
    border-radius: 8px;
    padding: 10px 12px;
    max-height: 320px;
    overflow: auto;
    white-space: pre;
}
</style>
