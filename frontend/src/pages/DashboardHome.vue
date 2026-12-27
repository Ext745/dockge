<template>
    <transition ref="tableContainer" name="slide-fade" appear>
        <div v-if="$route.name === 'DashboardHome' || $route.name === 'Overview'">
            <h1 class="mb-3">
                {{ $t("home") }}
            </h1>

            <div class="row first-row">
                <!-- Left -->
                <div class="col-md-7">
                    <!-- Stats -->
                    <div class="shadow-box big-padding text-center mb-4">
                        <div class="row">
                            <div class="col">
                                <h3>{{ $t("active") }}</h3>
                                <span class="num active">{{ activeNum }}</span>
                            </div>
                            <div class="col">
                                <h3>{{ $t("exited") }}</h3>
                                <span class="num exited">{{ exitedNum }}</span>
                            </div>
                            <div class="col">
                                <h3>{{ $t("inactive") }}</h3>
                                <span class="num inactive">{{ inactiveNum }}</span>
                            </div>
                        </div>
                    </div>

                    <!-- Docker Run -->
                    <h2 class="mb-3">{{ $t("Docker Run") }}</h2>
                    <div class="mb-3">
                        <textarea id="docker-run-command" v-model="dockerRunCommand" :aria-label="$t('Docker Run')" type="text" class="form-control docker-run shadow-box" required placeholder="docker run ..."></textarea>
                    </div>

                    <button class="btn-normal btn mb-4" @click="convertDockerRun">{{ $t("Convert to Compose") }}</button>

                    <!-- Compose Drift Check -->
                    <div id="drift-check" ref="driftCheck" class="shadow-box big-padding mb-4 drift-check-panel">
                        <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
                            <h4 class="mb-0">
                                <font-awesome-icon icon="code-compare" class="me-1" />
                                {{ $t("driftCheck") }}
                            </h4>
                            <div class="d-flex gap-2 text-nowrap">
                                <button
                                    v-if="allMismatches.length > 1"
                                    class="btn btn-primary btn-sm"
                                    :disabled="versionSyncLoading || versionScanLoading"
                                    @click="syncAllMismatches"
                                >
                                    {{ $t("syncAll") }}
                                </button>
                                <button class="btn btn-normal btn-sm" :disabled="versionScanLoading" @click="scanAllEndpoints">
                                    <font-awesome-icon v-if="versionScanLoading" icon="spinner" spin />
                                    <font-awesome-icon v-else icon="rotate" />
                                    {{ versionScanLoading ? $t("scanning") : $t("scanAll") }}
                                </button>
                            </div>
                        </div>

                        <div v-if="!versionScanStarted" class="text-muted small">
                            {{ $t("driftCheckDescription") }}
                        </div>

                        <div v-else-if="versionScanLoading && allMismatches.length === 0" class="text-muted">
                            <font-awesome-icon icon="spinner" spin /> {{ $t("scanning") }}...
                        </div>

                        <div v-else-if="allMismatches.length === 0 && !versionScanLoading" class="text-muted">
                            {{ $t("noVersionMismatches") }}
                        </div>

                        <div v-else>
                            <div class="mb-2 text-muted small">{{ $t("versionMismatchesFound", [ allMismatches.length ]) }}</div>
                            <!-- Phones: one card per mismatch instead of a five-column table -->
                            <!-- Phones, or a panel too narrow for the five-column table: one card per mismatch -->
                            <ul v-if="$root.isMobile || driftCompact" class="drift-cards">
                                <li v-for="(m, i) in allMismatches" :key="'m' + i">
                                    <div class="drift-card-head">
                                        <router-link :to="'/compose/' + m.stackName + (m.endpoint ? '/' + m.endpoint : '')">{{ m.stackName }}</router-link>
                                        <span class="text-muted"> / {{ m.service }}</span>
                                        <span v-if="m.endpoint" class="badge bg-secondary ms-1">{{ getEndpointLabel(m.endpoint) }}</span>
                                    </div>
                                    <div class="drift-images">
                                        <span class="small text-muted">{{ $t("composeImage") }}</span><code>{{ m.composeImage }}</code>
                                        <span class="small text-muted">{{ $t("runningImage") }}</span><code>{{ m.runningImage }}</code>
                                    </div>
                                    <button class="btn btn-sm btn-primary w-100 mt-2" :disabled="versionSyncLoading" @click="syncVersion(m)">
                                        <font-awesome-icon icon="arrows-rotate" class="me-1" />{{ $t("sync") }}
                                    </button>
                                </li>
                            </ul>
                            <div v-else class="table-responsive">
                                <table class="table table-sm mb-2">
                                    <thead>
                                        <tr>
                                            <th>{{ $t("stackName") }}</th>
                                            <th>{{ $t("service") }}</th>
                                            <th>{{ $t("composeImage") }}</th>
                                            <th>{{ $t("runningImage") }}</th>
                                            <th></th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        <tr v-for="(m, i) in allMismatches" :key="i">
                                            <td>
                                                <router-link :to="'/compose/' + m.stackName + (m.endpoint ? '/' + m.endpoint : '')">{{ m.stackName }}</router-link>
                                                <span v-if="m.endpoint" class="badge bg-secondary ms-1" style="font-size: 10px;">{{ getEndpointLabel(m.endpoint) }}</span>
                                            </td>
                                            <td>{{ m.service }}</td>
                                            <td><code>{{ m.composeImage }}</code></td>
                                            <td><code>{{ m.runningImage }}</code></td>
                                            <td>
                                                <button class="btn btn-sm btn-primary" :disabled="versionSyncLoading" @click="syncVersion(m)">
                                                    {{ $t("sync") }}
                                                </button>
                                            </td>
                                        </tr>
                                    </tbody>
                                </table>
                            </div>
                        </div>

                        <div v-if="scanErrors.length > 0" class="mt-2">
                            <div v-for="(err, i) in scanErrors" :key="'err'+i" class="text-warning small">
                                <font-awesome-icon icon="exclamation-circle" /> {{ err.endpoint }}: {{ err.msg }}
                            </div>
                        </div>
                    </div>
                </div>
                <!-- Right -->
                <div class="col-md-5">
                    <!-- Agent List -->
                    <div class="shadow-box big-padding">
                        <h4 class="mb-3">{{ $t("dockgeAgent", 2) }} <span class="badge bg-warning" style="font-size: 12px;">beta</span></h4>

                        <div v-for="(agentItem, endpoint) in $root.agentList" :key="endpoint" class="mb-3 agent">
                            <!-- Agent Status -->
                            <template v-if="$root.agentStatusList[endpoint]">
                                <span v-if="$root.agentStatusList[endpoint] === 'online'" class="badge bg-primary me-2">{{ $t("agentOnline") }}</span>
                                <span v-else-if="$root.agentStatusList[endpoint] === 'offline'" class="badge bg-danger me-2">{{ $t("agentOffline") }}</span>
                                <span v-else class="badge bg-secondary me-2">{{ $t($root.agentStatusList[endpoint]) }}</span>
                            </template>

                            <!-- Maintenance -->
                            <router-link v-if="$root.agentStatusList[endpoint] === 'online'" class="btn btn-sm btn-normal me-2" data-toggle="tooltip" :title="$t('tooltipAgentMaintenance')" :to="endpoint !== '' ? `/agent/${endpoint}` : '/agent'">
                                <font-awesome-icon icon="wrench" class="me-1" />{{ $t("maintenance") }}
                            </router-link>

                            <!-- Import stacks into this agent -->
                            <router-link v-if="$root.agentStatusList[endpoint] === 'online'" class="btn btn-sm btn-normal me-2" :title="$t('importTooltip')" :to="endpoint !== '' ? `/import/${endpoint}` : '/import'">
                                <font-awesome-icon icon="file-import" class="me-1" />{{ $t("importShort") }}
                            </router-link>

                            <!-- Agent Display Name -->
                            <template v-if="$root.agentStatusList[endpoint]">
                                <span v-if="endpoint === '' && agentItem.name === ''" class="badge bg-secondary me-2">Current</span>
                                <span v-else-if="agentItem.name === ''" :href="agentItem.url" class="me-2">{{ endpoint }}</span>
                                <span v-else :href="agentItem.url" class="me-2">{{ agentItem.name }}</span>
                            </template>

                            <!-- Edit Name  -->
                            <font-awesome-icon v-if="agentItem.name !== ''" icon="pen-to-square" @click="showEditAgentNameDialog[agentItem.name] = !showEditAgentNameDialog[agentItem.Name]" />

                            <!-- Edit Dialog -->
                            <BModal v-model="showEditAgentNameDialog[agentItem.name]" :no-close-on-backdrop="true" :close-on-esc="true" :okTitle="$t('Update Name')" okVariant="info" @ok="updateName(agentItem.url, agentItem.updatedName)">
                                <label for="Update Name" class="form-label">Current value: {{ $t(agentItem.name) }}</label>
                                <input id="updatedName" v-model="agentItem.updatedName" type="text" class="form-control" optional>
                            </BModal>

                            <!-- Remove Button -->
                            <font-awesome-icon v-if="endpoint !== ''" class="ms-2 remove-agent" icon="trash" @click="showRemoveAgentDialog[agentItem.url] = !showRemoveAgentDialog[agentItem.url]" />

                            <!-- Remove Agent Dialog -->
                            <BModal v-model="showRemoveAgentDialog[agentItem.url]" :okTitle="$t('removeAgent')" okVariant="danger" @ok="removeAgent(agentItem.url)">
                                <p>{{ agentItem.url }}</p>
                                {{ $t("removeAgentMsg") }}
                            </BModal>
                        </div>

                        <button v-if="!showAgentForm" class="btn btn-normal" @click="showAgentForm = !showAgentForm">{{ $t("addAgent") }}</button>

                        <!-- Add Agent Form -->
                        <form v-if="showAgentForm" @submit.prevent="addAgent">
                            <div class="mb-3">
                                <label for="url" class="form-label">{{ $t("dockgeURL") }}</label>
                                <input id="url" v-model="agent.url" type="url" class="form-control" required placeholder="http://">
                            </div>

                            <div class="mb-3">
                                <label for="username" class="form-label">{{ $t("Username") }}</label>
                                <input id="username" v-model="agent.username" type="text" class="form-control" required>
                            </div>

                            <div class="mb-3">
                                <label for="password" class="form-label">{{ $t("Password") }}</label>
                                <input id="password" v-model="agent.password" type="password" class="form-control" required autocomplete="new-password">
                            </div>

                            <div class="mb-3">
                                <label for="agent-name" class="form-label">{{ $t("Friendly Name") }}</label>
                                <input id="agent-name" v-model="agent.name" type="text" class="form-control" optional>
                            </div>

                            <button type="submit" class="btn btn-primary" :disabled="connectingAgent">
                                <template v-if="connectingAgent">{{ $t("connecting") }}</template>
                                <template v-else>{{ $t("connect") }}</template>
                            </button>
                        </form>
                    </div>
                </div>
            </div>
        </div>
    </transition>
    <router-view ref="child" />
