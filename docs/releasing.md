# 发布 XYZ LanXfer

## 更新密钥

发布者使用仓库外的 Ed25519 私钥。默认路径为 `~/.lanxfer/update-signing-key.pem`，也可以用环境变量 `LANXFER_SIGNING_KEY` 指定文件路径。私钥要单独备份，保持仅本人可读。仓库只包含 `src/main/update-key.js` 公钥。

已有发布通道必须继续使用原密钥。只有建立独立分支并准备自建更新通道时才运行 `npm run keygen`，它会写入新公钥并拒绝覆盖已有私钥。独立发布还须同步修改 `src/main/releases.js` 的仓库地址和项目链接。旧客户端不会接受更换密钥后的更新。

## 版本流程

1. 在干净的发布工作区运行 `npm ci`，用 `npm version patch --no-git-tag-version` 或同类命令同步更新两个版本文件。正式版本使用三段数字。
2. 运行测试、打包并签名。测试在本地模拟 SSH 中转，不需要服务器。完整打包使用 macOS。

   ```bash
   npm test
   npm run preview
   npm run dist
   npm run release
   node scripts/check-release.js
   ```

3. 核对 `dist/update.json` 中三个安装包的版本、名称和大小。在临时目录挂载两份镜像并检查应用。手工核对便携版。确认提交和截图不包含真实设备信息、账户、路径或密钥。提交代码，推送 main 和同名版本标签。
4. 在 GitHub 创建正式 Release。只上传以下五个文件，不要上传整个 `dist/` 或构建日志。

   ```bash
   version=$(node -p 'require("./package.json").version')
   git tag "v$version"
   git push origin main "v$version"
   gh release create "v$version" --verify-tag --latest --generate-notes \
     "dist/XYZ-LanXfer-$version-arm64.dmg" \
     "dist/XYZ-LanXfer-$version-x64.dmg" \
     "dist/XYZ-LanXfer-Setup-$version.exe" \
     "dist/XYZ-LanXfer-$version-portable.exe" dist/update.json
   ```

5. 从公开地址检查 `releases/latest/download/update.json`。在旧版测试配置下检查更新，确认只提供匹配平台的新版本。同步 XYZ Suite 的介绍和截图。

签名覆盖平台、版本和安装包 SHA-256。客户端下载时从已知仓库和版本构造地址，校验文件长度与哈希后才触发安装。Windows 便携版本身不作为自动更新载荷。可额外运行 `npm run release:lan` 将安装包放进本机局域网更新缓存。
