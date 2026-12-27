// 复读区间使用曲目内时间。只在复读期间检查终点。
window.Practice = (() => {
  let rate = 1, a = null, b = null, timer, restore = false;
  const status = $('#loopStatus'), range = $('#loopRange');
  function draw() {
    clearInterval(timer);
    range.hidden = a == null;
    status.textContent = a == null ? '' : 'A ' + a.toFixed(2) + ' 秒' +
      (b == null ? ' · 请设置终点' : ' 至 B ' + b.toFixed(2) + ' 秒');
    if (a == null) return;
    const duration = pbDuration() || 1;
    range.style.left = a / duration * 100 + '%';
    range.style.width = ((b ?? a) - a) / duration * 100 + '%';
    cancelCrossfade();
    clearGaplessQueue();
    if (b != null) timer = setInterval(() => {
      if (!pbPaused() && pbTime() >= b - .035 * rate) pbSeek(a);
    }, 25);
  }
  function reset() { a = b = null; draw(); }
  function mark(start, end) {
    if (!Number.isFinite(start) || !pbDuration() || start < 0 || start >= pbDuration() ||
        (end != null && end - start < .4)) {
      status.textContent = '请先播放歌曲，起点和终点至少相隔 0.4 秒。';
      return;
    }
    a = start; b = end; draw();
    if (b != null) pbSeek(a);
  }
  $('#markA').onclick = () => mark(pbTime(), null);
  $('#markB').onclick = () => {
    if (a == null) status.textContent = '请先设置起点。';
    else mark(a, pbTime());
  };
  $('#resetAB').onclick = reset;
  $('#lnInner').addEventListener('contextmenu', e => {
    const i = Number(e.target.closest('.ln')?.dataset.i);
    if (!S.lyrics[i]) return;
    e.preventDefault();
    const offset = curLyricOffset();
    mark(Math.max(0, S.lyrics[i].t - offset),
      Math.min(pbDuration(), S.lyrics[i+1] ? S.lyrics[i+1].t - offset : pbDuration()));
  });
  function apply() {
    audio.preservesPitch = true;
    audio.defaultPlaybackRate = audio.playbackRate = rate;
    syncClock();
  }
  function setSpeed(value) {
    if (rate === value) return;
    cancelCrossfade();
    rate = value;
    $('#rateLabel').textContent = rate + '×';
    $('#rateSlider').value = rate;
    for (const btn of $('#speedSteps').children) btn.setAttribute('aria-pressed', String(parseFloat(btn.textContent) === rate));
    const switchOutput = rate !== 1 ? S.excl.active : restore;
    restore = rate !== 1 && (restore || S.excl.active);
    if (switchOutput && curTrack()) {
      clearGaplessQueue();
      void playAt(S.i, {forceShared: rate !== 1, seekTo: pbTime(), autoplay: !pbPaused()});
    }
    apply();
  }
  onTransport('loadedmetadata', apply);
  $('#rateSlider').oninput = e => setSpeed(Number(e.target.value));
  for (const value of [.5,.75,1,1.25,1.5,1.75,2]) {
    const btn = document.createElement('button');
    btn.className = 'ghost mini';
    btn.setAttribute('aria-pressed', String(rate === value));
    btn.textContent = value + '×';
    btn.onclick = () => setSpeed(value);
    $('#speedSteps').append(btn);
  }
  return {reset, altered: () => rate !== 1, busy: () => rate !== 1 || a != null};
})();
