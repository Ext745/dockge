<template>
    <div>
        <div class="shadow-box big-padding my-4">
            <div class="form-text mb-3">{{ $t("platformSettingsNote") }}</div>

            <div v-if="$root.agentCount > 1" class="mb-3">
                <select class="form-select w-auto" :aria-label="$t('dockgeAgent', 1)" :value="endpoint" @change="changeEndpoint($event.target.value)">
                    <option v-for="(agent, agentEndpoint) in $root.agentList" :key="agentEndpoint" :value="agentEndpoint">
                        {{ $root.endpointDisplayFunction(agentEndpoint) }}
                    </option>
                </select>
            </div>

            <div v-if="!loaded" class="my-3">
                <font-awesome-icon icon="spinner" spin />
            </div>
            <div v-else-if="unsupported" class="form-text">{{ $t("platformUnsupported") }}</div>

            <template v-else>
                <p>{{ $t("platformHost") }}: <strong class="mono">{{ hostPlatform }}</strong></p>

                <form class="mb-4" @submit.prevent="saveSettings">
                    <div class="mb-3">
                        <label for="defaultPlatform" class="form-label">{{ $t("platformDefault") }}</label>
                        <select id="defaultPlatform" v-model="settings.defaultMode" class="form-select">
                            <option v-for="mode in modes" :key="mode" :value="mode">{{ platformModeLabel(mode) }}</option>
                        </select>
                        <div class="form-text">{{ $t("platformDefaultHelp") }}</div>
                    </div>
                    <div class="form-check mb-1">
                        <input id="autoInstallEmulation" v-model="settings.autoInstallEmulation" class="form-check-input" type="checkbox">
                        <label class="form-check-label" for="autoInstallEmulation">{{ $t("platformAutoInstall") }}</label>
                    </div>
                    <div class="form-text mb-3">{{ $t("platformAutoInstallHelp") }}</div>
                    <button class="btn btn-primary" type="submit" :disabled="busy">{{ $t("Save") }}</button>
                </form>

                <h5>{{ $t("platformEmulation") }}</h5>
                <div class="form-text mb-2">{{ $t("platformEmulationHelp") }}</div>
                <button class="btn btn-normal mb-3" type="button" :disabled="busy" @click="checkEmulation">
                    <font-awesome-icon :icon="checking ? 'spinner' : 'microchip'" :spin="checking" class="me-1" />{{ $t("platformCheckEmulation") }}
                </button>

                <div v-if="status">
                    <p class="mb-1">{{ $t("platformSupported") }}: <span class="mono">{{ status.supported.join(", ") || "-" }}</span></p>
                    <p>{{ $t("platformEmulators") }}: <span class="mono">{{ status.emulators.join(", ") || "-" }}</span></p>
                    <div v-if="status.foreignHandlers.length > 0" class="alert alert-warning">
                        {{ $t("platformForeignHandlers", [ status.foreignHandlers.join(", ") ]) }}
                    </div>

                    <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
                        <select v-model="installPlatform" class="form-select w-auto" :aria-label="$t('platformInstall')">
                            <option v-for="p in installable" :key="p" :value="p">{{ p }}</option>
                        </select>
                        <button class="btn btn-normal" type="button" :disabled="busy || !installPlatform" @click="install">{{ $t("platformInstall") }}</button>
                        <button v-if="qemuEmulators.length > 0" class="btn btn-normal" type="button" :disabled="busy" @click="uninstall">{{ $t("platformRemoveQemu") }}</button>
                    </div>

                    <div class="d-flex flex-wrap align-items-center gap-2">
                        <select v-model="testTarget" class="form-select w-auto" :aria-label="$t('platformTest')">
                            <option v-for="p in testable" :key="p" :value="p">{{ p }}</option>
                        </select>
                        <button class="btn btn-normal" type="button" :disabled="busy" @click="test">{{ $t("platformTest") }}</button>
                        <span v-if="testResult" :class="testResult.ok ? 'text-success' : 'text-danger'" class="mono test-result">
                            {{ testResult.ok ? `uname -m: ${testResult.machine}` : testResult.error }}
                        </span>
                    </div>
                </div>
                <pre v-if="output" class="output mt-3">{{ output }}</pre>
            </template>
        </div>
    </div>
</template>

<script>
/*
 * Settings → Platform: the node default for a stack's CPU platform, and
 * QEMU emulation on the Docker host. Ported from NekoSuneProjectsForks/dockge
 * 693fea9 (its Settings → Docker panel), opt-in here.
 */

/** Wait this long for an agent that may be older than this page */
const ANSWER_TIMEOUT = 15000;

