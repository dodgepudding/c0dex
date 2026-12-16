# C0dex 项目主页

直接打开 [docs/index.html](docs/index.html) 即可在本地预览。页面、视频和互动指挥台都可以离线使用。网页无需安装桌面客户端或配置模型。

## 发布到 GitHub Pages

1. 把 `docs/`、`scripts/build-pages.mjs` 和 `.github/workflows/pages.yml` 保留在仓库根目录下的对应位置，随项目一起提交到 GitHub 默认分支。若使用独立站点压缩包，先解压，注意保留隐藏的 `.github` 目录。已有这些文件时无需再次导入。
2. 在仓库 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**。
3. 打开 **Actions → C0dex project page → Run workflow**，选择默认分支，运行一次。若首次推送时还没有开启 Pages，也可以在开启后这样重新运行。
4. 从成功的工作流打开站点地址。之后默认分支上的页面文件有更新时，工作流会自动重新发布。无需手动替换域名、仓库名或视频链接。

推荐用 Git 客户端推送。整站约 162 MiB，最大的教程视频约 69 MiB，超过网页上传限制，仍在常规 Git 单文件上限内。Git 可能提示大文件警告。请确认 MP4 随普通 Git 提交，未被全局 Git LFS 规则替换为指针文件。

工作流只发布构建脚本列出的站点文件，不会部署项目代码、制作工程或其他 Markdown 文档。公开仓库中的其他已提交文件仍能通过 GitHub 浏览。提交前请检查文件列表，制作目录 `c0dex-film/` 不参与网站部署。

参见 [GitHub Pages 发布源设置](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)、[自定义工作流](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages) 与 [GitHub 文件大小限制](https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-large-files-on-github)。

## 介绍视频与链接

点击视频后可选章节。用播放器下方的「复制链接」分享当前视频，或将下表中的片段接在已上线的主页地址后。外部访客第一次打开播放链接时，浏览器可能要求手动点击播放。以本地文件方式打开时，复制的文件地址仅供本机预览。

| 视频 | 时长 | 分享链接片段 | 网页播放版 |
| --- | --- | --- | --- |
| C0dex 宣传片 | 02:16 | `#watch/promo` | [promo.mp4](docs/media/promo.mp4) |
| 多会话协同入门教程 | 04:39 | `#watch/tutorial` | [tutorial.mp4](docs/media/tutorial.mp4) |
| 《晨光》自由速度版，无旁白 | 01:17 | `#watch/concert` | [concert.mp4](docs/media/concert.mp4) |

三个视频使用 720p H.264 和原始 AAC 音轨。宣传片和教程有画面字幕，可另存 VTT。《晨光》可另存 MIDI，也可进入[互动指挥台](docs/conductor.html)试听不同声部。[市场提案练习包](docs/media/proposal.zip)只使用虚构的访谈数据。

## 维护

在仓库根目录执行 `node scripts/build-pages.mjs`，可在临时目录生成待发布站点并检查资源、引用和大小。使用 Node.js 22 或更新的版本即可，不需要安装 npm 依赖。新增站点文件时同步更新构建脚本的文件清单。视频内容有变化时，记得核对首页标注时长、`docs/home.js` 中的章节时间和对应字幕。

工作流使用 `GITHUB_REPOSITORY` 写入仓库地址，使用 Pages 返回的网址生成规范链接和分享图片地址。右上角的「下载」打开该仓库的 `/releases/latest`，发布新正式版后无需更新网页。GitHub 图标打开仓库首页，Star 跳到仓库顶部，Fork 打开创建页面。本地预览默认隐藏这些入口。所有媒体通过相对路径加载。

完整项目中的 `scripts/encode-pages-videos.sh` 用于从制作母版重新转码，依赖 FFmpeg、ffprobe 和 Python 3。运行 `bash scripts/encode-pages-videos.sh --check` 可仅校验现有 MP4。独立发布不需要转码脚本和母版。

## 首屏主视觉

[钢琴主视觉](docs/assets/maestro.webp) 使用内置 imagegen 工具生成，转为 WebP。以下为生成时使用的完整提示词。

```text
Use case: stylized-concept. Asset type: premium editorial 3D artwork for the right half of a music-themed AI product website. Generate a single 3:2 landscape image, borderless art only, no text, no logos, no UI.
A single magnificent, premium glossy black acoustic concert grand piano, open lid, luminous gold soundboard and gold strings, black lacquer and ivory keys, floating in infinite very dark midnight petrol-blue space. View the entire piano from a dramatic slightly elevated three-quarter angle with its clearly defined keyboard pointing to the lower left, extending toward the lower right, the raised lid silhouetted above it on the right. Three legs and a brass lyre pedal mechanism. Make it physically accurate, powerful, tactile, high end studio CGI. The piano is the focal point: center around 55% width, keyboard and body about 55% of image width, its silhouette including lid taking 76% of the frame height, leave a little room at top and bottom. It should feel big and close.
Cinematic lighting: extraordinary seafoam mint / jade luminous rim lighting along the lacquer, warm honey gold from the strings. Several fine luminous parallel musical staff lines made of teal fibers of light sweep in an elegant broad S-curve from the left edge, behind the piano, around the front and flow up off the right edge, glowing more brightly on the right. A smaller number of graceful fine gold filaments intertwine with the jade lights. A scattering of several crisp metallic gold 3D eighth notes of different sizes follow these paths in space, suspended mid-flight in a soft mist of pinprick stardust. The effect is airy, magical, controlled and opulent, like multiple voices becoming music. Lots of nearly black deep navy negative space at the edges so the art can dissolve seamlessly into #050d13. Sharp key details and high contrast on piano. Black, rich teal, mint highlights and warm gold only. Avoid clutter, flat vector look, humans, a bench, other instruments, stage, horizon, distracting light sources, superfluous keyboard, any writing or symbols other than musical notes.
```
