# 接入与联调

1. 确认店里已有的控制 App 或网关，以及设备品牌、型号和摆放位置。此版本的客户端使用 Home Assistant。已有设备集成时，在 Home Assistant 的状态页确认每个实体 ID 和动作支持情况。电视还要核实待机时能否被唤醒。只有红外遥控的电视或空调可按型号接入兼容网关，优先使用明确开关指令。冰箱没有联网测温时可接入兼容温度传感器。
2. 在 Mac 上把下方示例保存到 `~/.config/shop-appliance-control/devices.json`，把地址和实体 ID 换成真实值。只保留已核实的设备。也可用 `SHOP_APPLIANCE_CONFIG` 指向其他文件。
3. 在 Home Assistant 的用户资料里生成长效访问令牌，保存到同目录下的 `token` 文件并将权限设为 `chmod 600`，或由本地会话注入 `SHOP_HA_TOKEN`。店内可信网络可使用内网 HTTP，跨网访问使用可信 HTTPS 或 VPN。Mac 需能访问网关。
4. 执行 `list`，再逐台执行 `status <名称>`。用 `set <名称> --dry-run ...` 检查操作与参数。现场获准试机后再执行实际操作，并核对设备反馈。冰箱调温只在厂商集成提供可写的温控实体时配置，由店方按设备和存放要求确定允许范围。

```json
{
  "url": "http://homeassistant.local:8123",
  "devices": {
    "大厅电视": {"kind": "tv", "entity": "media_player.shop_tv"},
    "大厅空调": {"kind": "ac", "entity": "climate.shop_ac"},
    "吧台冰箱": {"kind": "fridge", "entity": "sensor.fridge_temperature"}
  }
}
```

有可写温控时，在冰箱设备对象中增加 `setpoint_entity`（Home Assistant 的 `number.*` 实体）、`min_c` 和 `max_c`（允许的摄氏度范围）。脚本会同时校验网关报告的范围和步长。空调调温要求网关以摄氏度运行并提供单一目标温度能力。

## 遥控器和手动设备

- 电视或空调若使用红外遥控，先按品牌和型号在 Home Assistant 的红外集成中核对设备支持情况。能联网的电视也可优先用其原生集成。红外电视须能映射为 `media_player.*`。可用 Universal Media Player 接上已知的开关动作和可靠的状态来源。若电视只有开关同键且读不到当前状态，先保留手动操作，避免执行「关电视」时反而把它打开。
- 空调需要兼容原遥控协议且能创建 `climate.*` 的集成，才能执行任意温度设定。单向红外的回读可能仅反映网关记录，原遥控器的操作也可能导致状态不同步。
- 手动旋钮冰箱可先接入适合冷藏环境的温度传感器。等型号确认支持电子温控后，再配置调温功能。

红外接入参考 [Home Assistant 红外指南](https://www.home-assistant.io/connectivity/infrared/) 与 [Universal Media Player](https://www.home-assistant.io/integrations/universal/)。

## 店内 REDMI 电视

实机为 REDMI 智能电视 A75 2025 款，系统版本 `OS3.0.101.0.PSTAATV`。电视已配置同网直连，状态查询和方向键均有实机 API 回复。设备映射使用 `kind: tv`、`local_ip`（电视网络页的当前 IPv4）与 `local_name`（接口返回的完整设备名称）。纯直连电视配置可省略网关 URL。接口可达与屏幕是否亮起是两件事，现场分别验证进入待机、待机唤醒和完全关机后的行为。[小米官方产品规格](https://www.mi.com/redmi-tvs/a75-2025/specs)

接口参考 [Home Assistant REST API](https://contributors.home-assistant.io/core/internals/rest-api/)。
