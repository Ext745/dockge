# Screenshots

Taken with Ext745/dockge 2.13 (December 2026): a main Dockge and a second agent, `lab-server`.

## Phone

<p align="center">
  <img src="images/mobile-flow.gif" width="300" alt="Searching for a stack, opening it, restarting it and watching the output on a phone" />
</p>

<table>
  <tr>
    <td align="center" width="33%"><img src="images/mobile-stack-list.png" width="240" alt="Mobile stack list with search, status filters and a section per agent" /><br /><b>Find</b></td>
    <td align="center" width="33%"><img src="images/mobile-stack-overview.png" width="240" alt="Stack overview tab with its container and the bottom action bar" /><br /><b>Open</b></td>
    <td align="center" width="33%"><img src="images/mobile-stack-logs.png" width="240" alt="Logs tab: the action's progress terminal above the stack's log stream, with Download Log" /><br /><b>Watch</b></td>
  </tr>
  <tr>
    <td align="center"><img src="images/mobile-stack-edit.png" width="240" alt="Editing compose.yaml with Deploy, Save and Discard" /><br /><b>Edit</b></td>
    <td align="center"><img src="images/mobile-stack-menu.png" width="240" alt="More actions menu: Update, Compose Drift Check, Stop and Inactive, Delete" /><br /><b>More actions</b></td>
    <td align="center"><img src="images/mobile-drift-check.png" width="240" alt="Compose Drift Check results as cards, one per agent's stack" /><br /><b>Drift check</b></td>
  </tr>
</table>

## Desktop

<table>
  <tr>
    <td align="center" width="50%"><img src="images/desktop-home.png" alt="Home: stack counts, Docker Run converter, Compose Drift Check and connected agents" /><br /><b>Home</b></td>
    <td align="center" width="50%"><img src="images/desktop-edit.png" alt="Editing a stack: compose.yaml, .env, containers and networks" /><br /><b>Edit</b></td>
  </tr>
  <tr>
    <td align="center"><img src="images/desktop-update-available.png" alt="A stack marked Update available in the list and on its container card" /><br /><b>Update available</b></td>
    <td align="center"><img src="images/desktop-image-updates.png" alt="Settings, Image updates: check interval and the last result per agent" /><br /><b>Image updates settings</b></td>
  </tr>
  <tr>
    <td align="center"><img src="images/desktop-drift-check.png" alt="Compose Drift Check on Home: two mismatches across two agents, with Sync" /><br /><b>Compose Drift Check</b></td>
    <td align="center"><img src="images/desktop-deploy-progress.png" alt="Deploying a new stack: the progress terminal streams the image pull live" /><br /><b>Deploy progress</b></td>
  </tr>
  <tr>
    <td align="center"><img src="images/desktop-import.png" alt="Import Stacks: a compose project running from another folder and a docker run container" /><br /><b>Import Stacks</b></td>
    <td align="center"><img src="images/desktop-transfer.png" alt="Transfer to Node dialog: named volume data is copied to the target" /><br /><b>Node-to-node transfer</b></td>
  </tr>
  <tr>
    <td align="center"><img src="images/desktop-agent-maintenance.png" alt="Agent Maintenance: containers, images, networks and volumes of an agent" /><br /><b>Agent Maintenance</b></td>
    <td align="center"><img src="images/desktop-registry-logins.png" alt="Settings, Registry logins: logins per agent for private registries" /><br /><b>Registry logins</b></td>
  </tr>
  <tr>
    <td align="center"><img src="images/desktop-container-shell.png" alt="Shell inside a running container" /><br /><b>Container shell</b></td>
    <td align="center"><img src="images/desktop-console.png" alt="Host console running docker ps" /><br /><b>Console</b> (with <code>DOCKGE_ENABLE_CONSOLE=true</code>)</td>
  </tr>
  <tr>
    <td align="center"><img src="images/desktop-filter.png" alt="Stack list filter by agent, status and available updates" /><br /><b>Stack-list filter</b></td>
    <td></td>
  </tr>
</table>

<p align="center">
  <img src="images/desktop-sidebar-resize.gif" width="760" alt="Dragging the stack list wider and narrower" /><br /><b>Resizable stack list</b>
</p>

<p align="center">
  <img src="images/desktop-terminal-resize.gif" width="760" alt="Dragging a stack's terminal taller, expanding it to full screen and restoring it" /><br /><b>Resizable terminals</b>
</p>
