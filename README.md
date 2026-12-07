# 店内家电控制

**大冰的小屋**

这是一个 Codex Skill 和局域网手机遥控器。手机遥控器支持在多台兼容的小米／REDMI 电视之间切换，发送方向键、频道、音量、静音和电源指令。投屏功能调用电视的无线投屏入口，镜像授权和设备选择由手机系统处理。

## 接入

1. 将 `shop-appliance-control` 放到本机 Codex 的技能目录，按 [接入与联调](shop-appliance-control/references/setup.md) 配置设备。
2. 在 Mac 上双击 `tv-remote/打开遥控器.command`，或用 Node.js 20+ 运行 `node tv-remote/server.mjs`。
3. 用服务首次启动时生成的本机 `~/.config/shop-tv-remote/access-key` 配对遥控器。手机和电视需要能访问运行遥控器的局域网主机。可在手机浏览器打开遥控器的 `/mobile` 页面并添加到主屏幕。

电视直连示例保存到 `~/.config/shop-appliance-control/devices.json`。将示例地址和设备名称改成实机值。还可用同一个文件配置 Home Assistant 网关、空调和冰箱。

```json
{
  "devices": {
    "店内电视": {
      "kind": "tv",
      "local_ip": "192.168.1.20",
      "local_name": "电视报告的完整设备名称"
    }
  }
}
```

电源键用于切换状态。待机唤醒、频道切换和投屏取决于电视型号、信号源和手机系统。
