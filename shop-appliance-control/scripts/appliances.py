"""Operate configured shop appliances through Home Assistant."""
import argparse
import ipaddress
import json
import math
import os
from pathlib import Path
import re
import stat
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

CONFIG_DIR = Path.home() / ".config/shop-appliance-control"
DOMAINS = {"tv": "media_player", "ac": "climate", "fridge": "sensor"}
MODES = ("cool", "heat", "dry", "fan_only", "auto", "heat_cool", "off")
OFFLINE = {"unknown", "unavailable"}


class ControlError(Exception):
    pass


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Gateway:
    def __init__(self, url):
        if not isinstance(url, str):
            raise ControlError("此设备需要配置 Home Assistant 网关地址。")
        parsed = urlsplit(url)
        if (parsed.scheme not in {"http", "https"} or not parsed.hostname
                or parsed.username or parsed.password or parsed.query or parsed.fragment
                or parsed.path not in {"", "/"}):
            raise ControlError("请配置 Home Assistant 的 HTTP(S) 根地址。")
        self.url = url.rstrip("/")
        token = os.environ.get("SHOP_HA_TOKEN", "").strip()
        if not token:
            path = CONFIG_DIR / "token"
            if not path.is_file() or stat.S_IMODE(path.stat().st_mode) != 0o600:
                raise ControlError("请设置 SHOP_HA_TOKEN，或配置权限为 0600 的本地令牌文件。")
            token = path.read_text().strip()
        if not token or not re.fullmatch(r"[A-Za-z0-9._~-]+", token):
            raise ControlError("Home Assistant 令牌为空或格式无效。")
        self.headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
        self.opener = build_opener(NoRedirects())

    def request(self, path, payload=None):
        data = None if payload is None else json.dumps(payload).encode()
        request = Request(self.url + "/api/" + path, data=data, headers=self.headers)
        try:
            with self.opener.open(request, timeout=5) as response:
                return json.load(response)
        except HTTPError as error:
            raise ControlError(f"网关在 {path} 返回 HTTP {error.code}。") from None
        except (URLError, TimeoutError, OSError, ValueError):
            raise ControlError(f"无法读取网关响应（{path}）。") from None

    def state(self, entity):
        state = self.request(f"states/{entity}")
        if not isinstance(state, dict) or "state" not in state or "attributes" not in state:
            raise ControlError(f"实体 {entity} 的状态响应格式无效。")
        return state


def load_devices():
    path = Path(os.environ.get("SHOP_APPLIANCE_CONFIG", CONFIG_DIR / "devices.json"))
    if not path.is_file():
        raise ControlError(f"尚未配置设备。请按接入指南创建 {path}。")
    config = json.loads(path.read_text())
    devices = config["devices"]
    if not isinstance(devices, dict) or not devices:
        raise ControlError("设备配置至少需要一个具名设备。")
    for name, device in devices.items():
        kind = device["kind"]
        if kind == "tv" and "local_ip" in device:
            ip = ipaddress.IPv4Address(device["local_ip"])
            if not any(ip in ipaddress.ip_network(network) for network in (
                "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"
            )) or not device.get("local_name"):
                raise ControlError(f"{name} 需要内网 IPv4 地址和电视返回的设备名称。")
            continue
        domain = DOMAINS.get(kind)
        if not domain or not valid_entity(device["entity"], domain):
            raise ControlError(f"{name} 的类型与实体 ID 不匹配。")
        if "setpoint_entity" in device:
            if kind != "fridge" or not valid_entity(device["setpoint_entity"], "number"):
                raise ControlError(f"{name} 的温控实体必须是冰箱的 number 实体。")
            minimum, maximum = device["min_c"], device["max_c"]
            if not finite_number(minimum) or not finite_number(maximum) or minimum > maximum:
                raise ControlError(f"{name} 的冰箱温控范围无效。")
    return config.get("url"), devices


