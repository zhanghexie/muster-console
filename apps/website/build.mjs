// Run from a checkout with the root dependencies installed. Nothing is fetched at build time.
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import gfm from 'remark-gfm';
import sharp from 'sharp';
import { engines, sky } from './art.mjs';
import { features } from './features.mjs';
import { timeline, chapters, duration, timecode } from './film/timeline.mjs';
import { checkCanvasLayout, checkMacFrame } from './capture-check.mjs';
import { PRODUCT_NAME, PRODUCT_NAME_ZH } from '../../src/shared/productIdentity.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const dist = join(here, 'dist');
const root = join(here, '../..');
const repo = 'https://github.com/zhanghexie/muster-console';
const site = new URL(process.env.SITE_URL || 'https://muster-console.1479406235.workers.dev');
if (site.protocol !== 'https:' || site.href !== site.origin + '/') throw Error('SITE_URL must be an HTTPS origin');
const origin = site.origin;
const beacon = process.env.CF_WEB_ANALYTICS_TOKEN;
if (beacon && !/^[a-f0-9]{32}$/i.test(beacon)) throw Error('Invalid Web Analytics site token');
const releases = repo + '/releases';
const paths = {
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  open: 'M6 18 18 6M6 6h12v12', arrow: 'M3 12h17m-6-6 6 6-6 6',
  globe: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18Z',
  play: 'M7 4.5v15L20 12Z',
};
function icon(name) {
  return `<svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" fill="${name === 'play' ? 'currentColor' : 'none'}" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
}

// The repo guide is the only source for deployment instructions. Keep its section links intact.
function hosting(zh, other) {
  const source = readFileSync(join(here, '../mobile-signaling/SELF-HOSTING' + (zh ? '.zh-CN' : '') + '.md'), 'utf8');
  const regional = readFileSync(join(here,'../mobile-signaling/REGIONAL.md'),'utf8');
  const relay = regional.match(/^## 配置可选的 TURN 中继\n[\s\S]*?(?=^## )/m)?.[0];
  if (!relay) throw new Error('Check the TURN section of REGIONAL.md before building the site.');
  const headings = Object.fromEntries(['h2', 'h3'].map(tag => [tag, ({children}) =>
    createElement(tag, {id: String(children).toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, '').replaceAll(' ', '-')}, children)
  ]));
  return renderToStaticMarkup(createElement(Markdown, {
    remarkPlugins: [gfm],
    components: {...headings, a: ({href, children}) => {
      if (href?.startsWith('SELF-HOSTING')) href = other;
      if (href?.startsWith('REGIONAL.md#')) {
        href = (zh ? '' : other) + '#配置可选的-turn-中继';
        if (!zh) children = [children, ' (Chinese)'];
      }
      return createElement('a', {href}, children);
    }},
  }, zh ? source + '\n\n' + relay : source));
}

// Reject content-only captures before replacing a working preview.
for (const lang of ['zh', 'en']) {
  const shots = join(root, 'docs/media/readme', lang);
  for (const file of ['festival-mail.png', 'festival-memory.png', 'festival-mail.gif', 'festival-screen.gif',
    'browser-home.png', 'browser-home.gif', 'agent-browser.png', 'agent-browser.gif']) {
    await checkMacFrame(join(shots, file));
  }
  for (const file of ['workspaces.png', 'stage.png', 'expert.png', 'expert.gif', 'board.png', 'board.gif',
    'workflow.png', 'workflow-settings.png', 'workflow.gif', 'switch-project.gif', 'shared-todo.gif',
    'little-things.gif', 'canvas-handoff.gif', 'harness.jpg', 'details.jpg', 'terminal.jpg', 'delegate.png']) {
    await checkMacFrame(join(shots, file), lang + '/' + file, 0, true);
  }
  await checkMacFrame(join(shots, 'workspaces.gif'));
  await checkCanvasLayout(join(shots, 'canvas-handoff.gif'));
  await checkMacFrame(join(here, 'media', lang, 'preview.png'));
}

const urls = ['/','/en/','/hosting','/en/hosting'].map(page=>origin+page);
writeFileSync(join(dist,'robots.txt'), 'User-agent: *\nAllow: /\nSitemap: '+origin+'/sitemap.xml\n');
writeFileSync(join(dist,'sitemap.xml'), '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'+
  urls.map(url=>'<url><loc>'+url+'</loc></url>').join('\n')+'\n</urlset>\n');
mkdirSync(join(dist,'marks'), {recursive:true});
for (const [file] of engines) {
  copyFileSync(join(root,'src/renderer/src/assets/harness-brands',file),join(dist,'marks',file));
}
// Reuse the desktop's motion timing and interruptible crossfade without shipping
// Electron's global rules or requiring a client-side framework for this site.
const desktopCSS = readFileSync(join(root,'src/renderer/src/styles/base.css'),'utf8');
const tokens = desktopCSS.match(/^  --(?:dur|ease)-[\w-]+:[^;]+;/gm);
const fades = desktopCSS.match(/^\.xfade(?:\.is-shown)? \{[^}]*\}/gm);
if (!tokens || fades?.length !== 2) throw Error('Check the shared motion rules in base.css.');
writeFileSync(join(dist,'style.css'), [':root {', ...tokens, '}', ...fades, readFileSync(join(here,'style.css'),'utf8')].join('\n'));
for (const file of ['player.js', 'tour.js']) copyFileSync(join(here, file), join(dist, file));
copyFileSync(join(root,'build/icon.png'),join(dist,'icon.png'));
// The standalone sample belongs to the filming environment. Remove stale builds.
rmSync(join(dist, 'afterglow.html'), {force:true});

for (const lang of ['zh', 'en']) {
  const zh = lang === 'zh';
  const t = (a,b) => zh ? a : b;
  const name = t(PRODUCT_NAME_ZH,PRODUCT_NAME);
  const dir = zh ? dist : join(dist,'en');
  const base = t('./','../');
  const other = t('en/','../');
  const media = join(dir, 'media');
  mkdirSync(media,{recursive:true});
  for (const file of ['festival-mail.png','festival-memory.png','mobile-recent.png','mobile-board.png','mobile-answer.png',
    'stage.png','workspaces.png','delegate.png','workflow.png','workflow-settings.png','expert.png','board.png',
    'terminal.jpg','details.jpg','extensions.jpg','harness.jpg','browser-home.png','agent-browser.png']) {
    copyFileSync(join(root,'docs/media/readme',lang,file), join(media,file));
  }
  for (const clip of ['shared-todo', 'canvas-handoff']) {
    await sharp(join(root,'docs/media/readme',lang,clip+'.gif')).png().toFile(join(media,clip+'.png'));
  }
  for (const file of ['share.jpg','preview.png','demo.mp4','demo.vtt','workspaces.mp4','festival-mail.mp4',
    'expert.mp4','browser-home.mp4','agent-browser.mp4',
    'board.mp4','workflow.mp4','festival-screen.mp4','switch-project.mp4','canvas-handoff.mp4','shared-todo.mp4','terminal.mp4','little-things.mp4']) copyFileSync(join(here,'media',lang,file), join(media,file));

  const pitch = t('开源的多 Agent 协作与调度平台','Open-source multi-agent orchestration');
  const subtitle = t('每个工作区都有自己的调度。拆解目标，让不同的 Agent 并行协作，再从一张看板处理需要你决定的事。','Give each workspace a dispatcher. Split work across agents and use one board to see where your input is needed.');
  const covers = {
    brand:['workspaces.png'], switch:['delegate.png'], mail:['festival-mail.png'],
    flow:['workflow.png'], workbench:['details.jpg'], phone:['mobile-recent.png','mobile-board.png','mobile-answer.png'],
  };
  const chapterLinks = chapters.map(([id,cn,en]) => {
    const start = timeline.find(item=>item.id===id).start;
    return `<a data-watch data-start="${start}" href="media/demo.mp4#t=${start}">
      <div class="cover">${covers[id].map(file=>`<img loading="lazy" alt="" src="media/${file}">`).join('')}</div>
      <span>${timecode(start)}</span>${t(cn,en)}
    </a>`;
  }).join('');
  const action = (href, label) => `<a class="textlink" href="${href}">${label} ${icon('arrow')}</a>`;
  const sections = [
    ['workbench','工作区','Workspaces'], ['mail','协作','Agents'], ['board','看板','Board'],
    ['workflows','工作流','Workflows'], ['memory','专家与记忆','Experts'], ['coding','编程','Coding'],
    ['browser','浏览器','Browser'],
    ['tools','扩展','Apps'], ['mobile','手机端','Mobile'], ['start','快速上手','Quick start'],
  ];
  const brand = `<a class="brand" href="index.html"><img width="34" height="34" src="${base}icon.png" alt="">${name}</a>`;
  const home = origin + t('/','/en/');
  const shell = (title, content, guide = false) => `<!doctype html>
<html lang="${t('zh-CN','en')}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${name} · ${title}</title>
  <meta name="description" content="${subtitle}">
  <meta name="theme-color" content="#0b0c0e">
  <meta property="og:title" content="${name} · ${title}">
  <meta property="og:description" content="${subtitle}">
  <link rel="canonical" href="${home}${guide?'hosting':''}">
  <link rel="alternate" hreflang="zh-CN" href="${origin}/${guide?'hosting':''}">
  <link rel="alternate" hreflang="en" href="${origin}/en/${guide?'hosting':''}">
  <link rel="alternate" hreflang="x-default" href="${origin}/${guide?'hosting':''}">
  <meta property="og:type" content="website">
  <meta property="og:locale" content="${t('zh_CN','en_US')}">
  <meta property="og:url" content="${home}${guide?'hosting':''}">
  <meta property="og:image" content="${home}media/share.jpg">
  <meta property="og:image:width" content="1280">
  <meta property="og:image:height" content="640">
  <meta property="og:image:alt" content="${name} · ${pitch}">
  <meta name="twitter:card" content="summary_large_image">
  ${guide ? '' : '<script type="application/ld+json">'+JSON.stringify({
    '@context':'https://schema.org','@type':'SoftwareApplication',name,description:subtitle,
    url:home,image:home+'media/share.jpg',downloadUrl:releases,applicationCategory:'DeveloperApplication',
    operatingSystem:'Windows, macOS, Linux',license:repo+'/blob/main/LICENSE',sameAs:repo
  })+'</script>'}
  ${beacon ? `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token":"${beacon}"}'></script>` : ''}
  <link rel="icon" href="${base}icon.png">
  <link rel="stylesheet" href="${base}style.css">
  ${guide?'':'<script defer src="'+base+'player.js"></script><script defer src="'+base+'tour.js"></script>'}
</head>
<body>
<a href="#content" class="skip">${t('跳到正文','Skip to content')}</a>
<header>
  <nav class="wrap" aria-label="${t('主导航','Primary')}">
    ${brand}
    <div class="links">
      ${sections.map(([id,cn,en])=>`<a href="${guide?'index.html':''}#${id}">${t(cn,en)}</a>`).join('')}
    </div>
    <div class="tools">
      <a lang="${t('en','zh-CN')}" hreflang="${t('en','zh-CN')}" href="${other}${guide?'hosting':'index'}.html">${icon('globe')}${t('English','简体中文')}</a>
      <a href="${repo}">GitHub ${icon('open')}</a>
      <a class="nav-download" href="${releases}">${t('下载','Download')} ${icon('download')}</a>
    </div>
  </nav>
</header>
<main id="content">${content}</main>
<footer class="wrap">${brand}<a href="${releases}">${t('版本记录','Releases')}</a><a href="${repo}/security/policy">${t('安全','Security')}</a><a href="${repo}/blob/main/LICENSE">MIT</a></footer>
</body>
</html>`;

  const questions = [
    [t('需要哪些账号？','Which accounts do I need?'), t('集序使用 MIT 许可证。使用 Codex、Claude Code 等外部引擎时，按各自的要求安装、登录。调度模型需要配置服务商，模型调用可能产生费用。','Muster Console is MIT licensed. Install and sign in to the coding engines you want to use. Configure a model provider for the dispatcher. Providers may charge for usage.')],
    [t('可以接入哪些编程引擎？','Which coding engines can I connect?'), t('接入目录包括 Codex、Claude Code、Cursor、OpenCode、Gemini CLI、GitHub Copilot CLI、Kimi Code 和 Qwen Code 等。每项任务可以单独选择引擎和工作目录。','The catalog includes Codex, Claude Code, Cursor, OpenCode, Gemini CLI, GitHub Copilot CLI, Kimi Code and Qwen Code. Each task can use a different engine and directory.')],
    [t('离开电脑后，任务在哪里运行？','Where do tasks run when I leave my desk?'), t('任务继续在电脑上运行。保持电脑开机、联网，并让集序保持运行。手机连接后可以回答提问、审批和查看进度。','Tasks run on your computer. Leave it awake and online with Muster Console running. Connect your phone to review progress and reply.')],
    [t('手机连接必须自己搭服务器吗？','Do I need to run a server?'), t('同一局域网可以直接配对。跨网时，桌面安装版默认使用官方信令服务。也可以自己部署。','Pair directly on the same local network. Across networks the desktop build uses the official signaling service by default. Self-hosting is optional.') + ' <a href="hosting.html">' + t('自托管指南','Self-hosting guide') + '</a>'],
  ];
  const content = `
  <section class="intro wrap" aria-labelledby="headline">
    ${sky(base)}
    <p class="kicker"><span></span>${pitch}</p>
    <h1 id="headline">${t('多项目并行，<span>一屏调度</span>','Many projects. <span>One console.</span>')}</h1>
    <p class="lead">${subtitle.replace("Claude Code","Claude&nbsp;Code")}</p>
    <div class="actions">
      <a class="primary" href="${releases}">${icon('download')}${t('下载桌面版','Download')}</a>
      <a class="watch" href="media/demo.mp4" data-watch>${icon('play')}${t('看完整演示','Watch film')}<span>${timecode(duration)}</span></a>
    </div>
    <p class="platforms">macOS <span>·</span> Windows <span>·</span> Linux</p>
    <figure id="film" class="screen">
      <div class="frame">
        <a href="media/demo.mp4" class="poster" data-watch aria-label="${t('播放演示','Play demo')}">
          <img src="media/workspaces.png" alt="${t('多个工作区的调度对话并排更新','Live dispatcher conversations across workspaces')}" width="1620" height="900" fetchpriority="high">
        </a>
        <video hidden controls playsinline preload="none" width="1920" height="1080" aria-label="${t('集序完整演示','Muster Console walkthrough')}" aria-describedby="demo-note" src="media/demo.mp4">
          <track kind="captions" src="media/demo.vtt" srclang="${t('zh-CN','en')}" label="${t('简体中文','English')}">
        </video>
      </div>
      <figcaption id="demo-note">${t('桌面与 Android 模拟器实录，使用演示项目、预设回复、本地 CLI 测试程序和示例工作流。','Desktop and Android emulator footage with sample projects, scripted replies, a local CLI test program and sample workflows.')} <a href="media/workspaces.png">${t('查看原图','Full screenshot')}</a> · <a href="media/demo.mp4" download>${t('下载影片','Download film')}</a> · <a href="media/demo.vtt" download>${t('中文字幕','English captions')}</a></figcaption>
    </figure>
    <div class="chapters" role="group" aria-label="${t('影片章节','Film chapters')}">${chapterLinks}</div>
  </section>
  <div class="wrap sections">
    ${features(t,action,base)}
    <section id="start">
      <p class="label">Windows · macOS · Linux</p>
      <h2>${t('开始第一次分工','Give your agents a first task')}</h2>
      <ol>
        <li>${action(releases,t('下载桌面版或 Android 版','Download for desktop or Android'))}
          <p>${t('按首次设置检查工具，在电脑上打开项目文件夹作为工作区。iOS 从源码构建，真机安装需要签名。','Follow first-run setup and open a project folder as your workspace. Build iOS from source and sign for a physical device.')}</p>
        </li>
        <li>${t('接入引擎和模型','Connect your tools')}
          <p>${t('在「设置 → Harness 接入」检查本机已安装并登录的引擎。按引导配置调度模型。使用 Muster Core 时，到「设置 → 模型与输入」连接模型服务商。','In Settings → Harness integrations, check your installed, signed-in engines. Follow setup to choose a dispatcher model. For Muster Core, connect a provider in Settings → Models & input.')}</p>
        </li>
        <li>${t('给调度一个目标','Ask the dispatcher')}<p>${t('描述目标、约束和验收要求。调度会拆解任务并派发给 Agent，打开全局看板就能跟进。','Describe your goal, constraints and acceptance criteria. The dispatcher assigns tasks to agents. Track their progress on the global board.')}</p></li>
      </ol>
      <div class="source">
        <div><h3>${t('从源码运行','Run from source')}</h3>
          <p>${t('先安装 Git、npm 和 Node.js 24 LTS。','Install Git, npm and Node.js 24 LTS first.')}</p>
        </div>
        <pre tabindex="0"><code>git clone ${repo}.git
cd muster-console
npm ci
npm run dev</code></pre>
      </div>
    </section>
    <section id="faq">
      <h2>${t('常见问题','FAQ')}</h2>
      ${questions.map(([q,a])=>`<details><summary>${q}</summary><p>${a}</p></details>`).join('')}
      <details><summary>${t('源代码和演示素材使用什么许可？','How are the source and media licensed?')}</summary>
        <p>${t('集序自有源码采用 MIT 许可证。第三方组件和素材按各自的许可证和署名声明使用和分发。演示配乐为本片原创，三段操作音效来自 Freesound，采用 CC0 1.0。','Muster Console’s own source is MIT licensed. Third-party components and media retain their respective licenses and attribution notices. The film uses an original score and three CC0 1.0 sound effects from Freesound.')}</p>
        ${renderToStaticMarkup(createElement(Markdown, {remarkPlugins:[gfm]}, readFileSync(join(root,'docs/media/readme/audio-credits.md'),'utf8').replace(/^.*?(?=^\|)/ms,'').replace('| Recording | Creator |',t('| 音效 | 作者 |','| Recording | Creator |'))))}
      </details>
    </section>
    <section class="outro">
      <img src="${base}icon.png" width="76" height="76" alt="">
      <h2>${t('让 Agent 一起开工。','Bring your agents together.')}</h2>
      <div class="actions">
        <a class="primary" href="${releases}">${icon('download')}${t('下载集序','Download Muster')}</a>
        <a class="watch" href="${repo}">GitHub ${icon('open')}</a>
      </div>
    </section>
  </div>`;
  writeFileSync(join(dir,'index.html'),shell(pitch,content));
  writeFileSync(join(dir,'hosting.html'),shell(t('自托管信令','Self-hosting'),'<article>'+hosting(zh,other+'hosting.html')+'</article>',true));
}
