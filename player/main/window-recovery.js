'use strict';

// Electron 的工作区和窗口边界都使用 DIP。保持正常位置不变，副屏移除后才按可见工作区收拢。
function fitToWorkArea(bounds, area, mini = false) {
  const minW = mini ? 340 : 860;
  const minH = mini ? 102 : 560;
  const width = Math.max(minW, Math.min(bounds.width, area.width, mini ? 560 : Infinity));
  const height = Math.max(minH, Math.min(bounds.height, area.height, mini ? 160 : Infinity));
  return {
    x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)),
    width, height
  };
}

function watchWindow({ win, screen, powerMonitor, mini, send }) {
  let timer;
  const reposition = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (win.isDestroyed() || win.isMinimized() || win.isMaximized() || win.isFullScreen()) return;
      const bounds = win.getBounds();
      const next = fitToWorkArea(bounds, screen.getDisplayMatching(bounds).workArea, mini());
      if (Object.keys(next).some(k => next[k] !== bounds[k])) win.setBounds(next, false);
    }, 180);
  };
  const suspend = () => send('win:state', { power: 'suspend' });
  const resume = () => { send('win:state', { power: 'resume' }); reposition(); };
  const events = [
    [screen, 'display-removed', reposition], [screen, 'display-metrics-changed', reposition],
    [powerMonitor, 'suspend', suspend], [powerMonitor, 'resume', resume],
    [win, 'restore', reposition]
  ];
  for (const [target, key, fn] of events) target.on(key, fn);
  win.once('closed', () => {
    clearTimeout(timer);
    for (const [target, key, fn] of events) target.off(key, fn);
  });
}

module.exports = { fitToWorkArea, watchWindow };