</template>

<script>
import { statusNameShort } from "../../../common/util-common";

// Below this panel width the drift results are shown as cards instead of a table
const DRIFT_TABLE_MIN_WIDTH = 720;

export default {
    components: {

    },
    props: {
        calculatedHeight: {
            type: Number,
            default: 0
        }
    },
    data() {
        return {
            page: 1,
            perPage: 25,
            initialPerPage: 25,
            paginationConfig: {
                hideCount: true,
                chunksNavigation: "scroll",
            },
            importantHeartBeatListLength: 0,
            displayedRecords: [],
            dockerRunCommand: "",
            showAgentForm: false,
            showRemoveAgentDialog: {},
            showEditAgentNameDialog: {},
            connectingAgent: false,
            agent: {
                url: "http://",
                username: "",
                password: "",
                name: "",
                updatedName: "",
            },
            versionScanStarted: false,
            // The drift panel is too narrow for its table (it sits in a column beside the agents)
            driftCompact: false,
            versionScanLoading: false,
            versionSyncLoading: false,
            allMismatches: [],
            scanErrors: [],
            pendingScans: 0,
        };
    },

    computed: {
        activeNum() {
            return this.getStatusNum("active") + this.getStatusNum("unhealthy");
        },
        inactiveNum() {
            return this.getStatusNum("inactive");
        },
        exitedNum() {
            return this.getStatusNum("exited");
        },
    },

    watch: {
        perPage() {
            this.$nextTick(() => {
                this.getImportantHeartbeatListPaged();
            });
        },

        page() {
            this.getImportantHeartbeatListPaged();
        },
    },

    mounted() {
        this.initialPerPage = this.perPage;

        window.addEventListener("resize", this.updatePerPage);
        this.updatePerPage();

        // Deep link from the mobile stack list / menu: jump straight to Compose Drift Check
        if (this.$route.hash === "#drift-check") {
            this.$nextTick(() => this.$refs.driftCheck?.scrollIntoView({ block: "start" }));
        }

        if (this.$refs.driftCheck) {
            this.driftObserver = new ResizeObserver(([ entry ]) => {
                this.driftCompact = entry.contentRect.width < DRIFT_TABLE_MIN_WIDTH;
            });
            this.driftObserver.observe(this.$refs.driftCheck);
        }
    },

    beforeUnmount() {
        window.removeEventListener("resize", this.updatePerPage);
        this.driftObserver?.disconnect();
    },

    methods: {

        addAgent() {
            this.connectingAgent = true;
            this.$root.getSocket().emit("addAgent", this.agent, (res) => {
                this.$root.toastRes(res);

                if (res.ok) {
                    this.showAgentForm = false;
                    this.agent = {
                        url: "http://",
                        username: "",
                        password: "",
                    };
                }

                this.connectingAgent = false;
            });
        },

        removeAgent(url) {
            this.$root.getSocket().emit("removeAgent", url, (res) => {
                if (res.ok) {
                    this.$root.toastRes(res);

                    let urlObj = new URL(url);
                    let endpoint = urlObj.host;

                    // Remove the stack list and status list of the removed agent
                    delete this.$root.allAgentStackList[endpoint];
                }
            });
        },

        updateName(url, updatedName) {
            this.$root.getSocket().emit("updateAgent", url, updatedName, (res) => {
                this.$root.toastRes(res);

                if (res.ok) {
                    this.showAgentForm = false;
                    this.agent = {
                        updatedName: "",
                    };
                }
            });
        },

        getStatusNum(statusName) {
            let num = 0;

            for (let stackName in this.$root.completeStackList) {
                const stack = this.$root.completeStackList[stackName];
                if (statusNameShort(stack.status) === statusName) {
                    num += 1;
                }
            }
            return num;
        },

        getEndpointLabel(endpoint) {
            if (!endpoint || endpoint === "") {
                return this.$t("currentEndpoint");
            }
            const agent = this.$root.agentList[endpoint];
            if (agent && agent.name) {
                return agent.name;
            }
            return endpoint;
        },

        scanAllEndpoints() {
            this.versionScanStarted = true;
            this.versionScanLoading = true;
            this.allMismatches = [];
            this.scanErrors = [];

            const endpoints = [ "" ];
            for (const endpoint in this.$root.agentList) {
                if (endpoint !== "" && this.$root.agentStatusList[endpoint] === "online") {
                    endpoints.push(endpoint);
                }
            }

            this.pendingScans = endpoints.length;
            const completedScans = new Set();
            const SCAN_TIMEOUT_MS = 30000;

            for (const endpoint of endpoints) {
                const timer = setTimeout(() => {
                    if (!completedScans.has(endpoint)) {
                        completedScans.add(endpoint);
                        this.pendingScans--;
                        this.scanErrors.push({
                            endpoint: this.getEndpointLabel(endpoint),
                            msg: "Scan timed out",
                        });
                        if (this.pendingScans <= 0) {
                            this.versionScanLoading = false;
                        }
                    }
                }, SCAN_TIMEOUT_MS);

                this.$root.emitAgent(endpoint, "scanVersionSync", null, (res) => {
                    if (completedScans.has(endpoint)) {
                        return;
                    }
                    completedScans.add(endpoint);
                    clearTimeout(timer);
                    this.pendingScans--;
                    if (res.ok && res.data && res.data.mismatches) {
                        for (const m of res.data.mismatches) {
                            this.allMismatches.push({
                                ...m,
                                endpoint
                            });
                        }
                    } else if (!res.ok) {
                        this.scanErrors.push({
                            endpoint: this.getEndpointLabel(endpoint),
                            msg: res.msg || "Scan failed",
                        });
                    }
                    if (this.pendingScans <= 0) {
                        this.versionScanLoading = false;
                    }
                });
            }
        },

        syncVersion(mismatch) {
            this.versionSyncLoading = true;
            this.$root.emitAgent(mismatch.endpoint, "syncVersion", mismatch.stackName, mismatch.service, mismatch.runningImage, (res) => {
                this.versionSyncLoading = false;
                this.$root.toastRes(res);
                if (res.ok) {
                    this.allMismatches = this.allMismatches.filter(m =>
                        !(m.stackName === mismatch.stackName && m.service === mismatch.service && m.endpoint === mismatch.endpoint)
                    );
                }
            });
        },

        syncAllMismatches() {
            this.versionSyncLoading = true;
            let remaining = this.allMismatches.length;
            const toSync = [ ...this.allMismatches ];
            for (const mismatch of toSync) {
                this.$root.emitAgent(mismatch.endpoint, "syncVersion", mismatch.stackName, mismatch.service, mismatch.runningImage, (res) => {
                    remaining--;
                    if (res.ok) {
                        this.allMismatches = this.allMismatches.filter(m =>
                            !(m.stackName === mismatch.stackName && m.service === mismatch.service && m.endpoint === mismatch.endpoint)
                        );
                    }
                    if (remaining <= 0) {
                        this.versionSyncLoading = false;
                        this.$root.toastRes({
                            ok: true,
                            msg: "allVersionsSynced",
                            msgi18n: true
                        });
                    }
                });
            }
        },

        convertDockerRun() {
            if (this.dockerRunCommand.trim() === "docker run") {
                throw new Error("Please enter a docker run command");
            }

            // composerize is working in dev, but after "vite build", it is not working
            // So pass to backend to do the conversion
            this.$root.getSocket().emit("composerize", this.dockerRunCommand, (res) => {
                if (res.ok) {
                    this.$root.composeTemplate = res.composeTemplate;
                    this.$router.push("/compose");
                } else {
                    this.$root.toastRes(res);
                }
            });
        },

        /**
         * Updates the displayed records when a new important heartbeat arrives.
         * @param {object} heartbeat - The heartbeat object received.
         * @returns {void}
         */
        onNewImportantHeartbeat(heartbeat) {
            if (this.page === 1) {
                this.displayedRecords.unshift(heartbeat);
                if (this.displayedRecords.length > this.perPage) {
                    this.displayedRecords.pop();
                }
                this.importantHeartBeatListLength += 1;
            }
        },

        /**
         * Retrieves the length of the important heartbeat list for all monitors.
         * @returns {void}
         */
        getImportantHeartbeatListLength() {
            this.$root.getSocket().emit("monitorImportantHeartbeatListCount", null, (res) => {
                if (res.ok) {
                    this.importantHeartBeatListLength = res.count;
                    this.getImportantHeartbeatListPaged();
                }
            });
        },

        /**
         * Retrieves the important heartbeat list for the current page.
         * @returns {void}
         */
        getImportantHeartbeatListPaged() {
            const offset = (this.page - 1) * this.perPage;
            this.$root.getSocket().emit("monitorImportantHeartbeatListPaged", null, offset, this.perPage, (res) => {
                if (res.ok) {
                    this.displayedRecords = res.data;
                }
            });
        },

        /**
         * Updates the number of items shown per page based on the available height.
         * @returns {void}
         */
        updatePerPage() {
            const tableContainer = this.$refs.tableContainer;
            const tableContainerHeight = tableContainer.offsetHeight;
            const availableHeight = window.innerHeight - tableContainerHeight;
            const additionalPerPage = Math.floor(availableHeight / 58);

            if (additionalPerPage > 0) {
                this.perPage = Math.max(this.initialPerPage, this.perPage + additionalPerPage);
            } else {
                this.perPage = this.initialPerPage;
            }

        },
    }
};
</script>

