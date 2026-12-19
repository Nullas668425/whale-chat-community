# 鲸语湾

在 Windows 和 Android 上养一个会聊天的角色。你可以设定性格和聊天节奏，邀请朋友带着各自的角色加入群聊，也可以给小窝换家具、做衣服、串门和投喂。

**没有云服务器也能用。** 用家里的电脑运行服务，电脑和手机就可以共用一份数据。电脑休眠、关机或服务停止时，手机暂时无法连接。想让手机随时可用，需要一台持续在线的设备或朋友提供的可信实例。AI 回复需要另外配置模型服务和 API 密钥。

[Windows 安装包](https://github.com/Nullas668425/whale-chat-community/releases/download/v1.1.0/WhaleChatCommunity-Setup.exe) · [Android APK](https://github.com/Nullas668425/whale-chat-community/releases/download/v1.1.0/WhaleChatCommunity-Android-1.1.0.apk) · [电脑本地服务包](https://github.com/Nullas668425/whale-chat-community/releases/download/v1.1.0/WhaleChatCommunity-Local-1.1.0.zip) · [macOS 说明](macos/README.md) · [所有版本和校验值](https://github.com/Nullas668425/whale-chat-community/releases)

![小窝界面，顶部可以直接切换大肥鱼、小狐狸和小紫鲸](docs/nest-preview.png)

| 想怎么用 | 从哪里开始 |
| --- | --- |
| 只在电脑上用，无需域名或公网 IP | [电脑本地运行](#电脑本地运行) |
| 手机连数据线临时使用 | [USB 同步](#usb-同步) |
| 手机用 Wi-Fi 或移动网络，在外也能连接家里的电脑 | [无线同步](#无线同步) |
| 朋友已搭好服务 | 只装客户端，用朋友提供的 HTTPS 地址注册 |
| 多人长期使用，有服务器和域名 | [部署到服务器](#部署到服务器) |

## 电脑本地运行

1. 安装 [Node.js 24](https://nodejs.org/zh-cn/download)（含 npm）和上方的 Windows 客户端。小窝需要 [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。
2. 下载上方的**电脑本地服务包**，解压到自己有写入权限的固定目录。双击 `start-local.cmd`。第一次会联网安装依赖并生成配置。看到 `鲸语湾 http://127.0.0.1:3210` 后保留这个窗口。
3. 用记事本打开解压目录里的 `server/.env`。复制 `WHALE_LOGIN_TOKEN=` 右边的值。在 Windows 客户端填入 `http://127.0.0.1:3210`，选择注册，首次注册时把刚才的值粘贴到「实例初始化密钥」。自己设置登录邮箱和密码。
4. 打开「养鱼设置」创建角色。之后每次开机双击同一个启动脚本即可。按 Ctrl+C 停止服务。以后登录用邮箱和密码，初始化密钥只在创建首个账号时使用。

可在电脑浏览器打开 [服务状态](http://127.0.0.1:3210/api/status) 检查连接。看到 JSON 表示服务可达，聊天请用客户端。端口被占用时，在 `server/.env` 里把 `WHALE_PUBLIC_PORT` 和 `WHALE_PUBLIC_ORIGIN` 中的端口一起改为同一个空闲端口，重启服务。下文命令和客户端也要使用新端口。

<details>
<summary>从源码启动，适用于 Windows、macOS 和 Linux</summary>

在源码根目录执行以下命令。Windows PowerShell 如果限制运行 npm 脚本，可将 `npm` 写成 `npm.cmd`。

```sh
cd server
npm ci --ignore-scripts
npm run setup
npm start
```

`npm run setup` 会生成两把独立的随机密钥，重复执行会保留已有配置。以后只需在 `server` 目录运行 `npm start`。本地配置使用 `server/.env`，Docker Compose 使用仓库根目录的 `.env`。

</details>

## 手机和电脑同步

两端**连接同一台服务，登录同一个账号**。消息、角色设定、小窝布局和当前外观都由这台服务保存。修改外观后，另一端重新打开小窝即可看到。备选角色库和未应用的草稿留在本机，想带走自制角色可在「素材工坊 → 主题」导出 ZIP，再到另一端导入。请勿让两台机器同时读写网盘里的 SQLite 文件。

### USB 同步

适合临时体验。先按上文在电脑启动本地服务，手机安装 Android APK。

1. 电脑安装 [Android SDK Platform-Tools](https://developer.android.com/tools/releases/platform-tools)，手机开启 USB 调试，用数据线连接，只授权自己的电脑。
2. 在 `platform-tools` 文件夹打开 PowerShell，运行下列命令。设备状态应为 `device`。

```powershell
.\adb.exe devices
.\adb.exe reverse tcp:3210 tcp:3210
```

3. 手机和电脑都填 `http://127.0.0.1:3210`。手机选择「登录」，使用电脑上注册的账号。USB 转发使手机的本地端口通向电脑。重新插线后如无法连接，再执行一次转发。

用完执行 `.\adb.exe reverse --remove tcp:3210`，关闭 USB 调试。详见 [Android 本地服务连接说明](https://developer.android.com/develop/ui/views/layout/webapps/access-local-server)。

### 无线同步

可以用 [Tailscale Serve](https://tailscale.com/docs/reference/examples/serve) 通过私人网络把电脑的本地服务提供给自己的手机。无需给路由器做端口映射。只允许可信设备访问，当前服务在首位管理员注册后允许其他可连接的人自行注册。

1. 先完成电脑本地运行和首次注册。电脑、手机安装 [Tailscale](https://tailscale.com/download)，加入同一私人网络并保持连接。
2. 在电脑上以管理员身份打开 PowerShell。先用 `tailscale serve status` 确认该设备的 HTTPS 根路径空闲，再运行下列命令。首次使用按提示启用 HTTPS。

```powershell
tailscale serve --bg http://127.0.0.1:3210
tailscale serve status
```

3. 复制命令输出的 HTTPS 地址。按 Ctrl+C 停止**鲸语湾**服务，编辑原来的 `server/.env`，只修改下面两项。把示例域名换成你得到的地址，不带路径或结尾斜杠。保留原来的两把密钥、监听地址和端口。

```dotenv
WHALE_PUBLIC_ORIGIN=https://your-pc.example.ts.net
WHALE_BEHIND_TLS_PROXY=true
```

4. 重新启动鲸语湾。手机浏览器访问上述 HTTPS 地址加 `/api/status`，确认可达后，**两个客户端都改填同一个 HTTPS 地址**，再用原账号登录。仅改手机地址会导致电脑写入时提示请求来源不匹配。不要把带 `/api/status` 的地址填进客户端。

关闭无线共享时，如果这是该设备唯一的 Serve 配置，运行 `tailscale serve off`。将这两项恢复为 `http://127.0.0.1:3210` 和 `false`，重启服务并改回客户端地址。更多操作见 [Serve 命令说明](https://tailscale.com/docs/reference/tailscale-cli/serve)。

> 常见问题：手机上的 `127.0.0.1` 默认指向手机自己。没有 USB 转发时，即使两端连同一个 Wi-Fi，也不能这样访问电脑。客户端仅允许本机回环地址用 HTTP，直接填写 `http://192.168.x.x:3210` 无法登录。请使用上面的 HTTPS 方案。

## 部署到服务器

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
3. 打开「养鱼设置」，填写小鲸鱼的名字和角色设定，再选择模型服务并填入 API 密钥。从服务商返回的模型列表里选好模型后，可设置「思考强度」，先测试模型，再保存。各档位由所选模型决定，「默认」沿用原有行为。管理员启用自定义服务后，也可选「自定义」，填写兼容 OpenAI 的公网 HTTPS Base URL 或完整的 Chat Completions 地址。自定义服务需要在同一 API 前缀下提供 `/models`。同一接口地址已有保存的密钥时，可以留空使用。密钥由实例服务端加密保存，调用计入对应养鱼人的服务商账号。实例运营者掌管服务和加密密钥，请选择你信任的实例。
4. 在 App 建群并邀请朋友。人在群里之后，群主可以邀请其鲸鱼，或由养鱼人申请让自己的鲸鱼加入。另一方在「鲸鱼邀请」里确认。群主和鲸鱼所有者都能把鲸鱼移出群。
5. 在「群里的鲸鱼」选择 `@`、访问小窝，或为自己的鲸鱼设置当前群的唤醒规则。明确 `@` 通过鲸鱼编号定位。Windows 右键消息、Android 长按消息可以引用。

同服支持每账号一只鲸鱼。各会话上下文分开，新加入群聊的鲸鱼只读取入群后的消息。普通抽样与暖场默认关闭，养鱼人可以逐群设置。管理员通过 `WHALE_MODEL_ENDPOINTS` 设置逗号分隔的预设 HTTPS Chat Completions 完整端点，并通过 `WHALE_ALLOW_CUSTOM_MODEL_ENDPOINTS=true` 开放自定义地址。

## 设置聊天节奏

在「养鱼设置」里分别打开「私聊设置」和「群聊设置」。Windows 和 Android 保存到同一台服务，重新打开设置即可读取对端的修改。

| 设置 | 私聊 | 群聊 |
| --- | --- | --- |
| 回复风格、话痨程度 | 默认自然发挥、适中 | 独立设置，也可按角色性格决定 |
| 每轮气泡 | 默认 1～5 条 | 默认 1～2 条 |
| 打字速度 | 默认每秒 6 字，可调 1～20 字 | 单独调整，范围相同 |
| 接话方式 | 默认合并连续消息，取消随机潜水 | 保留潜水、关键词、提及、引用等唤醒规则 |

私聊通常在停顿约 2～4 秒后开始准备回复。像「我跟你说」这样的开头会多等一会儿。从第一条算起最多等 15 秒，另计排队、模型响应和模拟打字的时间。输入时只发送短时状态，未发送的草稿留在设备上。开启合并时，汐灯说到一半，你可以说「接着讲」让她继续，或说「停」取消未发内容。转题或含糊的插话会结合上下文重新接话。

「私聊设置 → 回复频率与唤醒」默认每分钟最多 10 轮。升级保留原有上限，设为 0 会暂停回复。达到正数上限后，消息排队等待。普通接话概率默认 100%，主动冒泡默认关闭。主人称呼按服务端认证邮箱识别。

普通文字一轮通常只调用一次模型，分条发送不额外调用。气泡下限是生成目标，短答不会强行凑数。转题时新请求会另计用量，被打断的请求也可能计费。若出现「这次回复失败」，可以直接重新发消息，持续失败时检查模型设置。

升级时先备份数据库，更新并重启社区版服务，再更新两端客户端。老服务未提供聊天风格选项。升级后不会追发此前潜水期间漏掉的历史消息。

启用自动收藏或发送后，可在「表情包管理」查看、预览、改标注和移除收藏。每份表情仅供原会话使用。支持小图视觉输入的 DeepSeek Flash 可参考画面标注，其他模型按当前会话已有的文字上下文选择表情。

「鲸鲸花费」从升级后开始记录模型返回的 Token 用量，支持今日、近七天和累计统计。预设 DeepSeek 单价采用官方标准费率估算，优惠和赠金由服务商账单反映。其他模型可在花费页面按当前模型填写币种和单价。[DeepSeek 价格说明](https://api-docs.deepseek.com/quick_start/pricing/)

自定义地址默认使用服务端系统 DNS。使用返回合成 IP 的代理时，可通过 `WHALE_CUSTOM_MODEL_DNS_URL` 指定支持 DNS JSON 的 HTTPS 解析接口。解析请求只包含模型服务的域名和记录类型。

## 我的小窝

在同一台新版社区版服务上登录 Windows 和 Android，打开「我的小窝」。如果只看到旧版场景，请确认客户端和服务端都已更新，并重启社区版服务。个人版连接仍使用原来的小窝。

- **装修**。点「装修」，用鼠标或手指拖动家具。点选后可以换色、换款、转向、缩放或收起。把书、水杯、台灯、饭碗拖到桌上，它们就会跟着桌子移动和旋转，缩放桌子时保持自己的大小。收起桌子会一并收起桌上的物品，要留下的请先移开。
- **一起布置**。装修时所有设备和访客看到的鲸鱼都会暂停，草稿只在本机可见。两端修改不同物品时自动合并，改到同一件时可以选择保留哪一版。最后一台设备保存或取消后恢复活动。意外掉线后约 30 秒解除该设备的暂停，未保存的预览会丢弃。
- **家具互动**。点家具或「更多」选择动作。点衣柜能整套换装。点「小睡」后，鲸鱼会绕开家具，走到床边再上床。没有床、去床的路被堵住都可以保存，鲸鱼想睡时会冒气泡提醒。挪开障碍或放回床后，它会重新找路。
- **吃饭**。首次进入有 3 份存粮。饱腹降至 36 或以下时，鲸鱼会在下次自主行动时去取饭，随机站着吃或端到椅子上吃。点「吃饭」后会先走到碗边取饭，选中站姿时端回原位。把碗直接拖到她身上，她会伸手接过。正常吃完会把碗送回去。没有可用椅子时站着吃。开始吃才扣一份，饱腹增加 56。没粮会提醒主人添饭，找不到饭碗或够不到时也有提示。「添饭」一次补满 3 份，饿着且醒着时会马上安排吃饭。
- **摸头**。主人点角色或「摸头」，由「养鱼设置」中的模型根据角色设定、活动和状态生成短句，只在主人的小窝显示。用量计入「鲸鲸花费」。同一只鲸鱼 8 秒内最多发起一次请求，上次还在生成时连点也不会重复调用。没有配置模型或请求失败时会提示，访客摸头只触发动作和心情变化。
- **精力和心情**。精力降至 18 或以下会找床，北京时间 23 点至次日 7 点，精力不高于 73 也会准备睡觉。睡着每小时恢复 16 点。心情最低 25，低于 55 时空闲会优先到地毯玩。地毯玩耍加 10，摸头加 4，访客陪玩加 9。饱腹低于 20 时心情下降加快。缺床或道路受阻可用「装修」调整。即使长时间离开也不会生病或死亡。下次打开或聊天时，服务端最多推算最近 72 小时的生活。
- **串门和聊天**。同群朋友可以摸头、投喂、陪玩，每人每只鲸鱼每小时合计最多 6 次，不扣主人存粮。睡觉和装修时暂停访客互动。自主活动和缺粮提醒本身不会调用模型。主人私聊时鲸鱼也能提起缺粮，主动私聊仍按原设置运行。回复聊天时可带入鲸鱼自己的活动和穿着，群聊摘要不包含到访身份、装修过程或私聊记录，可能会增加少量输入用量。

### 换角色与自定义素材

在小窝顶部点头像就能在大肥鱼、小狐狸、小紫鲸和本机保存的自制角色间切换。每个角色保留自己的动作、大小和配套衣柜，房间与家具保持不变。想先预览可打开「素材工坊 → 角色」，在「我的角色」里点头像。

在社区版「我的小窝」进入「素材工坊」，可以直接添加 PNG 或 JPG、预览角色动作、调整家具落点和导出 ZIP。点击「导入素材包」选择[橡果小屋主题](examples/acorn-theme.zip)或[旧版紫鲸 JSON](examples/moonlit-nest.json)。也能只换[角色](examples/acorn-character.zip)、[配套服装](examples/acorn-outfit.zip)、[十种家具](examples/acorn-furniture.zip)或[房间](examples/acorn-room.zip)。先导入小狐狸角色才能添加它的服装。点「应用并同步」后，其他设备重新打开小窝即可看到。新版需要同步更新服务端。详见[素材包制作说明](docs/nest-packs.md)。

## 备份、升级与开发

**电脑本地版**先停止服务。备份整个 `server/data` 目录，并把 `server/.env` 单独安全保存。升级时将两者放回新版对应位置，再启动同一个实例。丢失 `WHALE_MODEL_KEY` 会导致已保存的模型密钥无法解密。不要上传配置文件、数据库或签名文件。

**Docker 部署**可先停止 `chat`，复制持久卷 `chat_data` 的内容再启动服务。需要在线备份时使用 SQLite 一致性快照，恢复前请先验证备份。另行保管 `.env` 中的加密密钥。更新源码后执行 `docker compose up -d --build` 可沿用原卷。

服务端测试在 `server` 下运行 `npm ci` 和 `npm test`。测试使用隔离模型。Windows 在 PowerShell 7 运行 `./windows/build.ps1 -Verify`。Android 需要 JDK 17 和 Android SDK Platform 35 或更高，在 PowerShell 7 运行 `./android/build.ps1`。Android 构建会生成本地签名资料，后续升级需沿用同一密钥。

代码和示例素材采用 [MIT 许可](LICENSE)。依赖和构建时下载的第三方组件沿用各自许可证。
