<template>
    <div class="network-map mt-4">
        <div class="d-flex align-items-center mb-2">
            <h5 class="mb-0 me-auto">{{ $t("networkMap") }}</h5>
            <button class="btn btn-sm btn-normal" type="button" :disabled="loading" :title="$t('refresh')" :aria-label="$t('refresh')" @click="load">
                <font-awesome-icon icon="rotate" :spin="loading" />
            </button>
        </div>
        <p class="form-text mt-0 mb-3">{{ $t("networkMapNote") }}</p>

        <div v-if="loading && networks.length === 0">{{ $t("fetchingData") }}</div>
        <div v-else-if="unsupported" class="form-text">{{ $t("networkMapUnsupported") }}</div>
        <div v-else-if="error" class="text-danger">{{ error }}</div>
        <div v-else-if="mapRows.length === 0" class="form-text">{{ $t("noStackNetworks") }}</div>

        <div v-else class="table-responsive">
            <table class="table table-dark mb-0">
                <thead>
                    <tr>
                        <th scope="col">{{ $t("network") }}</th>
                        <th scope="col">{{ $t("subnet") }}</th>
                        <th scope="col">{{ $t("stacksColumn") }}</th>
                    </tr>
                </thead>
                <tbody>
                    <template v-for="net in mapRows" :key="net.name">
                        <tr>
                            <td class="mono">
                                <button class="link-btn" type="button" :aria-expanded="openNetwork === net.name" @click="toggle(net.name)">
                                    <font-awesome-icon :icon="openNetwork === net.name ? 'chevron-down' : 'chevron-right'" class="me-1" />{{ net.name }}
                                </button>
                                <span v-if="net.shared" class="badge bg-info ms-2">{{ $t("sharedNetwork") }}</span>
                            </td>
                            <td class="mono addr">{{ net.subnets.map((range) => range.subnet).join(", ") }}</td>
                            <td>
                                <template v-for="stack in net.stacks" :key="stack.name">
                                    <router-link v-if="stack.managed" :to="stackLink(stack.name)" class="badge stack-chip">{{ stack.name }}</router-link>
                                    <span v-else class="badge stack-chip other" :title="$t('otherProject')">{{ stack.name }}</span>
                                </template>
                            </td>
                        </tr>
                        <tr v-if="openNetwork === net.name" class="details-row">
                            <td colspan="3">
                                <div class="facts">
                                    <span v-for="range in net.subnets" :key="range.subnet">
                                        {{ $t("subnet") }} <span class="mono">{{ range.subnet }}</span>
                                        <template v-if="range.gateway">, {{ $t("gateway") }} <span class="mono">{{ range.gateway }}</span></template>
                                    </span>
                                    <span>{{ net.driver }}, {{ net.scope }}</span>
                                    <span v-if="net.internal" class="badge bg-secondary">{{ $t("networkInternal") }}</span>
                                    <span v-if="net.attachable" class="badge bg-secondary">{{ $t("networkAttachable") }}</span>
                                </div>
                                <table v-if="net.containers.length > 0" class="table table-dark table-sm inner-table">
                                    <thead>
                                        <tr>
                                            <th scope="col">{{ $t("container", 1) }}</th>
                                            <th scope="col">{{ $t("service") }}</th>
                                            <th scope="col">{{ $t("ipAddress") }}</th>
                                            <th scope="col"></th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        <tr v-for="container in net.containers" :key="container.name">
                                            <td class="mono">{{ container.name }}</td>
                                            <td>{{ container.service ? container.project + " / " + container.service : "" }}</td>
                                            <td class="mono addr">{{ [ container.ipv4, container.ipv6 ].filter(Boolean).join(", ") }}</td>
                                            <td>
                                                <span class="badge" :class="container.running ? 'bg-primary' : 'bg-secondary'">
                                                    {{ container.running ? $t("active") : $t("exited") }}
                                                </span>
                                            </td>
                                        </tr>
                                    </tbody>
                                </table>
                                <div v-else class="form-text">{{ $t("noContainersOnNetwork") }}</div>
                            </td>
                        </tr>
                    </template>
                </tbody>
            </table>
        </div>
    </div>
