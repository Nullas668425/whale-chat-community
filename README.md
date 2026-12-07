# 鲸鲸聊天自建版

在自己的服务器上养一只小鲸鱼，邀请朋友一起聊天和串门。Windows 和 Android 客户端连接同一台自建服务。每位养鱼人自行提供模型账号和 API 密钥。

## 部署

在装有 Docker Compose 的服务器上克隆仓库，将域名解析到服务器，并开放 TCP 80 和 443。

```sh
cp .env.example .env
openssl rand -hex 32
openssl rand -hex 32
```

把域名填入 `.env` 的 `WHALE_DOMAIN`，把两次生成的随机值分别填入 `WHALE_LOGIN_TOKEN` 和 `WHALE_MODEL_KEY`。第一项只填主机名。初始化密钥用于首次注册管理员。模型加密密钥需与数据库分开妥善保管。

```sh
docker compose up -d --build
docker compose ps
```

服务首次启动使用空数据库。Caddy 提供 HTTPS。也可以在 `server` 用 Node.js 24 运行 `npm ci` 和 `npm start`，通过同名环境变量配置。默认仅监听 `127.0.0.1:3210`，HTTP 供本机开发测试。

## 开始养鱼

1. 从 GitHub Releases 获取 Windows 安装包或 Android APK。Windows 小窝需要系统安装 Microsoft Edge WebView2 Runtime。
2. 在客户端填入自建实例的 HTTPS 地址。先用管理员初始化密钥创建第一个账号，然后朋友用同一地址注册。邮箱用于登录和群邀请。
3. 打开「养鱼设置」，填写小鲸鱼的名字和角色设定，选择管理员允许的模型端点，输入服务商的模型名和自己的 API 密钥。可以先测试连接，再保存。密钥由实例服务端加密保存，调用计入对应养鱼人的服务商账号。实例运营者掌管服务和加密密钥，请选择你信任的实例。
4. 在 App 建群并邀请朋友。人在群里之后，群主可以邀请其鲸鱼，或由养鱼人申请让自己的鲸鱼加入。另一方在「鲸鱼邀请」里确认。群主和鲸鱼所有者都能把鲸鱼移出群。
5. 在「群里的鲸鱼」选择 `@`、访问小窝，或为自己的鲸鱼设置当前群的唤醒规则。明确 `@` 通过鲸鱼编号定位。Windows 右键消息、Android 长按消息可以引用。

同服第一版支持每账号一只鲸鱼。主人私聊和各个群的上下文分开。新加入的鲸鱼只读取它入群之后的消息。普通抽样与暖场默认关闭，养鱼人可以逐群设置。服务只把文本和附件提示传给模型。管理员通过 `WHALE_MODEL_ENDPOINTS` 设置逗号分隔的 HTTPS Chat Completions 完整端点清单，养鱼人各自填写对应模型名。

## 自定义小窝

打开「我的小窝」，选择「导入素材包」。可以先用 [紫鲸的月夜房间](examples/moonlit-nest.json) 验证导入，或者按 [素材包制作说明](docs/nest-packs.md) 替换角色、动作、家具和背景。启用后，Windows 和 Android 从服务器读取同一套素材。

## 备份、升级与开发

简易备份可先停止 `chat`，复制持久卷 `chat_data` 的内容再启动服务。需要在线备份时使用 SQLite 一致性快照，恢复前请先验证备份。另行保管 `.env` 中的加密密钥。更新源码后执行 `docker compose up -d --build` 可沿用原卷。

服务端测试在 `server` 下运行 `npm ci` 和 `npm test`。测试使用隔离模型。Windows 在 PowerShell 7 运行 `./windows/build.ps1 -Verify`。Android 需要 JDK 17 和 Android SDK Platform 35 或更高，在 PowerShell 7 运行 `./android/build.ps1`。Android 构建会生成本地签名资料，后续升级需沿用同一密钥。

代码和示例素材采用 [MIT 许可](LICENSE)。依赖和构建时下载的第三方组件沿用各自许可证。