def valid_entity(entity, domain):
    return isinstance(entity, str) and re.fullmatch(rf"{domain}\.[a-z0-9_]+", entity)


def finite_number(value):
    return type(value) in {int, float} and math.isfinite(value)


def summarize(state):
    attrs = state["attributes"]
    keys = ("unit_of_measurement", "temperature", "current_temperature", "hvac_modes", "hvac_action")
    return {"state": state["state"], **{key: attrs[key] for key in keys if key in attrs}}


def action_for(args, gateway, device):
    kind = device["kind"]
    entity = device["entity"]
    temperature = args.temperature
    if temperature is not None and not finite_number(temperature):
        raise ControlError("请输入有效的摄氏温度。")
    setpoint = device.get("setpoint_entity")
    if kind == "fridge":
        if args.power or args.mode or temperature is None or not setpoint:
            raise ControlError("冰箱支持读取温度。调温需配置专用温控实体和范围。")
        attrs = online(gateway, setpoint)["attributes"]
        if attrs.get("unit_of_measurement") != "°C":
            raise ControlError("冰箱温控实体必须使用摄氏度。")
        check_temperature(temperature, attrs.get("min"), attrs.get("max"), attrs.get("step"))
        check_temperature(temperature, device["min_c"], device["max_c"])
        return setpoint, "set_value", {"value": temperature}, {"state": temperature}

    state = online(gateway, entity)
    attrs = state["attributes"]
    if args.power:
        if args.mode or temperature is not None:
            raise ControlError("开关命令请单独执行。制冷并设温可组合模式与温度。")
        return entity, f"turn_{args.power}", {}, {"power": args.power}
    if kind != "ac" or (not args.mode and temperature is None):
        raise ControlError("电视支持开关。空调支持开关、设定模式和温度。")
    if args.mode and args.mode not in attrs.get("hvac_modes", []):
        raise ControlError(f"空调未报告支持 {args.mode} 模式。")
    if temperature is None:
        return entity, "set_hvac_mode", {"hvac_mode": args.mode}, {"state": args.mode}

    if (args.mode or state["state"]) == "off":
        raise ControlError("空调当前或目标模式为关闭。请指定要使用的制冷或制热模式。")
    if not attrs.get("supported_features", 0) & 1:
        raise ControlError("空调未报告支持单一目标温度。")
    unit = attrs.get("temperature_unit")
    if unit is None:
        unit = gateway.request("config").get("unit_system", {}).get("temperature")
    if unit != "°C":
        raise ControlError("当前网关的空调温控必须使用摄氏度。")
    check_temperature(temperature, attrs.get("min_temp"), attrs.get("max_temp"), attrs.get("target_temp_step"))
    params = {"temperature": temperature}
    expected = params.copy()
    if args.mode:
        params["hvac_mode"] = args.mode
        expected["state"] = args.mode
    return entity, "set_temperature", params, expected


def check_temperature(value, minimum, maximum, step=None):
    if not all(map(finite_number, (minimum, maximum))) or not minimum <= value <= maximum:
        raise ControlError(f"温度超出允许范围，或网关未报告有效范围（{minimum} 至 {maximum} °C）。")
    if finite_number(step) and step > 0:
        steps = (value - minimum) / step
        if not math.isclose(steps, round(steps), abs_tol=1e-6):
            raise ControlError(f"温度必须符合设备支持的 {step} °C 步长。")


def online(gateway, entity):
    state = gateway.state(entity)
    if state["state"] in OFFLINE:
        raise ControlError(f"{entity} 当前状态为 {state['state']}，无法安全执行操作。")
    return state


def matches(state, expected, kind):
    current = summarize(state)
    if "power" in expected:
        if expected["power"] == "off":
            return current["state"] in {"off", "standby"}
        active = {"on", "idle", "playing", "paused", "buffering"} if kind == "tv" else set(MODES) - {"off"}
        return current["state"] in active
    for key, target in expected.items():
        actual = current.get(key)
        if finite_number(target):
            try:
                if math.isclose(float(actual), target, abs_tol=0.01):
                    continue
            except (ValueError, TypeError):
                pass
            return False
        if actual != target:
            return False
    return True


