const connection = document.querySelector('#connection');
const feedback = document.querySelector('#feedback');
const dialog = document.querySelector('#cast-dialog');
const castFeedback = document.querySelector('#cast-feedback');
const video = document.querySelector('#video');
const castVideo = document.querySelector('#video-cast');
const mobilePage = location.pathname === '/mobile';
const receivedToken = new URLSearchParams(location.hash.slice(1)).get('key');
if (receivedToken) {
  sessionStorage.setItem('remoteKey', receivedToken);
  if (mobilePage) localStorage.setItem('shopTvRemoteKey', receivedToken);
  else history.replaceState(null, '', location.pathname);
}
const token = sessionStorage.getItem('remoteKey') ??
  (mobilePage ? localStorage.getItem('shopTvRemoteKey') : null) ?? '';

const pairing = document.querySelector('#pair-form');
pairing.hidden = Boolean(token);
pairing.addEventListener('submit', (event) => {
  event.preventDefault();
  const key = document.querySelector('#pair-key').value.trim();
  if (!key) return;
  location.hash = 'key=' + encodeURIComponent(key);
  location.reload();
});

if (mobilePage) {
  const manifest = document.createElement('link');
  manifest.rel = 'manifest';
  manifest.href = token ? '/mobile.webmanifest?key=' + encodeURIComponent(token) : '/mobile.webmanifest';
  document.head.append(manifest);
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  const install = document.querySelector('#mobile-install');
  install.hidden = standalone;
  install.addEventListener('click', () => {
    const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    document.querySelector('#install-instructions').textContent = ios
      ? '用 Safari 打开此页，点「分享」→「添加到主屏幕」，开启「作为网页 App 打开」，再点「添加」。'
      : '打开手机浏览器的菜单，选择「添加到主屏幕」或「创建快捷方式」。';
    document.querySelector('#install-dialog').showModal();
  });
}

async function api(path, method = 'GET') {
  const response = await fetch('/api/' + path, {method, headers: {'X-Remote-Key': token}});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

const devicePicker = document.querySelector('#device-picker');
const deviceSelect = document.querySelector('#device-target');
const receiverFeedback = document.querySelector('#receiver-feedback');
let currentTv = '';
let statusVersion = 0;

function tvPath(path, id = currentTv) {
  return id ? path + '?tv=' + encodeURIComponent(id) : path;
}

async function checkStatus() {
  const version = ++statusVersion;
  try {
    await api(tvPath('status'));
    if (version !== statusVersion) return;
    connection.dataset.state = 'online';
    connection.textContent = '电视在线';
  } catch (error) {
    if (version !== statusVersion) return;
    connection.dataset.state = 'offline';
    connection.textContent = token ? '暂未连通' : '缺少访问密钥';
    if (!token) feedback.textContent = error.message;
  }
}

async function startRemote() {
  if (token) {
    try {
      const devices = await api('tvs');
      const saved = localStorage.getItem('shopTvRemoteTarget');
      currentTv = devices.find((tv) => tv.id === saved)?.id ?? devices[0]?.id ?? '';
      for (const tv of devices) {
        deviceSelect.add(new Option(tv.label + ' · 尾号 ' + tv.host.split('.').pop(), tv.id));
      }
      deviceSelect.value = currentTv;
      devicePicker.hidden = devices.length < 2;
    } catch {
      // The first configured TV remains the default if the device list is temporarily unavailable.
    }
  }
  await checkStatus();
}
startRemote();
setInterval(checkStatus, 12000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) checkStatus();
});
deviceSelect.addEventListener('change', () => {
  currentTv = deviceSelect.value;
  localStorage.setItem('shopTvRemoteTarget', currentTv);
  connection.dataset.state = 'pending';
  connection.textContent = '连接中';
  feedback.textContent = '';
  receiverFeedback.textContent = '';
  checkStatus();
});

for (const button of document.querySelectorAll('[data-key]')) {
  button.addEventListener('click', async () => {
    const key = button.dataset.key;
    const target = currentTv;
    const destination = key === 'cast' ? receiverFeedback : feedback;
    destination.textContent = '正在发送…';
    try {
      await api(tvPath('key/' + key, target), 'POST');
      if (currentTv !== target) return;
      destination.textContent = key === 'cast' ? '电视已接收打开投屏的指令，请在手机上选择电视。' : '电视已确认收到按键';
    } catch (error) {
      if (currentTv === target) destination.textContent = error.message;
    }
  });
}
document.querySelector('#open-cast').addEventListener('click', () => dialog.showModal());

const videoInput = document.querySelector('#video-file');
videoInput.addEventListener('change', async () => {
  const file = videoInput.files[0];
  if (!file) return;
  video.pause();
  video.removeAttribute('src');
  video.load();
  video.hidden = true;
  castVideo.hidden = true;
  if (file.size > 500 * 1024 * 1024) {
    castFeedback.textContent = '请选择 500 MB 以内的视频。';
    return;
  }
  videoInput.disabled = true;
  castFeedback.textContent = '正在准备局域网视频…';
  try {
    const mime = file.type || (file.name.toLowerCase().endsWith('.mov') ? 'video/quicktime' : 'video/mp4');
    const response = await fetch('/api/video', {
      method: 'POST',
      headers: {'X-Remote-Key': token, 'Content-Type': mime},
      body: file,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    video.src = result.url;
    video.hidden = false;
    castVideo.hidden = false;
    castFeedback.textContent = '视频就绪，请选择电视。也可使用播放器上的 AirPlay 按钮。';
  } catch (error) {
    castFeedback.textContent = error.message;
  } finally {
    videoInput.disabled = false;
    videoInput.value = '';
  }
});
castVideo.addEventListener('click', async () => {
  try {
    if (typeof video.webkitShowPlaybackTargetPicker === 'function') {
      video.webkitShowPlaybackTargetPicker();
    } else if (typeof video.remote?.prompt === 'function') {
      await video.remote.prompt();
    } else {
      castFeedback.textContent = '当前浏览器没有视频投屏入口，请在手机相册中投屏或使用系统镜像。';
    }
  } catch {
    castFeedback.textContent = '未连接视频接收端，请检查电视的投屏页面，或使用手机系统镜像。';
  }
});
video.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', () => {
  if (video.webkitCurrentPlaybackTargetIsWireless) castFeedback.textContent = '已连接无线播放设备';
});
