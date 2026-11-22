[English](README.md) | 简体中文 | [日本語](README.ja.md)

# OpenChamber Command Code Usage

一个轻量的 OpenChamber 扩展，直接在 OpenChamber 中显示 Command Code 使用量。

## 预览

![Command Code Usage preview](assets/preview.png)

## 功能

- 显示套餐和账户状态
- 显示月度已用金额、总额度、百分比、剩余额度和计费周期结束日期
- 近期用量窗口可在 1 至 24 小时之间选择（会记住选择）
- 显示 5 小时和每周使用窗口、百分比及重置时间
- 显示当前计费周期的请求数、费用、输入/输出 token 数和成功率
- 支持手动刷新；面板打开时自动刷新一次，保持打开时每五分钟刷新一次
- 聊天面板中的 **Work Status** 区域用四行紧凑显示同样的 Current、Monthly、5 小时和每周计量条，打开时每分钟刷新

## 使用要求

- 支持 Extension 的 OpenChamber
- Command Code 的 API 密钥，或同一台机器上的 Command Code 登录

### 密钥来源

扩展按以下顺序查找密钥：

1. **Settings → Integrations → Command Code**（推荐）。`Authorization` 头由
   OpenChamber 添加，密钥不会从磁盘读取。
2. `~/.commandcode/auth.json`（`{"apiKey": "…"}`）。在本机登录 Command Code 时写入。
3. 通过 OpenCode 的 Command Code 插件登录时的提供商存储。

只有在扩展以 `network` 权限获得批准后才会出现 Integrations 卡片。没有密钥或
API 拒绝该密钥时，扩展到上面的文件回退。

## 安装

仓库中已经包含 OpenChamber 运行所需的构建文件。通过 Git URL 安装时，
OpenChamber 不会替扩展执行 `npm install` 或构建 TypeScript，因此仓库会提交
`panel/main.js` 和 `service/main.js`。

## 在 OpenChamber 中安装

1. 打开 OpenChamber。
2. 进入 **Settings → Extensions**。
3. 粘贴 `https://github.com/dai1012/openchamber-commandcode-usage`。
4. 点击 **Add**。
5. 批准 network 与 local service 权限。

## 工作原理

```text
OpenChamber panel
    ↓
扩展 local service
    ↓
Command Code API (api.commandcode.ai)
```

面板通过 OpenChamber host 调用扩展的本地服务。服务读取本机的 Command Code
登录信息，直接调用 billing/usage API，并将解析后的 usage 返回给面板。

## 隐私 / 安全

- 扩展按以下顺序读取并认证 Command Code 凭据：`COMMAND_CODE_API_KEY` / `COMMANDCODE_API_KEY` / `CMD_API_KEY` 环境变量 → `~/.commandcode/auth.json` → OpenCode 的 provider 存储（`~/.local/share/opencode/auth.json`）。
- API key 仅在请求时读取，不会保存、记录日志，也不会发送到 Command Code API 之外的任何地方。
- local service 仅监听 localhost（`127.0.0.1`）。
- 扩展不会向第三方服务器上传 usage 数据。
- API 错误正文不会返回给面板，只返回简短的固定消息。

## 平台兼容性

已验证：

- Windows
- OpenChamber 2.8.0，Command Code `goat` 套餐

其他平台在存在 Command Code 登录信息时，理论上可能可用；但目前不宣称已验证。

## 开发

仓库包含 TypeScript 源码、测试以及 OpenChamber 所需的构建文件：

```sh
npm install
npm test
npm run build
```

`panel/main.js` 是浏览器 IIFE。`service/main.js` 是 OpenChamber local-service
contract 要求的 Node service 入口。