<style lang="scss" scoped>
@import "../styles/vars";

.num {
    font-size: 30px;

    font-weight: bold;
    display: block;

    &.active {
        color: $primary;
    }

    &.exited {
        color: $danger;
    }
}

.shadow-box {
    padding: 20px;
}

table {
    font-size: 14px;

    tr {
        transition: all ease-in-out 0.2ms;
    }

    @media (max-width: 550px) {
        table-layout: fixed;
        overflow-wrap: break-word;
    }
}

.docker-run {
    border: none;
    font-family: 'JetBrains Mono', monospace;
    font-size: 15px;
}

.drift-check-panel {
    scroll-margin-top: calc(var(--mobile-header-height, 0px) + 8px);

    .drift-cards {
        list-style: none;
        margin: 0 0 8px;
        padding: 0;
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
        gap: 10px;

        li {
            padding: 10px 12px;
            border: 1px solid var(--card-border);
            border-radius: 10px;
        }

        .drift-card-head {
            font-weight: 600;
            overflow-wrap: anywhere;
        }

        .drift-images {
            display: grid;
            grid-template-columns: auto 1fr;
            gap: 2px 10px;
            align-items: baseline;
            margin-top: 6px;

            code {
                overflow-wrap: anywhere;
            }
        }
    }
    .dark & {
        table {
            --bs-table-color: #{$dark-font-color};
            --bs-table-bg: transparent;
            --bs-table-border-color: #{$dark-border-color};
            color: $dark-font-color;

            th {
                color: #8b949e;
                border-color: $dark-border-color;
                font-weight: 600;
            }

            td {
                border-color: $dark-border-color;
                color: $dark-font-color;
            }

            a {
                color: $primary;

                &:hover {
                    color: lighten($primary, 10%);
                }
            }

            code {
                color: #e6edf3;
                background: rgba(110, 118, 129, 0.2);
                padding: 2px 6px;
                border-radius: 4px;
                font-size: 12px;
            }
        }

        .badge.bg-secondary {
            background-color: rgba(110, 118, 129, 0.3) !important;
            color: #c9d1d9;
        }

        .text-muted {
            color: #8b949e !important;
        }
    }
}

.remove-agent {
    cursor: pointer;
    color: rgba(255, 255, 255, 0.3);
}

.agent {
    a {
        text-decoration: none;
    }
}

</style>
