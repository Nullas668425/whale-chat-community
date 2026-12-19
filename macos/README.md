# macOS 客户端与本地服务

鲸语湾 macOS 版本把 SwiftUI 客户端、独立菜单栏服务和 Node 服务端放在同一个应用包中。服务数据保存在用户目录，客户端退出后菜单栏服务仍可运行。

## 下载

GitHub Releases 提供两个安装包

- `WhaleChatCommunity-macOS-1.2.0-beta.1-arm64.dmg` 适用于 Apple 芯片
- `WhaleChatCommunity-macOS-1.2.0-beta.1-x86_64.dmg` 适用于 Intel

将 DMG 中的「鲸语湾」拖入「应用程序」，打开应用后选择「在这台 Mac 开服」。首次注册时，从菜单栏鲸鱼图标复制管理员初始化密钥。之后客户端和本机服务会使用同一份数据。

## 首次打开

当前版本使用免费 ad hoc 签名，没有 Apple Developer ID 公证。macOS 可能显示无法验证开发者的提示。确认下载地址和 SHA-256 后，在 Finder 中按住 Control 点按应用，选择「打开」，再确认一次。也可以按 Apple 的说明处理未验证应用
<https://support.apple.com/zh-cn/102445>

## 服务与数据

服务默认只监听 `127.0.0.1:3210`。本机服务数据位于

`~/Library/Application Support/WhaleChatCommunity/Server`

客户端的「社区」菜单可以启动服务、打开数据目录和切换登录后恢复。自动恢复默认关闭，手动停止服务后不会在下一次登录时启动。服务版本变化前会在同一目录的 `backups` 中创建数据和配置备份。

「登录后恢复服务」需要在系统设置的「登录项」中批准菜单栏助手。关闭此选项不会删除已有聊天数据。

## 校验值

```text
4541d871a5596cc62e024124be76d4a94f970412f2eaa561604a7e5235057a46  WhaleChatCommunity-macOS-1.2.0-beta.1-arm64.dmg
e7c0a8603db8eec59f4522ca06afdc9bbd9fb2948a82c80953df1358a967cc2e  WhaleChatCommunity-macOS-1.2.0-beta.1-x86_64.dmg
```

## 版本范围

此预发布版本覆盖客户端登录、注册、权限与个人设置、私聊、群聊、群成员与邀请、媒体和语音、鲸鱼与模型、用量与花费、行为设置以及个人小窝。Apple 芯片和 Intel 安装包均由 GitHub Actions 的对应 macOS runner 构建并从 DMG 复制后检查。

未在实体 Mac 上验证的内容包括首次安装的 Gatekeeper 提示、真实麦克风权限、系统登录项恢复、真实手机连接和真实付费模型调用。使用模型前请先检查模型服务的费用和密钥配置。
