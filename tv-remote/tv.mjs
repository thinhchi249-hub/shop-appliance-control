import net from 'node:net';

export const keys = {
  power: 26, mute: 164, channelUp: 166, channelDown: 167,
  up: 19, down: 20, left: 21, right: 22, ok: 23,
  volumeUp: 24, volumeDown: 25, home: 3, back: 4,
};

function sendKey(host, port, keyCode) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({host, port});
    let pending = Buffer.alloc(0);
    let action = 0;
    socket.setTimeout(3000);
    socket.on('timeout', () => socket.destroy(new Error('电视遥控接口响应超时')));
    socket.on('error', reject);
    socket.on('close', () => reject(new Error('电视连接已断开')));
    socket.on('connect', send);
    socket.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 3) {
        const end = 3 + pending.readUInt16BE(1);
        if (pending.length < end) return;
        const packet = pending.subarray(0, end);
        pending = pending.subarray(end);
        if (packet[0] !== 4 || packet.length < 10 || packet[3] !== 2 ||
            packet.readUInt32BE(4) !== action + 1) continue;
        if (packet.subarray(11).toString() !== 'success') {
          socket.destroy(new Error('电视拒绝了遥控指令'));
          return;
        }
        if (action === 0) {
          action = 1;
          send();
        } else {
          resolve();
          socket.end();
          return;
        }
      }
    });

    function send() {
      const fields = [
        [1, 0], [2, action], [3, keyCode], [4, 0], [5, 0], [6, 0],
        [7, 0, true], [8, 0, true], [10, -1], [11, 0x101],
      ];
      const packet = Buffer.alloc(10 + fields.reduce((size, field) => size + (field[2] ? 9 : 5), 0));
      packet[0] = 4;
      packet.writeUInt16BE(packet.length - 3, 1);
      packet[3] = 1;
      packet.writeUInt32BE(action + 1, 4);
      packet.writeUInt16BE(packet.length - 10, 8);
      let offset = 10;
      for (const [tag, value, wide] of fields) {
        packet[offset++] = tag;
        if (wide) {
          packet.writeBigInt64BE(BigInt(value), offset);
          offset += 8;
        } else {
          packet.writeInt32BE(value, offset);
          offset += 4;
        }
      }
      socket.write(packet);
    }
  });
}

export function television(host, expectedName, httpPort = 6095, remotePort = 6091) {
  async function request(path, query) {
    const url = new URL(path, 'http://' + host + ':' + httpPort);
    url.search = new URLSearchParams(query);
    const response = await fetch(url, {redirect: 'error', signal: AbortSignal.timeout(3000)});
    const data = await response.json();
    if (!response.ok || data.status !== 0) throw new Error('电视未确认操作');
    return data.data;
  }

  async function status() {
    const info = await request('/request', {action: 'isalive'});
    if (info?.devicename !== expectedName) throw new Error('电视 IP 或设备名称已变更');
    return {name: info.devicename, connected: true};
  }

  return {
    status,
    async command(command) {
      if (command !== 'cast' && !Object.hasOwn(keys, command)) throw new Error('未知按键');
      await status();
      if (command === 'cast') {
        await request('/controller', {
          action: 'startapp', type: 'packagename', packagename: 'com.xiaomi.mitv.smartshare',
        });
      } else {
        await sendKey(host, remotePort, keys[command]);
      }
    },
  };
}
