'use strict';
(() => {
  const $ = (selector, parent = document) => parent.querySelector(selector);
  const $$ = (selector, parent = document) => [...parent.querySelectorAll(selector)];
  const clock = seconds => [Math.floor(seconds / 60), Math.floor(seconds % 60)]
    .map(value => String(value).padStart(2, '0')).join(':');

  // The Pages build supplies the exact repository, including on custom domains.
  const match = location.hostname.match(/^([a-z0-9-]+)\.github\.io$/i);
  const project = location.pathname.split('/').filter(Boolean)[0];
  const github = $('meta[name="repository"]').content || (match &&
    'https://github.com/' + match[1] + '/' + (project && !project.endsWith('.html') ? project : location.hostname));
  if (github && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(github)) {
    for (const link of $$('[data-repo]')) {
      link.href = github + link.dataset.repo;
      link.hidden = false;
    }
  }

  const menu = $('#site-nav'), toggle = $('.mobile-toggle');
  function openMenu(show) {
    menu.classList.toggle('open', show);
    toggle.setAttribute('aria-expanded', show);
    toggle.setAttribute('aria-label', show ? '收起导航' : '展开导航');
    $('use', toggle).setAttribute('href', show ? '#close' : '#menu');
  }
  toggle.addEventListener('click', () => openMenu(!menu.classList.contains('open')));
  document.addEventListener('click', e => { if (!toggle.contains(e.target)) openMenu(false); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && menu.classList.contains('open')) { openMenu(false); toggle.focus(); }
  });
  const links = $$('a[href^="#"]', menu);
  const sections = links.map(link => $(link.hash));
  let current = 0;
  function markSection() {
    const last = document.documentElement.scrollHeight - window.innerHeight - scrollY < 4;
    const target = last ? links.length - 1 : Math.max(0, sections.findLastIndex(el => el.getBoundingClientRect().top <= 119));
    if (current === target) return;
    links[current]?.removeAttribute('aria-current');
    links[target].setAttribute('aria-current', 'location');
    current = target;
  }
  addEventListener('scroll', markSection, {passive:true});
  addEventListener('resize', markSection);
  markSection();

  const song = $('#music'), sound = $('.sound'), musicToggle = $('#music-toggle'), slider = $('.wave input');
  const bars = [10,8,9,10,8,11,8,6,6,5,13,12,8,8,8,8,10,9,9,5,4,10,24,23,20,18,17,9].map(h => {
    const bar = document.createElement('b');
    bar.style.height = h + 'px';
    $('.wave span').appendChild(bar);
    return bar;
  });
  function musicStatus() {
    $('use', musicToggle).setAttribute('href', song.paused ? '#play' : '#pause');
    musicToggle.setAttribute('aria-label', (song.paused ? '播放' : '暂停') + '《晨光》原曲');
    sound.classList.toggle('playing', !song.paused);
    const t = song.ended ? 0 : song.currentTime;
    slider.value = t;
    slider.setAttribute('aria-valuetext', clock(t) + ' / 01:17');
    $('#music-time').textContent = t ? clock(t) : '01:17';
    bars.forEach((bar,i) => bar.classList.toggle('lit', i < t / 77 * bars.length));
  }
  for (const event of ['play','pause','timeupdate','ended','seeked']) song.addEventListener(event, musicStatus);
  musicToggle.addEventListener('click', () => {
    if (!song.paused) { song.pause(); return; }
    song.play().catch(() => inform('请重试，或在下方观看完整演奏。'));
  });
  slider.addEventListener('input', () => {
    song.currentTime = +slider.value;
    musicStatus();
  });
  sound.hidden = false;

  const rows = $$('.feature-list details');
  const demo = $('#demo-image');
  rows.forEach(row => {
    $('summary',row).addEventListener('click', e => { if(row.open) e.preventDefault(); });
    row.addEventListener('toggle', () => {
      if (!row.open) return;
      for(const other of rows) if (other !== row) other.open = false;
      const title = $('summary',row).textContent.trim();
      $('#demo-link').href = demo.src = './assets/' + row.dataset.shot + '.webp';
      demo.alt = title + '的 C0dex 操作界面';
      $('.app-demo figcaption').textContent = title + ' · 界面演示';
    });
  });

  const movies = {
    promo: {
      title:'一个人，一支乐队', poster:'overture', info:'C0dex 宣传片 · 中文字幕',
      chapters:[[0,'光标变成指挥棒'],[11,'文档提炼'],[17,'语音对话'],[22,'定时任务'],[28,'多会话协同'],[34,'周年短片配乐'],[48,'《晨光》全曲'],[125,'写下第一句']]
    },
    tutorial: {
      title:'多会话协同入门教程', poster:'cooperate', info:'使用演示数据和本地合谱工具 · 中文字幕',
      chapters:[[0,'怎么只改一句？'],[31,'准备模型和工具'],[40,'新建主会话'],[55,'发起协同'],[76,'加入协同'],[91,'分配角色'],[109,'下达指令'],[124,'查看任务和汇报'],[132,'只改长笛'],[140,'对比修改前后'],[154,'放开时长限制'],[168,'《晨光》全曲'],[248,'用于市场提案']]
    },
    concert: {
      title:'《晨光》钢琴协奏曲', poster:'concert', info:'自由速度版 · 原创编曲与乐器采样合成',
      chapters:[[0,'钢琴开场'],[10,'弦乐接唱'],[15,'圆号回应'],[22.5,'长笛独奏'],[27.5,'钢琴华彩'],[38.75,'小提琴华彩'],[47.35,'快弓与颤音'],[55.5,'由轻渐强'],[61,'五声部合奏'],[70.7,'三记和弦']]
    }
  };
  const dialog = $('#cinema'), film = $('#film'), chapterList = $('#chapters');
  let active, highlighted, origin, notificationTimeout;
  const notice = $('.notification');
  function inform(text) {
    (dialog.open ? dialog : document.body).appendChild(notice);
    notice.textContent = text;
    notice.classList.add('visible');
    clearTimeout(notificationTimeout);
    notificationTimeout = setTimeout(() => notice.classList.remove('visible'), 2200);
  }
  async function copy(text, label) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const input = document.createElement('textarea');
      input.value = text;
      input.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
      (dialog.open ? dialog : document.body).append(input);
      input.select();
      let ok;
      try { ok = document.execCommand('copy'); } finally { input.remove(); }
      if (!ok) { window.prompt('请复制以下内容',text); return; }
    }
    inform(label);
  }
  $('#copy-prompt').addEventListener('click', () => copy($('#prompt').textContent, '已复制，粘贴到主会话就可以开始。'));
  $('#share').addEventListener('click', () => {
    if (!active) return;
    const url = new URL(location.href);
    url.hash = 'watch/' + active;
    copy(url.href, location.protocol === 'file:' ? '已复制本机播放链接' : '已复制播放链接');
  });
  function selectChapter() {
    if (!active) return;
    const index = movies[active].chapters.findLastIndex(([sec]) => film.currentTime + .03 >= sec);
    if (index === highlighted || index < 0) return;
    highlighted = index;
    $('[aria-current]',chapterList)?.removeAttribute('aria-current');
    const btn = chapterList.children[index];
    btn.setAttribute('aria-current','true');
    const rail = $('.cue-sheet');
    const b = btn.getBoundingClientRect(), area = rail.getBoundingClientRect();
    if (b.x < area.x || b.right > area.right) chapterList.scrollLeft += b.x - area.x - 8;
    if (b.y < area.y || b.bottom > area.bottom) rail.scrollTop += b.y - area.y - 8;
  }
  function jump(seconds) {
    film.currentTime = seconds;
    film.play().catch(() => {}); // Shared links may require an explicit tap.
    selectChapter();
  }
  function openFilm(id, time=0, from=null) {
    const item = movies[id];
    if (!item) return;
    if (from) origin = from;
    song.pause();
    active = id;
    highlighted = -1;
    const file = './media/' + id;
    $('#screen-title').textContent = item.title;
    $('#context').textContent = item.info;
    $('#original').href = file + '.mp4';
    $('#subtitles').href = id === 'concert' ? './media/morning.mid' : file + '.vtt';
    $('#subtitles').textContent = id === 'concert' ? '下载 MIDI' : '下载字幕';
    film.poster = './assets/' + item.poster + '.webp';
    film.src = file + '.mp4';
    chapterList.replaceChildren();
    for (const [sec, title] of item.chapters) {
      const button = document.createElement('button'), stamp = document.createElement('time');
      button.type = 'button';
      stamp.textContent = clock(sec);
      button.append(stamp,title);
      button.addEventListener('click', () => jump(sec));
      chapterList.append(button);
    }
    if (!dialog.open) dialog.showModal();
    $('.cue-sheet').scrollTop = chapterList.scrollLeft = 0;
    jump(time);
  }
  function watchSharedLink() {
    const m = location.hash.match(/^#watch\/(promo|tutorial|concert)$/);
    if (m && dialog.showModal) openFilm(m[1]);
    else if (dialog.open) dialog.close();
  }
  if (dialog.showModal) {
    for (const a of $$('[data-watch]')) {
      a.setAttribute('aria-haspopup','dialog');
      a.addEventListener('click', e => {
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
        e.preventDefault();
        openFilm(a.dataset.watch,Number(a.dataset.time)||0,a);
      });
    }
    film.addEventListener('timeupdate',selectChapter);
    film.addEventListener('error',() => { if(dialog.open && active) inform('视频暂时无法播放，请点「打开视频」重试。'); });
    $('#dismiss').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', e => {
      if (e.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      if (e.clientX < r.x || e.clientX > r.right || e.clientY < r.y || e.clientY > r.bottom) dialog.close();
    });
    dialog.addEventListener('close', () => {
      active = null;
      film.pause();
      film.removeAttribute('src');
      film.load();
      if(location.hash.startsWith('#watch/')) history.replaceState(null,'',location.href.split('#')[0]);
      origin?.focus({preventScroll:true});
      origin = null;
    });
    addEventListener('hashchange',watchSharedLink);
    watchSharedLink();
  }
})();
