# YouTube Music API · Cloudflare Workers

独立的 TypeScript Worker，提供 YouTube Music 搜索、播放、歌词、歌单、歌手、专辑、推荐和个人音乐库等接口。业务路由统一使用 `/api/music/`。无需数据库或 KV。

对照 [Swebersmith/YouTube.js 的 Music 客户端](https://github.com/Swebersmith/YouTube.js/blob/0868d70cb47d48029cdffa6bc3e2b314c8601676/src/core/clients/Music.ts) 实现全部 13 个公开方法，另外提供 9 个音乐播放、封面与分区接口。依赖锁定到 `youtubei.js@18.3.0`，使用其 Cloudflare 入口。指定提交与发行版编译后的 SDK 代码仅 User-Agent 列表有差异，Worker 使用该提交的桌面端 User-Agent。

## 线上服务与自动部署

打开 [声屿](https://ytm.531741.xyz/) 搜索、听歌、浏览歌手和专辑。网页使用同域的音频和封面接口，支持播放队列、切歌、进度拖动、歌词与格式选择。收藏、自建歌单、最近播放和偏好只存在当前浏览器本地。首页精选在 `public/library.js` 中维护，搜索和探索实时请求 YouTube Music。

- [接口目录](https://ytm.531741.xyz/api/music) 和 [OpenAPI](https://ytm.531741.xyz/openapi.json) 保留在同一域名。`play` 返回的 `data.url` 是 Google 临时直链，网页只请求同域 `stream`。
- Cloudflare Workers Builds 已连接 `Swebersmith/YouTube.js`，生产分支为 `main`。提交此目录内的修改后，Cloudflare 安装依赖、执行 `npm run check && npm test`，成功后执行 `npm run deploy`。构建记录可在 Cloudflare 的 `youtube-music-api` 服务查看。
- 线上公开读取不使用个人账号。启用 `API_KEY` 会让内置网页的匿名请求失败。不要把密钥写入公开静态资源。
- 播放取决于用户到站点的连通性、出口地区、曲目授权和上游验证。请在目标运营商网络实际试播。仅有搜索结果或直链并不能证明播放成功。

## 部署到其他账户

使用 Node.js 22.19 或更新版本，建议 Node.js 24。解压后进入含有 `wrangler.toml` 的目录。如果使用完整仓库，进入 `examples/cloudflare-worker`。将 `wrangler.toml` 的自定义域名替换为自己账号下的域名，或移除 `[[routes]]` 并启用 `workers_dev`。在该目录执行以下命令。

```sh
npm ci
npx wrangler login
npm run deploy
```

默认 Worker 名称为 `youtube-music-api`。如果账号中已有同名服务，先修改 `wrangler.toml` 的 `name`。使用 Cloudflare Workers Builds 时将根目录设为上述目录，构建命令填 `npm run check && npm test`，部署命令填 `npm run deploy`。

默认允许匿名读取公开音乐数据，账号功能与历史写入均关闭。仅自用时建议在首次部署前配置读取密钥，或在部署后立即使用下文的 `secret put`。如需首次部署即带密钥，可准备未提交的 `.env` 文件写入 `API_KEY`，并用 `npm run deploy -- --secrets-file .env` 代替默认部署命令。请勿把管理员密钥放进播放器、前端源码或 URL。

部署命令会输出 Worker 地址。将示例域名替换为该地址，检查搜索和音频分段。

```sh
npm run smoke -- https://your-worker.example.com "piano"
```

若启用了读取密钥，先在当前终端配置环境变量 `API_KEY`。脚本查找一首歌，解析音频，再读取首尾两个字节范围。只执行读取。健康检查 `GET /health` 仅检查 Worker 本身。

## 从搜索到播放

以下示例适用于默认匿名配置，启用鉴权后给每个请求添加 `Authorization: Bearer <API_KEY>`。命令使用 curl 和 jq。

```sh
BASE="https://your-worker.example.com"
SONG=$(curl -fsSG "$BASE/api/music/search" --data-urlencode "q=周杰伦" --data-urlencode "type=song" \
  | jq -r 'first(.data.items[] | select(.type == "song" and .id != null) | .id)')
curl -fsSG "$BASE/api/music/getInfo" --data-urlencode "id=$SONG"
curl -fsSG "$BASE/api/music/getLyrics" --data-urlencode "id=$SONG"
curl -fsSG "$BASE/api/music/formats" --data-urlencode "id=$SONG"
curl -fsSG "$BASE/api/music/play" --data-urlencode "id=$SONG" --data-urlencode "format=mp4"
curl -fsS -r 0-1023 -D - -o /dev/null "$BASE/api/music/stream?id=$SONG"
```

- `search` 返回 `data.items`，歌曲条目包括 `id`、`title`、`artists`、`album`、`thumbnail` 和 `duration`。上游未提供的字段会省略。分区详情见 `data.contents`。
- `play` 返回临时直链 `data.url`、相对路径 `data.stream_url`、格式 `data.format`、过期时间 `data.expires` 和官方音乐页面 `data.music_url`。直链可能绑定请求 IP。使用 `new URL(data.stream_url, BASE)` 可经 Worker 转发，播放器也可以直接请求 `stream?id=歌曲ID`。
- `play?check=true&id=歌曲ID` 增加 `data.end_accessible` 和 `data.preview_url`。前者表示本次能否读取音轨末尾，检查失败或无法判断时可能为 null。直链和分段 URL 保持原样。网页对尾段检查失败的曲目仅尝试播放可读取的前 30 秒，并标明试听。上游拒绝访问时会显示失败提示。
- `stream` 按需传输音频，支持单段 `Range` 和 `HEAD`。仅向经过校验的 `*.googlevideo.com` 媒体地址发请求。不会把调用者的授权头或 Cookie 转给媒体服务器。Worker 将上游分段转换为标准 200、206 或 416 响应。不会转码。
- 有密钥时，HTML 的 `<audio src>` 无法自定义授权头。请通过能设置请求头的客户端或自有后端调用。不要在查询字符串中拼接密钥。
- `data.continuation` 非空时，可把令牌作为 JSON 发送到原接口。搜索翻页只传 `continuation`，队列翻页还需原歌曲 ID，并建议带上上页的 `playlist_id`。使用 GET 时对令牌做 URL 编码。

```sh
curl -fsS "$BASE/api/music/search" -H 'Content-Type: application/json' \
  -d '{"q":"jazz","type":"song"}'
```

## 接口表

`GET /api/music` 返回实时参数目录，`GET /openapi.json` 返回 OpenAPI 3.1。下表均省略前缀 `/api/music/`。查询支持 GET 和 POST JSON，空参数的 POST 请发送 `{}`。历史写入只接受 POST。只读账号接口需要管理员身份。

| 接口 | 参数 | 用途 |
| --- | --- | --- |
| `search` | `q`、可选 `type`、`filter`、`shelf` 或仅 `continuation` | 类型可选 all、song、video、album、playlist、artist。shelf 为从 0 开始的分区索引，用于展开更多 |
| `getSearchSuggestions` | `q` | 联想词和音乐条目 |
| `getInfo` | `id`、可选 `playlist_id` | 歌曲元数据、可播放状态、分区列表 |
| `getTab` | `id`、`tab` | 按分区标题或页面类型取内容 |
| `getLyrics` | `id` | 歌词和来源，无歌词时返回 404 |
| `getRelated` | `id` | 相关推荐 |
| `getUpNext` | `id`、可选 `automix`、`continuation`、`playlist_id` | 播放队列，automix 默认 true |
| `getHomeFeed` | 可选 `filter`、`continuation` | 音乐首页和分类 |
| `getExplore` | 无 | 探索页 |
| `getArtist` | `id`、可选 `songs=true` | 歌手资料或歌曲列表，通常为 UC 开头的 ID |
| `getAlbum` | `id` | 专辑，通常为 MPR 开头的 ID |
| `getPlaylist` | `id`、可选 `view` 或 `continuation` | 歌单，view 可选 tracks、related、suggestions |
| `getLibrary` | 可选 `filter`、`sort`、`continuation` | 个人音乐库，需管理员 |
| `getRecap` | 可选 `playlist=true` | 个人回顾或回顾歌单，需管理员 |
| `cover` | `url` | 使用同域代理加载音乐封面，传入编码后的原始封面网址 |
| `formats` | `id` | 独立音轨及可用的清单 |
| `play` | `id` 和选轨参数 | 解析播放地址 |
| `stream` | `id` 和选轨参数 | 流式播放 |
| `download` | `id` 和选轨参数 | 以附件形式返回音频 |
| `dash` | `id` | 生成点播音频 MPD，直播有上游 DASH 清单时跳转 |
| `addToWatchHistory` | `id` | 将曲目加入播放历史，需显式启用 |
| `updateWatchTime` | `id`、`seconds` 数值 | 更新播放进度，需显式启用 |

选轨支持 `format=any|mp4|webm`、`quality=best|bestefficiency`、`codec`、`language` 或指定 `itag`。默认选择最高码率的匹配独立音轨。浏览器需要 AAC 时可用 `format=mp4`。指定 itag 时按该编号选择。歌单和专辑 ID 请直接使用音乐搜索结果中的值。

## 账号与安全

使用 Wrangler 交互输入密钥，读取密钥与管理员密钥应不同。只有个人功能需要后两项。

```sh
npx wrangler secret put API_KEY
npx wrangler secret put ADMIN_KEY
npx wrangler secret put YOUTUBE_COOKIE
```

- 设置 `API_KEY` 后，音乐数据请求都需要 Bearer 密钥。根目录、健康检查和文档始终公开。普通读取请求始终使用匿名 YouTube Music 会话。
- 仅使用 `Authorization: Bearer <ADMIN_KEY>` 的请求会使用 Worker 内保存的个人 YouTube Music Cookie。需要时可用同样方式配置与该会话匹配的 `YT_VISITOR_DATA` 和 `YT_PO_TOKEN`。仅使用自己的有效会话。管理员返回的临时地址也可能含有会话相关信息，请勿分享。
- 写入音乐播放历史还需把 `wrangler.toml` 中的 `ENABLE_HISTORY` 改为 `"true"` 并重新部署。播放接口本身不会调用这两个写入接口。
- `CORS_ORIGINS` 默认留空，按需填写以逗号分隔的完整来源，例如 `https://app.example.com`。CORS 只影响浏览器。可通过 Cloudflare 的访问控制和速率限制保护公网服务。
- `DEFAULT_LANG` 默认为 zh-CN，`DEFAULT_REGION` 默认为 US。实际可用内容仍取决于 YouTube Music、账号权限与出口网络。
- 本地开发可复制 `.dev.vars.example` 为 `.dev.vars`，填写所需项后运行 `npm run dev`。请勿提交密钥文件。

## 验证与限制

```sh
npm run check
npm test
npm run openapi
```

`check` 生成运行时类型并检查 TypeScript。`test` 通过 Wrangler 预构建，再由 Miniflare 在 workerd 中使用模拟响应执行 SDK、签名解析、鉴权与流式请求。`openapi` 生成 `dist/openapi.json`。实际网络请用 `npm run smoke` 检查。

使用非官方的 YouTube Music 内部接口。平台可能针对数据中心出口返回 403、429、登录验证、地区限制或仅提供 SABR。没有可用的独立音轨时会返回 422。仅使用有权访问的内容，遵守服务条款。接口不负责获取额外授权或解密 DRM 内容。

首次解析播放器脚本需要额外 CPU。Worker 在本地边缘缓存提取后的公开播放器代码 24 小时，使用预编译 QuickJS Wasm 处理签名，不缓存账号会话和音频。免费套餐的 CPU 配额可能不足，特别是首次播放和大型歌单。请检查 [Workers 资源限制](https://developers.cloudflare.com/workers/platform/limits/) 与账号用量。

JSON 成功时返回 `{"ok":true,"data":...}`，失败时返回 `{"ok":false,"error":{"code":"...","message":"..."}}`。常见错误包括 400 参数错误、401 密钥无效、403 权限不足、404 无歌词、422 无法播放、429 上游限流、502 上游网络或解析失败、503 缺少账号配置。媒体接口成功时返回二进制流或 XML。
