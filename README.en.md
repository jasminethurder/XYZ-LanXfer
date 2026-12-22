<sub>[← XYZ Suite](https://github.com/jasminethurder/XYZ-Suite/blob/main/README.en.md)</sub>

<div align="center">

<img src="assets/icon.png" width="96" alt="XYZ LanXfer icon">

# XYZ LanXfer

Send files, folders, screenshots and text between Macs and Windows PCs on the same local network.

[简体中文](README.md) · **English**　|　[**Download the latest release**](https://github.com/jasminethurder/XYZ-LanXfer/releases/latest)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/dark.png">
  <img src="docs/light.png" width="100%" alt="Transfer center with sample devices, files, speeds and progress">
</picture>

## Install

Choose the file for each computer from [Releases](https://github.com/jasminethurder/XYZ-LanXfer/releases/latest). The interface is in Simplified Chinese.

| Platform | File | Steps |
|---|---|---|
| Apple silicon Mac | `*-arm64.dmg` | Drag the app to Applications, eject the disk image and launch the app |
| Intel Mac | `*-x64.dmg` | Same steps |
| Windows x64 | `XYZ-LanXfer-Setup-*.exe` | Run the installer for one-click updates |
| Windows x64 portable | `*-portable.exe` | Run directly. Updates require manual installation |

Requires macOS 13 or later on Mac. The app is not notarized by Apple. Windows installers have no Authenticode signature. Check the source before opening. Allow local network access on Mac and private network access in Windows Firewall.

**Moving from LanXfer 1.1.2**　Quit the old app and manually install the public release once. The update signing key has changed. The app keeps the original data directory, history, display name and preferences. Review the name and clipboard preferences on each device.

## Transfer

1. Launch on both computers. If discovery fails, copy the address from 设置 → 接收 (Settings → Receive) and press + on the other computer. Discovery uses UDP 17791 and transfers start at TCP 17790.
2. Drop files in 传输中心 (Transfer Center), choose the recipients and confirm. Dropping into an individual conversation sends directly. 全部设备 targets every online device.
3. The receiver accepts files and text automatically. Turn on 接收前确认 (Ask before receiving) in the lower left to review each transfer. Unanswered requests expire after 45 seconds. The default destination is Downloads/LanXfer. Existing files get a numbered suffix.
4. Search across devices, filter by status or select a row to return to the conversation. The right-hand action cancels, retries, copies or reveals an item.

Group sends skip offline devices. Returning online never triggers a new send. Retry manually if needed. A transfer in progress can still resume after a brief interruption.

**Upgrading from 1.2.0**　The previous Ask mode changes to automatic receipt. A paused LAN receiver stays paused. Review the switch on each receiving computer.

Use ⌘0 for Transfer Center, ⌘1–9 to switch devices, ⌘O to choose files, ⌘⇧V to send the clipboard, ⌘F to search and ⌘, for settings. Replace ⌘ with Ctrl on Windows.

## Network and privacy

Use a trusted LAN. Discovery advertises the display name, ID, platform, app version, port, confirmation preference and available updates. Direct transfers use unencrypted HTTP. Names and IDs are self-reported. With automatic receipt, anyone who can reach the app's port can send files and text. Pausing new LAN transfers leaves discovery running.

New installations use a random display suffix and leave automatic clipboard writes off. Message history and file paths are stored locally. Clearing history keeps the files. The optional SSH relay uses a server you control. Upgrade both ends to 1.2.1 or newer. Before uploading, the sender waits for a fresh heartbeat from the same receiver session. This may take a few seconds. The confirmation switch also applies to relay downloads. Anyone with access to that directory can read its contents.

Installed builds check GitHub daily by default. Use 设置 → 关于与更新 to check manually or disable automatic online checks. Packages from GitHub and LAN peers are verified with Ed25519 signatures and SHA-256 before installation. Verified installers are cached for LAN sharing. A writable app directory is required for Mac replacement.

## Development

Use Node.js 22.12 or later. Run `npm ci`, then `npm start`. Run `npm test` for transfer, relay, consent and update tests. Use `npm run dist:mac` on macOS or `npm run dist:win` to package. See [release instructions](docs/releasing.md) and the [MIT license](LICENSE).
