<sub>[← 返回 XYZ 全家桶](https://github.com/jasminethurder/XYZ-Suite)</sub>

<div align="center">

<img src="assets/icon.png" width="96" alt="XYZ LanXfer 图标">

# XYZ LanXfer

在 Mac 和 Windows 之间传文件、文件夹、截图和文字。两台电脑打开应用，就能在同一局域网中发现彼此。

**简体中文** · [English](README.en.md)　|　[**下载最新版**](https://github.com/jasminethurder/XYZ-LanXfer/releases/latest) · [安装](#安装) · [使用](#使用) · [隐私与网络](#隐私与网络) · [从源码构建](#从源码构建)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/dark.png">
  <img src="docs/light.png" width="100%" alt="传输中心显示设备、今日收发量、传输进度和文件记录。截图使用演示数据">
</picture>

## 安装

在两台电脑上分别下载[最新 Release](https://github.com/jasminethurder/XYZ-LanXfer/releases/latest) 中对应平台的文件。版本号随发布变化，无需下载 `update.json`。

| 平台 | 选择的文件 | 安装方法 |
|---|---|---|
| Mac · Apple 芯片 | 以 `-arm64.dmg` 结尾 | 打开镜像，把 XYZ LanXfer 拖到「应用程序」，推出镜像后再启动 |
| Mac · Intel | 以 `-x64.dmg` 结尾 | 同上 |
| Windows x64 | `XYZ-LanXfer-Setup-版本号.exe` | 运行安装程序，按提示安装，支持一键更新 |
| Windows x64 便携版 | 以 `-portable.exe` 结尾 | 双击运行。更新时需手动安装，系统通知可能受限 |

Mac 需要 macOS 13 或更高版本。应用未经 Apple 公证，Windows 包没有 Authenticode 签名。请核对下载来源。Mac 首次打开如被阻止，可在「系统设置 → 隐私与安全性」中查看「仍要打开」。系统询问时允许本地网络访问。Windows 防火墙仅在可信的专用网络上放行。

**从 LanXfer 1.1.2 升级**　公开版启用了新的更新签名密钥。先退出旧版，手动安装一次 1.2.0 或更高版本。应用沿用旧的数据目录、接收位置、历史和设备名。升级后请在「设置 → 通用」核对对外显示的名称，并检查剪贴板偏好。建议两端都升级，以便等待对方确认接收。

## 使用

1. **选内容**。把文件拖进传输中心，或点「选择文件」「文件夹」「剪贴板」。核对接收设备后点发送。选中左侧单台设备后，拖放文件会直接发给它。在「全部设备」里发送会发给所有在线设备。
2. **确认接收**。接收端默认显示发件设备和来源地址。确认是预期的发送方再接收。45 秒内没有确认会拒绝本次请求。可在左下角切换为自动接收或暂停新请求。
3. **查找和重试**。传输中心显示实时速度、当天已完成任务的收发量和所有设备的记录。点一条记录跳转到对应会话。点右侧图标取消任务、重试发送、复制文字或定位文件。右键记录还可转发或删除。
4. **连接中断**。应用运行期间，大文件短暂断线会尝试续传，离线设备的发送请求会排队。关闭应用会中断未完成的任务，重新打开后可重试。同名文件自动加序号。默认保存在「下载/LanXfer」，可按设备分目录。

如果找不到对方，在「设置 → 接收」复制本机地址，在另一台电脑的设备列表点「+」手动连接。检查是否允许本地网络、两台电脑是否能互相访问。自动发现使用 UDP 17791，传输默认使用 TCP 17790，被占用时会顺延。

| 快捷键 | 操作 |
|---|---|
| ⌘0 / ⌘1–9 | 返回传输中心 / 切换设备 |
| ⌘O / ⌘⇧V | 选择文件 / 发送剪贴板 |
| ⌘F / ⌘N / ⌘, | 搜索记录 / 添加设备 / 设置 |

Windows 使用 Ctrl 代替 ⌘，Shift 代替 ⇧。在会话中按 Enter 发送文字，Shift + Enter 换行。

## 隐私与网络

- **只在可信网络使用**。局域网通过 UDP 发现设备，以明文 HTTP 直传。设备名与 ID 由对方提供，接收确认不能验证对方身份。不要暴露端口到公网。暂停接收仍会广播设备信息，完全退出应用可停止发现。
- **附近设备可见的信息**包括设备显示名、随机 ID、系统架构、应用版本、监听端口、是否询问接收及可分享的更新版本。新安装默认用系统类型和随机后缀命名。发现消息不含 SSH 账号、服务器路径或本机接收目录。
- **本机记录**包含消息、设备、文件名和路径。Mac 数据保存在 `~/Library/Application Support/LanXfer-desktop`，Windows 使用 `%APPDATA%\LanXfer-desktop`。默认隐藏接收通知详情，新安装默认不覆盖剪贴板。在「关于与更新」清空记录可保留已接收文件。
- **可选 SSH 中转**默认关闭。不同网络的设备可自行配置同一个受信任的 SSH 账号与目录。需要系统 OpenSSH 和支持 sh、tar 的服务器。启用后，中转内容会暂存在服务器目录下的 `lanxfer2/`，接收端自动取件，局域网确认与暂停不适用于中转。服务器管理员和有目录权限的人可以读取内容。首次设置免密登录会添加本机公钥，应用不保存服务器密码。

## 检查更新

安装版默认每天向 GitHub 请求一次版本清单，也可在「设置 → 关于与更新」中手动检查或关闭联网检查。下载前验证 Ed25519 签名，下载后核对字节数和 SHA-256。更新时先完成或取消排队和传输中的任务。Mac 需要应用所在目录可写，Windows 便携版只提供下载。

验证通过的安装包会缓存在本机，供其他局域网设备获取。局域网更新使用同一把公钥。检查更新无需上传传输记录或文件。

## 从源码构建

使用 Node.js 22.12 或更高版本及 npm。打包 Mac 版需在 macOS 上操作。

```bash
git clone https://github.com/jasminethurder/XYZ-LanXfer.git
cd XYZ-LanXfer
npm ci
npm start
```

```bash
npm test           # 直连、断点续传、模拟中转、接收确认和两种更新来源
npm run preview    # 用独立的临时配置和演示数据生成两套截图
npm run dist:mac   # Apple 芯片和 Intel 的 DMG
npm run dist:win   # Windows x64 安装版和便携版
```

`src/main` 负责网络、文件和系统集成，`src/preload.js` 连接窗口与主进程，`src/renderer` 使用 Preact 和 htm。构建资源保存在 `build/`，产物在 `dist/`。维护者请参阅[发布流程](docs/releasing.md)。

## 许可证

[MIT](LICENSE)
