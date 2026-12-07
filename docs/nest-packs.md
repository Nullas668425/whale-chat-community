# 小窝素材包

素材包是一个 UTF-8 JSON 文件，最大 4 MB。把 PNG 或 JPEG 图片用 Base64 编码成 `data:image/png;base64,…` 这样的数据地址。角色动作与家具推荐用透明 PNG。

可以复制 [示例包](../examples/moonlit-nest.json)，替换想修改的图片，并用 App 预览。Windows 和 Android 使用同一种格式。`tools/create-sample-art.py` 可重新生成示例，需要 Python 和 Pillow。

## 文件字段

- `version` 固定为 `1`，`name` 是素材包名称。
- `background` 是整张房间背景。推荐横向 3 比 2。
- `actions` 是角色动作图。`stand` 必填，可加入 `blink`、`walk`、`sit`、`sleep`、`happy`、`shy`、`sad` 和 `eat`。每个动作包含 1 到 8 帧，帧含 `image` 和 `ms` 两个字段。`ms` 为 80 到 5000 毫秒。缺省动作使用 `stand`。
- `furniture` 最多 12 件。每件含 `image`、`x`、`y`、`width`。数值采用房间的百分比。坐标定位家具底部中央，宽度范围为 1% 到 100%。背景里已经画好的家具也可以随背景替换。
- `table` 是可选的餐桌图片。替换后，饭碗和拖拽喂饭仍由场景控制。

角色各帧尽量使用相同尺寸和落脚点。先预览坐下、走路和小睡，再启用。导入失败或取消后，App 会恢复原场景。素材包只保存数据，脚本和远程图片地址不属于该格式。