export default {
    data() {
        return {
            endpoint: "",
            loaded: false,
            unsupported: false,
            busy: false,
            checking: false,
            hostPlatform: "",
            settings: { defaultMode: "native",
                autoInstallEmulation: false },
            modes: [ "native", "auto", "linux/amd64", "linux/arm64", "linux/arm/v7" ],
            status: null,
            installPlatform: "",
            testTarget: "linux/amd64",
            testResult: null,
            output: "",
        };
    },

    computed: {
        hostArch() {
            return this.hostPlatform.split("/")[1] || "";
        },
        /** @returns {string[]} Foreign platforms the host cannot run yet */
        installable() {
            const supported = (this.status?.supported ?? []).map((p) => p.split("/")[1]);
            return [ "linux/amd64", "linux/arm64", "linux/arm/v7" ]
                .filter((p) => p.split("/")[1] !== this.hostArch && !supported.includes(p.split("/")[1]));
        },
        testable() {
            return [ "linux/amd64", "linux/arm64", "linux/arm/v7" ];
        },
        qemuEmulators() {
            return (this.status?.emulators ?? []).filter((e) => /^qemu-[a-z0-9_]+$/.test(e));
        },
    },

    mounted() {
        this.load();
    },

    methods: {
        /**
         * Send an event to the selected agent; drop an answer for an agent no longer selected.
         * @param {string} event Event name
         * @param {Array} args Arguments before the callback
         * @param {Function} cb Gets the answer
         * @returns {void}
         */
        request(event, args, cb) {
            const endpoint = this.endpoint;
            this.$root.emitAgent(endpoint, event, ...args, (res) => {
                if (endpoint === this.endpoint) {
                    cb(res);
                }
            });
        },

        changeEndpoint(endpoint) {
            this.endpoint = endpoint;
            this.load();
        },

        load() {
            this.loaded = false;
            this.unsupported = false;
            this.status = null;
            this.testResult = null;
            this.output = "";
            this.busy = false;
            const endpoint = this.endpoint;
            const timer = setTimeout(() => {
                if (!this.loaded && endpoint === this.endpoint) {
                    this.loaded = true;
                    this.unsupported = true;
                }
            }, ANSWER_TIMEOUT);
            this.request("platformInfo", [], (res) => {
                clearTimeout(timer);
                this.loaded = true;
                if (res.ok) {
                    this.hostPlatform = res.hostPlatform;
                    this.settings = { ...res.settings };
                    this.testTarget = this.testable.find((p) => p.split("/")[1] !== this.hostArch) ?? "linux/amd64";
                } else {
                    this.$root.toastRes(res);
                }
            });
        },

        saveSettings() {
            this.busy = true;
            this.request("platformSetSettings", [ this.settings ], (res) => {
                this.busy = false;
                this.$root.toastRes(res);
                if (res.ok) {
                    this.settings = { ...res.settings };
                }
            });
        },

        applyStatus(status) {
            this.status = status;
            if (!this.installable.includes(this.installPlatform)) {
                this.installPlatform = this.installable[0] ?? "";
            }
        },

        checkEmulation() {
            this.busy = true;
            this.checking = true;
            this.request("platformEmulationStatus", [], (res) => {
                this.busy = false;
                this.checking = false;
                if (res.ok) {
                    this.applyStatus(res.status);
                } else {
                    this.$root.toastRes(res);
                }
            });
        },

        install() {
            this.busy = true;
            this.request("platformInstallEmulation", [[ this.installPlatform ]], (res) => {
                this.busy = false;
                this.$root.toastRes(res);
                this.output = res.output ?? "";
                if (res.ok) {
                    this.applyStatus(res.status);
                }
            });
        },

        uninstall() {
            this.busy = true;
            this.request("platformUninstallEmulation", [ this.qemuEmulators ], (res) => {
                this.busy = false;
                this.$root.toastRes(res);
                this.output = res.output ?? "";
                if (res.ok) {
                    this.applyStatus(res.status);
                }
            });
        },

        test() {
            this.busy = true;
            this.testResult = null;
            this.request("platformTest", [ this.testTarget ], (res) => {
                this.busy = false;
                if (res.ok) {
                    this.testResult = res.result;
                } else {
                    this.$root.toastRes(res);
                }
            });
        },

        /**
         * @param {string} mode A platform mode
         * @returns {string} Its label
         */
        platformModeLabel(mode) {
            const keys = { native: "platformNative",
                auto: "platformAuto" };
            return keys[mode] ? this.$t(keys[mode]) : this.$t("platformForce", [ mode ]);
        },
    },
};
</script>

<style lang="scss" scoped>
.mono {
    font-family: "JetBrains Mono", monospace;
    font-size: 13px;
}

.test-result {
    overflow-wrap: anywhere;
}

.output {
    font-family: "JetBrains Mono", monospace;
    font-size: 12px;
    background: rgba(0, 0, 0, 0.25);
    border-radius: 8px;
    padding: 10px 12px;
    max-height: 240px;
    overflow: auto;
}
</style>
