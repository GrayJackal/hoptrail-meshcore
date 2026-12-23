# HopTrail MeshCore

HopTrail is a desktop client for a [MeshCore](https://meshcore.co.uk) companion radio. It is a community project and not a part of the MeshCore project. It shows the chat, a map of the mesh around you, and the route that each channel message took to reach your radio.

It stays connected in the system tray, so it records messages and routes while the window is closed, and it shows a notification when a direct message arrives.

## What it does

- **Chat:** channels and direct messages, replies as `@[Name]`, delivery state, unread counts.
- **Contacts:** "Your contact" in the header shows the public key and the contact link of your radio. "New direct message" adds a person from their contact link or their public key, so you can write to a person whose advert your radio did not hear.
- **Map:** your radio, your contacts, and the links that the message routes prove.
- **Message routes:** click a message to see the repeaters that relayed it, drawn on the map. The radio reports the route only while a program listens, which is why the app stays connected.
- **Your repeater:** choose a repeater in the settings. The map then shows which repeaters relay to it and which people are in its direct range.
- **Repeater status:** log in to your repeater with its guest or its admin password. The header then shows the battery, the uptime, the noise floor, the airtime and the temperature of the repeater. "Details" lists all counters, the sensors and the neighbours that the repeater hears, and the map draws the links to these neighbours.
- **Who hears you:** a search finds the repeaters in direct range of your radio and shows how well each one hears you. A reach test shows how well a neighbour hears your repeater. A check on each channel message that you send shows if a neighbour of your repeater sent it on. See [Who hears you](#who-hears-you).
- **Notifications:** a popup at the bottom right of the screen, with a sound, for a direct message and for a mention of your name in a channel. The popup is a window of the app, so it shows also while the system is set to Do Not Disturb.
- **Advertise:** a button in the header sends an advert of your radio, to the nodes in range or to the whole mesh.
- **Radio setup:** install or update the MeshCore firmware on a board and give it its name.

## Requirements

- A radio with the MeshCore **companion** firmware, connected by USB, or by Wi-Fi with the Wi-Fi companion firmware. The Bluetooth firmware is not supported.
- Windows, macOS or Linux with [Node.js](https://nodejs.org) 20 or later. The packaged build has been made for Windows only.

A companion radio on USB serves one program at a time. Close other programs that use the radio before you start the app.

## Install it

On Windows, download the installer from the [releases](https://github.com/GrayJackal/hoptrail-meshcore/releases). The installer is not code-signed, so Windows shows a warning before the first start.

To run it from the source:

```powershell
npm install
npm start
```

The first start shows the "Choose your radio" page. Select the USB port of the radio. Then select "Connect" for a radio that runs MeshCore already, or "Set up a new radio" to install the firmware and give the radio its name.

After you choose a radio, the app opens that radio at each start, starts with the computer, and keeps running in the background when you close the window. The settings turn each of these off. The arrow at the top left of the dashboard goes back to the radio page.

GitHub Actions builds the installer for each version tag. To make an installer on your own computer:

```powershell
npm run package:local
```

To remove the app, use "Installed apps" in the Windows settings.

## Run it without a window

The same backend runs on a small computer, for example a Raspberry Pi, and you open the page in a browser:

```powershell
npm run headless -- --serial-port COM3
```

| Option | Meaning |
|---|---|
| `--serial-port <port>` | USB port of the radio, for example `COM3` or `/dev/ttyACM0` |
| `--tcp-host <address>` and `--tcp-port <port>` | A radio with the Wi-Fi companion firmware |
| `--http-port <port>` | Port of the page. The default is 8770. |
| `--listen-on-network` | Let other devices on your network open the page. The page has no password, so use this only on a network that you trust. |
| `--data-directory <path>` | Where the messages and settings are kept |

## Where the data is

Messages, routes and settings stay on your computer:

- Desktop app: the user data folder of the app (on Windows, `%APPDATA%\HopTrail MeshCore`).
- Without a window: `~/.hoptrail-meshcore`, or the folder that you give.

The position that you set for your radio in the settings is used on the map only. The app does not send it to the radio or to the mesh.

## Repeater status

> The repeater login is new. It was tested with a simulated radio (`tools/simulate-companion-radio.mjs`), not with a real repeater yet.

Choose your repeater in the settings, then select "Log in to see the battery" in the header. The repeater must be a contact on your radio.

- The guest password is enough to read the status. With the admin password, the repeater also gives the readings of all its sensors.
- The app reads the status after the login and then each 30 minutes. "Read again" in the details reads it immediately.
- Each read sends up to three small requests from your radio to the repeater: status, sensors and neighbours. A request contains no name and no position.
- The check of a sent channel message sends two more status requests for each message. "Check that a neighbour repeats each channel message that you send" in the settings turns it off.
- A repeater that restarts forgets a guest. The app then logs in again with the password that it has.
- The battery percentage is an estimate for one lithium-ion cell. For a different battery, read the voltage.

With "Keep the password on this computer", the desktop app writes the password to `repeater-passwords.json` in the data folder, in the protected form that the operating system gives (on Windows, the data protection of your user account). Without this option, and when the app runs without a window, the password stays in memory until the app stops. "Log out" deletes it.

## Who hears you

> These measurements are new. They were tested with a simulated radio (`tools/simulate-companion-radio.mjs`), not with a real radio yet.

"Sent" tells only that your radio transmitted. These four measurements tell who received it. Each one transmits small packets, so each one starts only when you ask for it, except the check of sent messages, which you can turn off in the settings.

| Measurement | Where | What it sends | What it tells |
|---|---|---|---|
| Repeaters in range of your radio | Radar button on the map | 2 discovery requests that no repeater relays | Each repeater in direct range answers with the SNR at which it heard your radio. The list shows that SNR and the SNR of the answer at your radio. The map draws these links for 6 hours. |
| Neighbours of your repeater | "Find neighbours" in the repeater details, or the radar button in the reach list | The command `discover.neighbors` to your repeater, 2 times | The repeater asks the repeaters in its direct range to answer, then the app reads its neighbour list again. A repeater adds a neighbour by itself only when it hears an advert with no hop, and it loses the list at a restart. Needs the admin password. Takes about 45 seconds. |
| Reach of your repeater | Antenna button on the map, or the play button of a neighbour in the repeater details | 3 trace packets on the path radio, repeater, neighbour, repeater, radio | Each relay adds the SNR at which it received the packet. The percentage is the share of packets that came back. "Hears your repeater at" is the SNR at the neighbour. Needs no login, but your radio must be in direct range of your repeater. |
| Onward check of a sent channel message | Chip on the message, and "sent on" in the header | 2 status requests to your repeater for each message | The repeater counts each repeat of a packet that it hears. The app reads the counters before the send and 8 seconds after your radio hears the repeater relay the message. A new duplicate is a repeat by a neighbour. Needs a login to the repeater. |

The chip on a sent message shows the number of repeats that the repeater heard. `0` means that the repeater sent the message and heard no repeat; a neighbour can still have received it. `?` means that a different packet arrived in the same time. `–` means that the repeater did not answer, or that its duplicate counter is full; a restart of the repeater sets the counter to zero.

The header also shows "hears you": the signal margin of your radio at your repeater, times the share of status requests that the repeater answered. 0 % is the lowest SNR that a radio can decode at the spreading factor, and 100 % is 15 dB above it. This value shows only while your radio reaches the repeater with no relay. "confirmed" is the share of your messages of the last 7 days that a repeater relayed (channel) or the person acknowledged (direct message).

The results of the range search and of the reach tests are kept in the data folder as `nodes-in-range-of-radio.json` and `repeater-reach-results.json`.

## Privacy

The app has no built-in position, region, name or account. It has no telemetry.

- The app never writes a position to the radio. The radio setup sets the name, the radio settings, the hop ID size and the clock only.
- A position that you set in the settings is used on the map of this computer only.
- The map shows the world until the radio gives a node with a position.
- The server of the app listens on this computer only, unless you start it with `--listen-on-network`.
- The password of your repeater goes to the radio only, which sends it to the repeater in an encrypted packet. The page of the app never gets it back.

The app makes these requests to the internet. None of them contains data of your radio, your contacts, your messages or a position.

| Request | When | To |
|---|---|---|
| Map tiles | When the map shows an area | Esri (ArcGIS Online). The tile server sees which area the map shows. |
| Public node list | One time each week, if the setting is on | map.meshcore.dev. The app downloads the full list and selects the nodes near your mesh on this computer. |
| Node names of the Portuguese network | With the public node list, only with the conventions set to Portugal | meshcore.pt |
| Firmware list and firmware files | When you open the radio setup | GitHub releases of meshcore-dev/MeshCore |
| Radio presets | When you open the radio setup | api.meshcore.nz |

The public node list is kept in the data folder as `public-node-directory.json`. To stop the download, clear "Download the positions of public repeaters" in the settings. The app then deletes the file.

Before you publish a copy of this project, make sure that the data folder is not part of it. The data folder contains your messages, your settings and the node list of your area.

## Radio setup and firmware

> The firmware install is new. It has not been tested on a real board yet. If an install fails, an ESP32 or nRF52 board stays in its bootloader, and the [MeshCore web flasher](https://flasher.meshcore.co.uk) can install the firmware again.

"Set up a new radio" on the first page, or "Set up or update this radio" in the settings, opens a guided setup:

1. **Radio.** The app reads the model that the radio reports and selects the matching board. For a new board, select the model.
2. **Firmware.** The app downloads the latest official MeshCore companion firmware for USB and checks its SHA-256 checksum. "Update" keeps the identity and the settings of the radio. "Clean install" erases the radio fully. ESP32 boards are written through the USB serial port. nRF52 boards take a UF2 file on their bootloader drive.
3. **Set up.** The name, the radio settings, the size of a hop ID in routes and the clock.

The setup has two sets of conventions. Select them in the setup or in the settings.

- **MeshCore defaults** (the default): a free name, and the radio keeps its radio settings and its hop ID size unless you select a different value.
- **Portugal (meshcore.pt)**: the name follows the rule of the Portuguese network for a client, for example `Alex C8` (C8 for 868 MHz, C4 for 433 MHz, `/M` for a mobile node). The setup suggests the "Portugal 868" radio settings and hop IDs of 2 bytes.

## How it is built

| Folder | Content |
|---|---|
| `src/backend` | The link to the radio ([meshcore.js](https://github.com/meshcore-dev/meshcore.js)), the decoder for received packets, the message archive, and a local web server. It has no dependency on Electron. |
| `src/desktop` | The Electron shell: window, tray icon, notifications. |
| `src/frontend` | The page: Lit components and a Leaflet map. |
| `tools` | Build scripts, a probe that checks a USB port for a companion radio, and a simulated companion radio for tests without hardware. |
| `test` | Checks of the frame formats and of the onward relay judgement. Run them with `npm test`. |

A hop in a route is the first 1 to 3 bytes of the key of a repeater. Where more than one known repeater matches, the map shows the nearest one.

## Code signing policy

See the [code signing policy](CODE_SIGNING_POLICY.md).
