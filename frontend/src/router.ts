import { createRouter, createWebHistory } from "vue-router";

import Layout from "./layouts/Layout.vue";
import Setup from "./pages/Setup.vue";
import Dashboard from "./pages/Dashboard.vue";
import DashboardHome from "./pages/DashboardHome.vue";
import AgentMaintenance from "./pages/AgentMaintenance.vue";
import Import from "./pages/Import.vue";
import Console from "./pages/Console.vue";
import Compose from "./pages/Compose.vue";
import ContainerTerminal from "./pages/ContainerTerminal.vue";

const Settings = () => import("./pages/Settings.vue");

// Settings - Sub Pages
import Appearance from "./components/settings/Appearance.vue";
import General from "./components/settings/General.vue";
const Security = () => import("./components/settings/Security.vue");
const GlobalEnv = () => import("./components/settings/GlobalEnv.vue");
import About from "./components/settings/About.vue";
const ApiSettings = () => import("./components/settings/Updates.vue");
const ImageUpdates = () => import("./components/settings/ImageUpdates.vue");
const RegistryLogins = () => import("./components/settings/RegistryLogins.vue");
const Platform = () => import("./components/settings/Platform.vue");

const routes = [
    {
        path: "/empty",
        component: Layout,
        children: [
            {
                path: "",
                component: Dashboard,
                children: [
                    {
                        name: "DashboardHome",
                        path: "/",
                        component: DashboardHome,
                        children: [
                            {
                                path: "/agent",
                                component: AgentMaintenance,
                            },
                            {
                                path: "/agent/:endpoint",
                                component: AgentMaintenance,
                            },
                            {
                                path: "/import",
                                component: Import,
                            },
                            {
                                path: "/import/:endpoint",
                                component: Import,
                            },
                            {
                                path: "/compose",
                                component: Compose,
                            },
                            {
                                path: "/compose/:stackName/:endpoint",
                                component: Compose,
                            },
                            {
                                path: "/compose/:stackName",
                                component: Compose,
                            },
                            {
                                path: "/terminal/:stackName/:serviceName/:type",
                                component: ContainerTerminal,
                                name: "containerTerminal",
                            },
                            {
                                path: "/terminal/:stackName/:serviceName/:type/:endpoint",
                                component: ContainerTerminal,
                                name: "containerTerminalEndpoint",
                            },
                        ]
                    },
                    {
                        // Same page as "/" on desktop; on mobile "/" is the stack list, so this is the way to it
                        name: "Overview",
                        path: "/overview",
                        component: DashboardHome,
                    },
                    {
                        path: "/console",
                        component: Console,
                    },
                    {
                        path: "/console/:endpoint",
                        component: Console,
                    },
                    {
                        path: "/settings",
                        component: Settings,
                        children: [
                            {
                                path: "general",
                                component: General,
                            },
                            {
                                path: "appearance",
                                component: Appearance,
                            },
                            {
                                path: "security",
                                component: Security,
                            },
                            {
                                path: "globalEnv",
                                component: GlobalEnv,
                            },
                            {
                                path: "imageUpdates",
                                component: ImageUpdates,
                            },
                            {
                                path: "registryLogins",
                                component: RegistryLogins,
                            },
                            {
                                path: "platform",
                                component: Platform,
                            },
                            {
                                path: "api",
                                component: ApiSettings,
                            },
                            {
                                path: "about",
                                component: About,
                            },
                        ]
                    },
                ]
            },
        ]
    },
    {
        path: "/setup",
        component: Setup,
    },
];

export const router = createRouter({
    linkActiveClass: "active",
    history: createWebHistory(),
    routes,
});
