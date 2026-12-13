# YouTube Music API · Cloudflare Workers

独立的 TypeScript Worker，提供 YouTube Music 搜索、播放、歌词、歌单、歌手、专辑、推荐和个人音乐库等接口。业务路由统一使用 `/api/music/`。匿名模式无需外部数据库。开启网页登录后由 Cloudflare Durable Objects 管理短期会话。

对照 [Swebersmith/YouTube.js 的 Music 客户端](https://github.com/Swebersmith/YouTube.js/blob/0868d70cb47d48029cdffa6bc3e2b314c8601676/src/core/clients/Music.ts) 实现全部 13 个公开方法，另外提供 9 个音乐播放、封面与分区接口。依赖锁定到 `youtubei.js@18.3.0`，使用其 Cloudflare 入口。指定提交与发行版编译后的 SDK 代码仅 User-Agent 列表有差异，Worker 使用该提交的桌面端 User-Agent。

## 线上服务与自动部署

打开 [声屿](https://ytm.531741.xyz/) 搜索、听歌、浏览歌手和专辑。网页优先使用同域的音频和封面接口，支持播放队列、切歌、进度拖动、歌词与格式选择。收藏、自建歌单、最近播放和偏好只存在当前浏览器本地。首页精选在 `public/library.js` 中维护，搜索和探索实时请求 YouTube Music。

- [接口目录](https://ytm.531741.xyz/api/music) 和 [OpenAPI](https://ytm.531741.xyz/openapi.json) 保留在同一域名。`play` 返回的 `data.url` 是 Google 临时直链，网页优先请求同域 `stream`。
- 网页只使用站内播放器。搜索、音频、封面、歌词都通过本站请求，播放时无需浏览器直连 YouTube。Google 登录和主动打开官方页面仍需直接连接相应服务。上游未提供完整音轨时，歌曲菜单可以选择你有权使用的本地音频文件，文件仅在本页有效，刷新即解除关联。
- Cloudflare Workers Builds 已连接 `Swebersmith/YouTube.js`，生产分支为 `main`。提交此目录内的修改后，Cloudflare 安装依赖、执行 `npm run check && npm test`，成功后执行 `npm run deploy`。构建记录可在 Cloudflare 的 `youtube-music-api` 服务查看。
- 线上公开读取不使用个人账号。启用 `API_KEY` 会让内置网页的匿名请求失败。不要把密钥写入公开静态资源。
- 点击底部「词」或封面打开歌词，点击某一句跳转，手动滚动后可点「回到当前句」。只有纯文本时，网页按总时长均分并标注估算时间，API 不会把估算值作为实际时间戳返回。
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
curl -fsSG "$BASE/api/music/getLyrics" --data-urlencode "id=kXmM_qiOwrs" --data-urlencode "title=妳聽得到" --data-urlencode "artist=周杰倫" --data-urlencode "album=葉惠美" --data-urlencode "duration=231"
curl -fsSG "$BASE/api/music/formats" --data-urlencode "id=$SONG"
curl -fsSG "$BASE/api/music/play" --data-urlencode "id=$SONG" --data-urlencode "format=mp4"
curl -fsS -r 0-1023 -D - -o /dev/null "$BASE/api/music/stream?id=$SONG"
```

- `search` 返回 `data.items`，歌曲条目包括 `id`、`title`、`artists`、`album`、`thumbnail` 和 `duration`。上游未提供的字段会省略。分区详情见 `data.contents`。
- `play` 返回临时直链 `data.url`、相对路径 `data.stream_url`、格式 `data.format`、过期时间 `data.expires` 和官方音乐页面 `data.music_url`。直链可能绑定请求 IP。使用 `new URL(data.stream_url, BASE)` 可经 Worker 转发，播放器也可以直接请求 `stream?id=歌曲ID`。
- `play?check=true&id=歌曲ID` 增加 `data.end_accessible`、`data.whole_url` 和 `data.preview_url`。尾段检查仅验证最后 1 KiB，无法判断时为 null。直链和分段 URL 保持原样。尾段检查未通过时，网页先尝试 `whole_url` 并核对实际字节数。自动模式还可尝试其他兼容音频格式。只有手动点「试听 30 秒」才使用 `preview_url`。检查成功也不能保证后续网络或分段始终可用。
- `stream?whole=true&id=歌曲ID&itag=音轨编号` 单次请求完整音轨。请使用 GET，不带 Range 和 preview。优先按原始地址顺序读取或请求整段（上限 16 MiB）。如果无法取得完整响应且 Music 提供 SABR 配置，Worker 尝试同一播放会话的非 DRM 音频分段（上限 8 MiB）。SABR 仅在各段合计长度与元数据一致后才返回。网页会在设备内存中核对整轨长度并播放，切歌时释放。
- `PLAYBACK_VERIFICATION_PENDING` 和 `PLAYBACK_VERIFICATION_REQUIRED` 表示 YouTube 仍要求验证或已拒绝请求。只读 OAuth 不能保证通过这项验证。上游不提供完整媒体时，接口会返回错误，不用试听片段代替。流式响应仍可能因网络中断而失败，调用方需核对字节总数。
- `stream` 按需传输音频，支持单段 `Range` 和 `HEAD`。仅向经过校验的 `*.googlevideo.com` 媒体地址发请求。不会把调用者的授权头或 Cookie 转给媒体服务器。Worker 将上游分段转换为标准 200、206 或 416 响应。不会转码。
- 有密钥时，HTML 的 `<audio src>` 无法自定义授权头。请通过能设置请求头的客户端或自有后端调用。不要在查询字符串中拼接密钥。
- `data.continuation` 非空时，可把令牌作为 JSON 发送到原接口。搜索翻页只传 `continuation`，队列翻页还需原歌曲 ID，并建议带上上页的 `playlist_id`。使用 GET 时对令牌做 URL 编码。

```sh
curl -fsS "$BASE/api/music/search" -H 'Content-Type: application/json' \
  -d '{"q":"jazz","type":"song"}'
```

## 接口表

`GET /api/music` 返回实时参数目录，`GET /openapi.json` 返回 OpenAPI 3.1。下表均省略前缀 `/api/music/`。查询支持 GET 和 POST JSON，空参数的 POST 请发送 `{}`。历史写入只接受 POST。只读账号接口可使用登录授权或管理员身份。

| 接口 | 参数 | 用途 |
| --- | --- | --- |
| `search` | `q`、可选 `type`、`filter`、`shelf` 或仅 `continuation` | 类型可选 all、song、video、album、playlist、artist。shelf 为从 0 开始的分区索引，用于展开更多 |
| `getSearchSuggestions` | `q` | 联想词和音乐条目 |
| `getInfo` | `id`、可选 `playlist_id` | 歌曲元数据、可播放状态、分区列表 |
| `getTab` | `id`、`tab` | 按分区标题或页面类型取内容 |
| `getLyrics` | `id`、可选 `title`、`artist`、`album`、`duration`（秒） | 同时提供歌名与歌手时，优先按版本匹配 LRCLIB 逐句歌词，`lines[].time` 为起始秒数。无匹配时回退 YouTube Music 纯文本，无歌词时返回 404 |
| `getRelated` | `id` | 相关推荐 |
| `getUpNext` | `id`、可选 `automix`、`continuation`、`playlist_id` | 播放队列，automix 默认 true |
| `getHomeFeed` | 可选 `filter`、`continuation` | 音乐首页和分类 |
| `getExplore` | 无 | 探索页 |
| `getArtist` | `id`、可选 `songs=true` | 歌手资料或歌曲列表，通常为 UC 开头的 ID |
| `getAlbum` | `id` | 专辑，通常为 MPR 开头的 ID |
| `getPlaylist` | `id`、可选 `view` 或 `continuation` | 歌单，view 可选 tracks、related、suggestions |
| `getLibrary` | 可选 `filter`、`sort`、`continuation` | 个人音乐库，需账号授权 |
| `getRecap` | 可选 `playlist=true` | 个人回顾或回顾歌单，需账号授权 |
| `cover` | `url` | 使用同域代理加载音乐封面，传入编码后的原始封面网址 |
| `formats` | `id` | 独立音轨及可用的清单 |
| `play` | `id` 和选轨参数 | 解析播放地址 |
| `stream` | `id` 和选轨参数 | 流式播放 |
| `download` | `id` 和选轨参数 | 以附件形式返回音频 |
| `dash` | `id` | 生成点播音频 MPD，直播有上游 DASH 清单时跳转 |
| `addToWatchHistory` | `id` | 将曲目加入播放历史，需显式启用 |
| `updateWatchTime` | `id`、`seconds` 数值 | 更新播放进度，需显式启用 |

选轨支持 `format=any|mp4|webm`、`quality=best|bestefficiency`、`codec`、`language` 或指定 `itag`。默认选择最高码率的匹配独立音轨。浏览器需要 AAC 时可用 `format=mp4`。指定 itag 时按该编号选择。歌单和专辑 ID 请直接使用音乐搜索结果中的值。

## Google OAuth

网页登录使用 Google OAuth 2.0 授权码流程和 PKCE，仅申请 `https://www.googleapis.com/auth/youtube.readonly`。网站搜索、歌词等公开查询不使用 Google 授权。网页听歌不需要生成 API 令牌。Google 的只读授权并不保证非公开 Music 接口接受该令牌。仍以 YouTube 的实际授权、地区、会员资格、年龄验证和曲目版权为准。

### 站点管理员配置

1. 在 [Google Cloud Console](https://console.cloud.google.com/apis/library/youtube.googleapis.com) 选择自己的项目并启用 YouTube Data API v3。进入 [Google Auth Platform](https://console.cloud.google.com/auth/overview)，填写应用名称和支持邮箱。主页可填写 `https://ytm.531741.xyz/`，隐私说明为 `https://ytm.531741.xyz/privacy`。请核对其内容和域名归属。
2. 在数据访问范围中选择 `youtube.readonly`，测试模式下将需要登录的 Google 账号加入测试用户。公开发布时按 Google 要求完成必要的应用验证。
3. 在[客户端](https://console.cloud.google.com/auth/clients)中创建 Web 应用客户端。登记完全一致的已获授权重定向 URI `https://ytm.531741.xyz/api/auth/google/callback`。使用其他域名时同步修改 `wrangler.toml` 中的 `AUTH_ORIGIN` 和自定义域名。
4. 在 Cloudflare Workers 的 `youtube-music-api` → 设置 → 变量和机密中添加 `GOOGLE_CLIENT_ID` 和 `GOOGLE_CLIENT_SECRET`，类型均选 Secret，保存并部署。也可以在这个目录执行以下命令后按提示输入。不要把值提交到 GitHub、网页、聊天或工单。

```sh
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
```

[授权状态](https://ytm.531741.xyz/api/auth/status)中 `data.configured` 为 true 表示两个设置均存在。点右上角登录，在 Google 页面完成授权。网页播放同域音频时自动使用当前会话。若 YouTube Music 对网页登录的授权返回 401 或 403，`play`、`formats` 和 `stream` 会以匿名会话查询公开音轨。成功时响应头带 `X-Music-Access: public-fallback`，`play` 还会返回 `data.public_fallback: true`，后续按原样使用带 `public=true` 的 `stream_url` 即可。显式提供令牌、个人数据请求和写操作均不会自动降为匿名访问。每次登录最多一小时，不保存刷新令牌。每个会话使用独立的 SQLite Durable Object 保存密文，到期自动清理。未配置时登录入口显示部署说明，匿名功能继续可用。

### API 授权

登录后点右上角的「已登录」→「生成 API 令牌」。令牌只显示一次，最长有效十分钟，重新生成后旧令牌立即失效。向 `play` 和 `stream` 分别发送相同的本站 Bearer 令牌。示例从环境读取令牌，不要在 URL 中传递。私有部署如额外启用 `API_KEY`，还需传 `X-API-Key`，内置网页适用于公开读取模式。

```sh
BASE=https://ytm.531741.xyz
curl -fsSG "$BASE/api/music/play" -H "Authorization: Bearer $YTM_TOKEN" \
  --data-urlencode "id=$SONG" --data-urlencode "check=true" \
  | jq '.data | {stream_url, end_accessible, expires}'
curl -fsS -r 0-1023 -o /dev/null -D - -H "Authorization: Bearer $YTM_TOKEN" \
  "$BASE/api/music/stream?id=$SONG"
```

可信后端如果已通过自己的 Google OAuth 客户端取得用户授权，可独立使用 HTTPS 请求头 `X-Google-Access-Token` 发送短期 Google OAuth 访问令牌，无需本站配置网页版客户端。仅在你控制和信任的部署中使用。不支持浏览器直接发送这个头。不要发送 ID Token、刷新令牌、密码或 Cookie。上游可能返回 401、403、422，客户端应按实际结果处理。已授权的签名直链仍可能短时间有效，请勿分享。

[授权目录](https://ytm.531741.xyz/api/auth)中的写操作只接受同源网页 POST JSON，需携带浏览器会话和匹配的 Origin。退出本站会同时删除此登录下的 API 令牌。Google 的应用许可可在 [Google 账号设置](https://myaccount.google.com/connections)中单独撤销。

| 授权接口 | 用途 |
| --- | --- |
| GET `/api/auth/status` | 检查配置、会话和过期时间 |
| GET `/api/auth/google/login` | 进入 Google 官方授权页 |
| GET `/api/auth/google/callback` | 仅供 Google 回调 |
| POST `/api/auth/token` | 签发或替换当前会话的只读令牌 |
| POST `/api/auth/revoke` | 撤销本站 API 令牌，保留网页登录 |
| POST `/api/auth/logout` | 删除当前会话及其令牌 |


## 账号与安全

使用 Wrangler 交互输入密钥，读取密钥与管理员密钥应不同。只有个人功能需要后两项。

```sh
npx wrangler secret put API_KEY
npx wrangler secret put ADMIN_KEY
npx wrangler secret put YOUTUBE_COOKIE
```

- 设置 `API_KEY` 后，音乐数据请求都需要 Bearer 密钥。根目录、健康检查和文档始终公开。没有 Google 授权的普通读取请求使用匿名 YouTube Music 会话。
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