</template>

<script>
/*
 * Which stacks share each network, with each network's subnet, gateway and
 * containers. Ported from ethanpil/dockge-mod 97aa1a8 (its Resources page);
 * here a panel under Agent Maintenance's Networks tab.
 */

/** How long to wait for an agent that may not know getNetworkOverview */
const ANSWER_TIMEOUT = 15000;

export default {
    props: {
        endpoint: {
            type: String,
            default: "",
        },
    },

    data() {
        return {
            networks: [],
            loading: false,
            unsupported: false,
            error: "",
            openNetwork: null,
        };
    },

    computed: {
        /**
         * Networks that stacks use. Networks shared by two or more stacks of
         * this agent come first, then by stack count and name.
         * @returns {object[]} The rows
         */
        mapRows() {
            return this.networks
                .filter((net) => net.stacks.length > 0 && net.name !== "host" && net.name !== "none")
                .map((net) => ({
                    ...net,
                    shared: net.stacks.filter((stack) => stack.managed).length > 1,
                }))
                .sort((a, b) => Number(b.shared) - Number(a.shared) || b.stacks.length - a.stacks.length || a.name.localeCompare(b.name));
        },
    },

    mounted() {
        this.load();
    },

    methods: {
        /**
         * Get the networks from the agent. An agent older than this feature
         * never answers, so give up after a while.
         * @returns {void}
         */
        load() {
            this.loading = true;
            this.error = "";
            let answered = false;
            const timer = setTimeout(() => {
                if (!answered) {
                    answered = true;
                    this.loading = false;
                    this.unsupported = true;
                }
            }, ANSWER_TIMEOUT);

            this.$root.emitAgent(this.endpoint, "getNetworkOverview", (res) => {
                if (answered) {
                    return;
                }
                answered = true;
                clearTimeout(timer);
                this.loading = false;
                this.unsupported = false;
                if (res?.ok && Array.isArray(res.networks)) {
                    this.networks = res.networks;
                    if (this.openNetwork !== null && !this.networks.some((net) => net.name === this.openNetwork)) {
                        this.openNetwork = null;
                    }
                } else {
                    this.error = res?.msgi18n ? this.$t(res.msg) : (res?.msg ?? "");
                }
            });
        },

        /**
         * Open or close the details of a network.
         * @param {string} name The network name
         * @returns {void}
         */
        toggle(name) {
            this.openNetwork = this.openNetwork === name ? null : name;
        },

        /**
         * The page of a stack on this agent.
         * @param {string} name The stack name
         * @returns {string} The route
         */
        stackLink(name) {
            return this.endpoint ? `/compose/${name}/${this.endpoint}` : `/compose/${name}`;
        },
    },
};
</script>

<style lang="scss" scoped>
.mono {
    font-family: "JetBrains Mono", monospace;
    font-size: 13px;
    overflow-wrap: anywhere;
}

// Addresses stay on one line; only names wrap
.addr {
    white-space: nowrap;
}

.link-btn {
    background: none;
    border: 0;
    padding: 0;
    color: inherit;
    text-align: left;

    &:hover {
        text-decoration: underline;
    }
}

.details-row > td {
    background: rgba(255, 255, 255, 0.03);
}

.facts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 14px;
    margin-bottom: 10px;
    font-size: 13px;
}

.inner-table {
    margin-bottom: 0;
}

// Beats the dark theme's `.dark a:not(.btn)` link colour
.network-map .stack-chip {
    margin: 2px 4px 2px 0;
    background: #74c2ff;
    color: #0d1117;
    text-decoration: none;
    font-weight: 600;

    &:hover {
        background: #9fd4ff;
    }
}

// A compose project that is not a stack of this agent
.network-map .stack-chip.other {
    background: transparent;
    color: #9aa0a6;
    border: 1px solid rgba(255, 255, 255, 0.2);
    font-weight: 500;
}
</style>