def apply_action(args, gateway, device):
    entity, action, params, expected = action_for(args, gateway, device)
    domain = entity.split(".", 1)[0]
    payload = {"entity_id": entity, **params}
    if args.dry_run:
        return {"dry_run": True, "action": f"{domain}.{action}", "payload": payload}
    try:
        gateway.request(f"services/{domain}/{action}", payload)
    except ControlError as error:
        raise ControlError(f"{error} 写入未获确认，请先查询状态。") from None
    state = None
    for delay in (0, 0.5, 1):
        time.sleep(delay)
        try:
            state = gateway.state(entity)
        except ControlError:
            continue
        if matches(state, expected, device["kind"]):
            return {"result": "网关回读匹配", "state": summarize(state)}
    return {"result": "网关已接受请求，回读未确认", "state": summarize(state) if state else None}


def local_tv_request(device, path):
    opener = build_opener(ProxyHandler({}), NoRedirects())
    try:
        with opener.open(f"http://{device['local_ip']}:6095/{path}", timeout=4) as response:
            result = json.load(response)
    except (OSError, ValueError):
        raise ControlError("电视遥控接口未返回确认，请核对电视当前状态后再试。") from None
    if not isinstance(result, dict) or result.get("status") != 0:
        raise ControlError("电视遥控接口未确认请求。")
    return result.get("data")


def operate_local_tv(args, device):
    if args.command == "set":
        if not args.tv_key or args.power or args.mode or args.temperature is not None:
            raise ControlError("直连电视请用 --tv-key。power 是遥控器电源键，会切换当前状态。")
        if args.dry_run:
            return {"dry_run": True, "tv": device["local_name"], "key": args.tv_key}

    info = local_tv_request(device, "request?action=isalive")
    if not isinstance(info, dict) or info.get("devicename") != device["local_name"]:
        raise ControlError("IP 返回的设备名称与配置不符，请核对电视的当前 IP。")
    if args.command == "status":
        return {"device": info["devicename"], "reachable": True, "screen_state": "接口未提供"}

    local_tv_request(device, f"controller?action=keyevent&keycode={args.tv_key}")
    return {"result": "电视已确认收到按键", "key": args.tv_key, "screen_state": "接口未提供"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("list")
    commands.add_parser("status").add_argument("device")
    control = commands.add_parser("set")
    control.add_argument("device")
    control.add_argument("--power", choices=("on", "off"))
    control.add_argument("--mode", choices=MODES)
    control.add_argument("--temperature", type=float)
    control.add_argument("--tv-key", choices=("power", "home", "back", "up", "down",
                                              "left", "right", "enter", "volumeup", "volumedown"))
    control.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    try:
        url, devices = load_devices()
        if args.command == "list":
            output = devices
        else:
            device = devices.get(args.device)
            if device is None:
                raise ControlError(f"未找到设备 {args.device}。请先运行 list。")
            if "local_ip" in device and device["kind"] == "tv":
                output = operate_local_tv(args, device)
            else:
                if args.command == "set" and args.tv_key:
                    raise ControlError("--tv-key 适用于已配置局域网直连的电视。")
                gateway = Gateway(url)
                if args.command == "status":
                    output = summarize(gateway.state(device["entity"]))
                    if "setpoint_entity" in device:
                        output["setpoint"] = summarize(gateway.state(device["setpoint_entity"]))
                else:
                    output = apply_action(args, gateway, device)
        print(json.dumps(output, ensure_ascii=False, indent=2))
        return 0
    except ControlError as error:
        print(error, file=sys.stderr)
        return 1
    except (OSError, TypeError, ValueError, KeyError, OverflowError):
        print("设备配置或网关响应格式有误，请核对接入指南。", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
